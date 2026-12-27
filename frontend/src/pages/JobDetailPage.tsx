import { useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { ApiError, api } from '../lib/api'
import { formatDate, statusLabel } from '../lib/format'
import { AssigneesPanel } from '../components/AssigneesPanel'
import { JobEditDialog } from '../components/JobEditDialog'
import { ChecklistPanel } from '../components/ChecklistPanel'
import { FeesPanel } from '../components/FeesPanel'
import { StatusHistory } from '../components/JobPanels'
import { CancelJob } from '../components/CancelJob'
import { JobUpdatePanel, LatestUpdate, RemarksList } from '../components/JobUpdatePanel'
import { PaymentsPanel } from '../components/PaymentsPanel'
import { hasReceivedPayment, isCancelled, isClosed } from '../lib/jobs'
import { ErrorNotice, Loading } from '../components/Status'
import { StatusBadge } from '../components/StatusBadge'
import { jobStatusTone } from '../lib/statusTone'

export function JobDetailPage() {
  const { id } = useParams()
  const jobId = Number(id)
  const me = useMe()
  const isAdmin = me.data?.role === 'admin'
  const valid = Number.isInteger(jobId) && jobId > 0
  const job = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => api.get('/api/v1/jobs/{job_id}', { params: { job_id: jobId } }),
    enabled: valid,
  })
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!saved) return
    const t = setTimeout(() => setSaved(false), 6000)
    return () => clearTimeout(t)
  }, [saved])
  // A link such as /jobs/21#pay-heading scrolls to that section once the job has loaded.
  const { hash } = useLocation()
  const loaded = job.isSuccess
  useEffect(() => {
    if (!loaded || !hash) return
    let id = hash.slice(1)
    try {
      id = decodeURIComponent(id)
    } catch {
      // A malformed address: use the text as it is.
    }
    const el = document.getElementById(id)
    el?.scrollIntoView?.()
    el?.focus()
  }, [loaded, hash])

  if (!valid || (job.isError && job.error instanceof ApiError && job.error.status === 404)) {
    return (
      <div>
        <h1>Job not found</h1>
        <p>This job does not exist, or you are not assigned to it.</p>
        <Link to="/jobs">Back to jobs</Link>
      </div>
    )
  }
  if (job.isPending) return <Loading label="Loading job..." />
  if (job.isError) return <ErrorNotice error={job.error} onRetry={() => void job.refetch()} />

  const j = job.data
  const closed = isClosed(j)
  const cancelled = isCancelled(j)
  // Cancelled jobs are read-only for everyone; completed ones only for employees.
  const readOnly = cancelled || (closed && !isAdmin)
  const paid = hasReceivedPayment(j)
  // Admins correct fees on any job, closed ones included.
  const canAddFee = !cancelled && (isAdmin || (!closed && !paid))
  // The same rule as the server: an admin, or an employee assigned to this job.
  const canRecord = isAdmin || j.assignees.some((a) => a.id === me.data?.id)
  const feeBlocked = cancelled
    ? 'This job was cancelled, so fees cannot be changed.'
    : closed
    ? 'This job is closed, so fees cannot be added.'
    : paid
      ? 'A payment has been received, so only an admin can add fees now.'
      : undefined

  return (
    <div>
      <p>
        <Link to="/jobs">All jobs</Link>
      </p>
      <header className="job-head">
        <div className="page-head">
          <h1>
            {j.job_number}: {j.title}
          </h1>
          {!readOnly && (
            <button type="button" className="btn" onClick={() => {
                setSaved(false)
                setEditing(true)
              }}>
              Edit job
            </button>
          )}
        </div>
        {saved && (
          <div role="status" className="notice">
            Job details saved.
          </div>
        )}
        <p>
          <StatusBadge tone={jobStatusTone(j.status)}>{statusLabel(j.status)}</StatusBadge>
          {j.follow_up_due && j.status === 'pending' && <span className="chip chip-amber"> Follow-up due</span>}
          {readOnly && !cancelled && <span className="hint"> (closed: reopen it in the Update box to make changes)</span>}
        </p>
        {cancelled && (
          <div role="status" className="notice notice-warning" data-testid="cancelled-banner">
            <strong>This job was cancelled.</strong>{' '}
            It is read-only.
          </div>
        )}
        <dl className="facts">
          <div>
            <dt>Customer</dt>
            <dd>
              <Link to={`/customers/${j.customer.id}`}>{j.customer.name}</Link>
              {j.customer.phone && <span className="hint"> {j.customer.phone}</span>}
            </dd>
          </div>
          <div>
            <dt>Service</dt>
            <dd>{j.service?.name ?? '-'}</dd>
          </div>
          {j.people_count != null && (
            <div>
              <dt>Number of people</dt>
              <dd>{j.people_count}</dd>
            </div>
          )}
          <div>
            <dt>Due date</dt>
            <dd>{formatDate(j.due_date)}</dd>
          </div>
          <div>
            <dt>Assigned to</dt>
            <dd>{j.assignees.length ? j.assignees.map((a) => a.name).join(', ') : 'Nobody yet'}</dd>
          </div>
          {j.vehicle && (
            <div>
              <dt>Vehicle</dt>
              <dd>{j.vehicle.registration_number}</dd>
            </div>
          )}
        </dl>
        {j.description && <p className="notes">{j.description}</p>}
      </header>

      {editing && (
        <JobEditDialog
          job={j}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false)
            setSaved(true)
          }}
        />
      )}

      <section className="section card" aria-labelledby="update-heading">
        <h2 id="update-heading" tabIndex={-1}>
          Update
        </h2>
        <LatestUpdate job={j} />
        <JobUpdatePanel key={j.id} job={j} canUpdate={canRecord} />
        {isAdmin && !closed && (
          <div className="cancel-zone">
            <CancelJob job={j} />
          </div>
        )}
      </section>

      <section className="section card" aria-labelledby="remarks-heading">
        <h2 id="remarks-heading">Remarks</h2>
        <RemarksList jobId={j.id} />
      </section>

      <section className="section card" aria-labelledby="docs-heading">
        <h2 id="docs-heading">Documents</h2>
        <p className="hint">The checklist is for information. It never stops you ending a service.</p>
        <ChecklistPanel jobId={j.id} customerId={j.customer.id} canChange={!readOnly} />
      </section>

      <section className="section card" aria-labelledby="fees-heading">
        <h2 id="fees-heading">Fees</h2>
        <FeesPanel jobId={j.id} service={j.service} title={j.title} isAdmin={isAdmin} canAdd={canAddFee} readOnly={cancelled} addBlockedReason={feeBlocked} />
      </section>

      <section className="section card" aria-labelledby="assign-heading">
        <h2 id="assign-heading">Assigned to</h2>
        <AssigneesPanel job={j} isAdmin={isAdmin} />
      </section>

      <section className="section card" aria-labelledby="pay-heading">
        <h2 id="pay-heading" tabIndex={-1}>
          Payments
        </h2>
        <PaymentsPanel key={j.id} job={j} isAdmin={isAdmin} canRecord={canRecord} />
      </section>

      <section className="section card" aria-labelledby="history-heading">
        <h2 id="history-heading">Status history</h2>
        <StatusHistory jobId={j.id} />
      </section>
    </div>
  )
}
