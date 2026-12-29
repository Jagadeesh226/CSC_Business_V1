import { useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { ApiError, api } from '../lib/api'
import { documentStatusText, reviewPath, uploadDocument } from '../lib/documents'
import { UPLOAD_HINT, validateUpload } from '../lib/files'
import { useAlive } from '../lib/hooks'
import { prepareUpload } from '../lib/photo'
import { formatDate, formatDateTime, formatMoney, todayInIndia } from '../lib/format'
import { expiryLabel, documentNumberWarning } from '../lib/vehicles'
import { genderLabel, ageOn } from '../lib/people'
import { whatsAppUrlFor } from '../lib/whatsapp'
import { WhatsAppLink } from '../components/WhatsAppLink'
import { CustomerEdit } from '../components/CustomerEdit'
import { CustomerDueJobs } from '../components/DueJobs'
import { DocumentActions } from '../components/DocumentActions'
import { useJobsCancelled } from '../lib/useJobsCancelled'
import type { DocumentDetail, DocumentRead } from '../lib/types'
import { hasBalance } from '../lib/dues'
import { Field } from '../components/Field'
import { JobsTable } from '../components/JobsTable'
import { Pagination } from '../components/Pagination'
import { ChallanButton } from '../components/ChallanCheck'
import { VehicleFormDialog } from '../components/VehicleFormDialog'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { StatusBadge } from '../components/StatusBadge'
import { documentStatusTone } from '../lib/statusTone'
import { ClickableRow } from '../components/ClickableRow'
import { TableWrap } from '../components/TableWrap'
import { PagePicker } from '../components/PagePicker'
import { AddPage } from '../components/AddPage'
import { takesMorePages } from '../lib/pages'
import { ProfilePicture } from '../components/ProfilePicture'
import { Help } from '../components/Help'

type TabKey = 'overview' | 'jobs' | 'documents' | 'vehicles' | 'receipts' | 'activity'
const TABS: { key: TabKey; label: string; adminOnly?: boolean }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'jobs', label: 'Jobs' },
  { key: 'documents', label: 'Documents' },
  { key: 'vehicles', label: 'Vehicles' },
  { key: 'receipts', label: 'Receipts' },
  { key: 'activity', label: 'Activity', adminOnly: true },
]

/** How long to wait before asking again for the picture: often at first, then slower, then no more. */
const pictureWait = (asked: number) => (asked < 30 ? 2000 : asked < 60 ? 10_000 : false)

export function CustomerDetailPage() {
  const { id } = useParams()
  const customerId = Number(id)
  const valid = Number.isInteger(customerId) && customerId > 0
  const me = useMe()
  const isAdmin = me.data?.role === 'admin'
  const [params, setParams] = useSearchParams()
  const tabs = TABS.filter((t) => !t.adminOnly || isAdmin)
  const requested = params.get('tab')
  const active = tabs.find((t) => t.key === requested)?.key ?? 'overview'
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const customer = useQuery({
    queryKey: ['customer', customerId],
    queryFn: () => api.get('/api/v1/customers/{customer_id}', { params: { customer_id: customerId } }),
    enabled: valid,
    // The picture is found on the document in the background: usually a few seconds after saving.
    refetchInterval: ({ state }) => (state.data?.photo_pending ? pictureWait(state.dataUpdateCount) : false),
  })

  if (!valid || (customer.isError && customer.error instanceof ApiError && customer.error.status === 404)) {
    return (
      <div>
        <h1>Customer not found</h1>
        <Link to="/customers">Back to customers</Link>
      </div>
    )
  }
  if (customer.isPending) return <Loading label="Loading customer..." />
  if (customer.isError) return <ErrorNotice error={customer.error} onRetry={() => void customer.refetch()} />
  const c = customer.data

  const select = (key: TabKey) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (key === 'overview') next.delete('tab')
        else next.set('tab', key)
        return next
      },
      { replace: true },
    )
  const onTabKey = (e: KeyboardEvent, index: number) => {
    let to = -1
    if (e.key === 'ArrowRight') to = (index + 1) % tabs.length
    else if (e.key === 'ArrowLeft') to = (index - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') to = 0
    else if (e.key === 'End') to = tabs.length - 1
    if (to < 0) return
    e.preventDefault()
    select(tabs[to].key)
    tabRefs.current[tabs[to].key]?.focus()
  }

  return (
    <div>
      <p>
        <Link to="/customers">All customers</Link>
      </p>
      <header className="job-head">
        <ProfilePicture customer={c} />
        <h1 className="profile-name">{c.name}</h1>
        <dl className="facts">
          <div>
            <dt>Mobile number</dt>
            <dd>{c.phone ?? '-'}</dd>
          </div>
          <div>
            <dt>Visits</dt>
            <dd>
              {c.visit_count}
              {c.last_visit_at && <span className="hint date"> (last visit {formatDate(c.last_visit_at)})</span>}
            </dd>
          </div>
        </dl>
        <div className="actions">
          <WhatsAppLink
            link={whatsAppUrlFor(c.phone)}
            subject={c.name}
            text="WhatsApp"
            className="btn btn-whatsapp"
            noLinkText="No WhatsApp link: no valid Indian mobile number."
          />
          <Link className="btn btn-primary" to={`/jobs/new?customer_id=${c.id}`}>
            New job for this customer
          </Link>
          <Link className="btn" to={`/customers/${c.id}?tab=documents`}>
            Upload document
          </Link>
        </div>
      </header>

      <div role="tablist" aria-label="Customer sections" className="tabs">
        {tabs.map((t, i) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`tab-${t.key}`}
            aria-selected={active === t.key}
            aria-controls={`panel-${t.key}`}
            tabIndex={active === t.key ? 0 : -1}
            ref={(el) => {
              tabRefs.current[t.key] = el
            }}
            onClick={() => select(t.key)}
            onKeyDown={(e) => onTabKey(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`} className="tabpanel">
        {active === 'overview' && <Overview customerId={c.id} />}
        {active === 'jobs' && <CustomerJobs customerId={c.id} />}
        {active === 'documents' && <CustomerDocuments customerId={c.id} />}
        {active === 'vehicles' && <CustomerVehicles customer={{ id: c.id, name: c.name, phone: c.phone }} />}
        {active === 'receipts' && <CustomerReceipts customerId={c.id} />}
        {active === 'activity' && isAdmin && <CustomerActivity customerId={c.id} />}
      </div>
    </div>
  )
}

function Overview({ customerId }: { customerId: number }) {
  const [editing, setEditing] = useState(false)
  const customer = useQuery({
    queryKey: ['customer', customerId],
    queryFn: () => api.get('/api/v1/customers/{customer_id}', { params: { customer_id: customerId } }),
  })
  if (!customer.data) return <Loading />
  const c = customer.data
  if (editing) return <CustomerEdit customer={c} onClose={() => setEditing(false)} />
  return (
    <section aria-labelledby="details-heading">
      <h2 id="details-heading">Details</h2>
      <dl className="facts">
        <div>
          <dt>Name</dt>
          <dd>{c.name}</dd>
        </div>
        <div>
          <dt>Mobile number</dt>
          <dd>{c.phone ?? '-'}</dd>
        </div>
        <div>
          <dt>Email</dt>
          <dd>{c.email ?? '-'}</dd>
        </div>
        <div>
          <dt>Date of birth</dt>
          <dd>
            {c.date_of_birth ? formatDate(c.date_of_birth) : '-'}
            {c.date_of_birth && ageOn(c.date_of_birth, todayInIndia()) !== null && (
              <span className="hint"> (age {ageOn(c.date_of_birth, todayInIndia())})</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Gender</dt>
          <dd>{genderLabel(c.gender)}</dd>
        </div>
        <div>
          <dt>Address</dt>
          <dd>{c.address ?? '-'}</dd>
        </div>
        <div>
          <dt>Notes</dt>
          <dd>{c.notes ?? '-'}</dd>
        </div>
        <div>
          <dt>Added</dt>
          <dd>{formatDate(c.created_at)}</dd>
        </div>
      </dl>
      {hasBalance(c.balance_due) && (
        <section aria-labelledby="balance-due-heading" className="section">
          <h2 id="balance-due-heading">Balance due</h2>
          <p>
            <strong>{formatMoney(c.balance_due)}</strong> is still to be paid for these jobs.
          </p>
          <CustomerDueJobs customerId={c.id} name={c.name} />
        </section>
      )}
      <button type="button" className="btn" onClick={() => setEditing(true)}>
        Edit details
      </button>
    </section>
  )
}

function CustomerJobs({ customerId }: { customerId: number }) {
  const [page, setPage] = useState(1)
  const jobs = useQuery({
    queryKey: ['jobs', { customer_id: customerId, page }],
    queryFn: () => api.get('/api/v1/jobs', { query: { customer_id: customerId, page, page_size: 20 } }),
  })
  if (jobs.isPending) return <Loading label="Loading jobs..." />
  if (jobs.isError) return <ErrorNotice error={jobs.error} onRetry={() => void jobs.refetch()} />
  if (jobs.data.items.length === 0) return <Empty>No jobs for this customer yet.</Empty>
  return (
    <>
      <JobsTable jobs={jobs.data.items} showCustomer={false} />
      <Pagination page={jobs.data.page} totalPages={jobs.data.total_pages} total={jobs.data.total} onPage={setPage} label="Job pages" />
    </>
  )
}

function CustomerDocuments({ customerId }: { customerId: number }) {
  const me = useMe()
  const isAdmin = me.data?.role === 'admin'
  const docs = useQuery({
    queryKey: ['customer', customerId, 'documents'],
    queryFn: () => api.get('/api/v1/customers/{customer_id}/documents', { params: { customer_id: customerId } }),
  })
  const needsCheck = (d: DocumentRead) => d.needs_verification
  return (
    <div>
      <UploadDocument customerId={customerId} />
      <h2>Documents</h2>
      {docs.isPending && <Loading label="Loading documents..." />}
      {docs.isError && <ErrorNotice error={docs.error} onRetry={() => void docs.refetch()} />}
      {docs.data && docs.data.length === 0 && <Empty>No documents uploaded yet.</Empty>}
      {docs.data && docs.data.length > 0 && (
        <TableWrap>
          <table>
            <caption className="visually-hidden">Documents</caption>
            <thead>
              <tr>
                <th scope="col">Type</th>
                <th scope="col">File</th>
                <th scope="col">Uploaded</th>
                <th scope="col">Jobs</th>
                <th scope="col">Verification</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {docs.data.map((d) => (
                <ClickableRow key={d.id} to={reviewPath(d.id)}>
                  <td>{d.document_type?.name ?? 'Not set'}</td>
                  <td>{d.filename}</td>
                  <td className="date">{formatDate(d.created_at)}</td>
                  <td>
                    {d.job_ids.length === 0
                      ? '-'
                      : d.job_ids.map((jid, i) => (
                          <span key={jid}>
                            {i > 0 && ', '}
                            <Link to={`/jobs/${jid}`}>Job {jid}</Link>
                          </span>
                        ))}
                  </td>
                  <td>
                    <StatusBadge tone={documentStatusTone(d.status, needsCheck(d))}>{documentStatusText(d.status, needsCheck(d))}</StatusBadge>
                    {d.archived_at && <span className="hint"> (archived)</span>}
                    {' '}
                    <Link to={reviewPath(d.id)}>
                      {d.status === 'needs_review' && needsCheck(d) ? 'Review' : 'View'}
                      <span className="visually-hidden"> {d.filename}</span>
                    </Link>
                  </td>
                  <td>
                    <Link to={reviewPath(d.id)} className="btn">
                      Preview<span className="visually-hidden"> {d.filename}</span>
                    </Link>{' '}
                    <CustomerDocActions doc={d} isAdmin={isAdmin} />
                  </td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </div>
  )
}

/** Replace and Archive are hidden while the jobs load, and for good when every job using the file was cancelled. */
function CustomerDocActions({ doc, isAdmin }: { doc: DocumentRead; isAdmin: boolean }) {
  const { loading, allCancelled } = useJobsCancelled(doc.job_ids)
  return <DocumentActions doc={doc} isAdmin={isAdmin} readOnly={loading || allCancelled} />
}

function UploadDocument({ customerId }: { customerId: number }) {
  const isAdmin = useMe().data?.role === 'admin'
  const qc = useQueryClient()
  const types = useQuery({
    queryKey: ['document-types'],
    queryFn: () => api.get('/api/v1/document-types', { query: { active: true } }),
  })
  const [typeId, setTypeId] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [last, setLast] = useState<DocumentDetail | null>(null)
  const alive = useAlive()
  // One file at a time, from the moment it is chosen (getting a big picture ready can take a second).
  const working = useRef(false)

  const onFile = async (chosen: File): Promise<boolean> => {
    if (working.current) return false
    working.current = true
    setDone('')
    setLast(null)
    setError('')
    setBusy(`Getting ${chosen.name} ready...`)
    const prepared = await prepareUpload(chosen)
    if (!alive.current) return false
    const file = prepared.file
    const problem = prepared.error ?? (file ? validateUpload(file) : null)
    if (problem || !file) {
      working.current = false
      setBusy('')
      setError(problem ?? '')
      return false
    }
    setBusy(`Uploading ${file.name}...`)
    try {
      setLast(await uploadDocument(file, { customerId, documentTypeId: typeId ? Number(typeId) : undefined }))
      setDone(`${file.name} was uploaded. It will be read automatically.`)
      void qc.invalidateQueries({ queryKey: ['customer', customerId, 'documents'] })
      return true
    } catch (err) {
      // A refusal here has a specific reason from the server (for example the assignment rule).
      setError(
        err instanceof ApiError ? (err.kind === 'forbidden' && err.detail ? err.detail : err.message) : 'Something went wrong. Please try again.',
      )
      return false
    } finally {
      working.current = false
      setBusy('')
    }
  }

  return (
    <section className="card section" aria-labelledby="upload-heading">
      <h2 id="upload-heading">Upload a document</h2>
      {!isAdmin && (
        <p className="hint">
          You can add documents for a customer while you are assigned to one of their open jobs.
        </p>
      )}
      <Field label="Document type (optional)" hint="Leave blank if you are not sure.">
        {(p) => (
          <select {...p} value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">Not sure</option>
            {(types.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="File" hint={UPLOAD_HINT}>
        {(p) => <PagePicker inputId={p.id} describedBy={p['aria-describedby']} submitLabel="Upload" disabled={busy !== ''} onSubmit={onFile} />}
      </Field>
      {busy && (
        <p role="status" className="hint">
          {busy}
        </p>
      )}
      {done && (
        <p role="status" className="notice">
          {done}
        </p>
      )}
      {last && takesMorePages(last.document_type?.code) && <AddPage key={last.id} doc={last} onAdded={setLast} />}
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </section>
  )
}

function CustomerVehicles({ customer }: { customer: { id: number; name: string; phone: string | null } }) {
  const me = useMe()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [adding, setAdding] = useState(false)
  const vehicles = useQuery({
    queryKey: ['vehicles', { customer_id: customer.id }],
    queryFn: () => api.get('/api/v1/vehicles', { query: { customer_id: customer.id, page_size: 100 } }),
  })
  return (
    <div>
      <p>
        <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
          Add vehicle
        </button>
      </p>
      <div className="help-line">
        <span className="hint">Active vehicles</span>
        <Help label="About inactive vehicles">
          <p>Shows active vehicles only. Inactive vehicles are listed under Vehicles with &quot;Show inactive vehicles instead&quot;.</p>
        </Help>
      </div>
      {vehicles.isPending && <Loading label="Loading vehicles..." />}
      {vehicles.isError && <ErrorNotice error={vehicles.error} onRetry={() => void vehicles.refetch()} />}
      {vehicles.data && vehicles.data.items.length === 0 && <Empty>No vehicles recorded for this customer.</Empty>}
      {vehicles.data && vehicles.data.items.length > 0 && (
        <TableWrap>
          <table>
            <caption className="visually-hidden">Vehicles</caption>
            <thead>
              <tr>
                <th scope="col">Registration</th>
                <th scope="col">Owner</th>
                <th scope="col">Expiries</th>
                <th scope="col">Challan</th>
              </tr>
            </thead>
            <tbody>
              {vehicles.data.items.map((v) => (
                <ClickableRow key={v.id} to={`/vehicles/${v.id}`}>
                  <td>
                    <Link to={`/vehicles/${v.id}`}>{v.registration_number}</Link>
                  </td>
                  <td>{v.owner_name ?? '-'}</td>
                  <td>
                    {v.expiries.filter((e) => e.valid_until).length === 0
                      ? '-'
                      : v.expiries
                          .filter((e) => e.valid_until)
                          .map((e) => `${expiryLabel(e.expiry_type)}: ${formatDate(e.valid_until)}`)
                          .join(', ')}
                  </td>
                  <td>
                    <ChallanButton vehicleId={v.id} registration={v.registration_number} />
                  </td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {adding && (
        <VehicleFormDialog
          mode={{ kind: 'create', customer }}
          isAdmin={me.data?.role === 'admin'}
          meId={me.data?.id}
          onClose={() => setAdding(false)}
          onSaved={(v) => {
            void qc.invalidateQueries({ queryKey: ['vehicles'] })
            navigate(`/vehicles/${v.id}`, { state: { warning: documentNumberWarning(v) } })
          }}
        />
      )}
    </div>
  )
}

function CustomerReceipts({ customerId }: { customerId: number }) {
  const [page, setPage] = useState(1)
  const receipts = useQuery({
    queryKey: ['receipts', { customer_id: customerId, page }],
    queryFn: () => api.get('/api/v1/receipts', { query: { customer_id: customerId, page, page_size: 20 } }),
  })
  if (receipts.isPending) return <Loading label="Loading receipts..." />
  if (receipts.isError) return <ErrorNotice error={receipts.error} onRetry={() => void receipts.refetch()} />
  if (receipts.data.items.length === 0) return <Empty>No receipts for this customer yet.</Empty>
  return (
    <>
      <TableWrap>
        <table>
          <caption className="visually-hidden">Receipts</caption>
          <thead>
            <tr>
              <th scope="col">Receipt</th>
              <th scope="col">Date</th>
              <th scope="col">Job</th>
              <th scope="col" className="num">
                Amount
              </th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {receipts.data.items.map((r) => (
              <ClickableRow key={r.id} to={`/receipts/${r.id}`}>
                <td>
                  <Link to={`/receipts/${r.id}`}>{r.receipt_number}</Link>
                </td>
                <td className="date">{formatDate(r.issued_at)}</td>
                <td>
                  <Link to={`/jobs/${r.job_id}`}>{r.job_number}</Link>
                </td>
                <td className="num">{formatMoney(r.amount)}</td>
                <td>{r.status === 'cancelled' ? <span className="status-cancelled">Cancelled</span> : 'Issued'}</td>
              </ClickableRow>
            ))}
          </tbody>
        </table>
      </TableWrap>
      <Pagination page={receipts.data.page} totalPages={receipts.data.total_pages} total={receipts.data.total} onPage={setPage} label="Receipt pages" />
    </>
  )
}

function describe(details: Record<string, unknown> | null): string {
  if (!details) return ''
  return Object.entries(details)
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join('; ')
    .slice(0, 300)
}

function CustomerActivity({ customerId }: { customerId: number }) {
  const [page, setPage] = useState(1)
  const log = useQuery({
    queryKey: ['customer', customerId, 'activity', page],
    queryFn: () =>
      api.get('/api/v1/audit-logs', { query: { entity_type: 'customer', entity_id: customerId, page, page_size: 20 } }),
  })
  if (log.isPending) return <Loading label="Loading activity..." />
  if (log.isError) return <ErrorNotice error={log.error} onRetry={() => void log.refetch()} />
  if (log.data.items.length === 0) return <Empty>No recorded activity.</Empty>
  return (
    <>
      <TableWrap>
        <table>
          <caption className="visually-hidden">Customer activity</caption>
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Action</th>
              <th scope="col">By</th>
              <th scope="col">Details</th>
            </tr>
          </thead>
          <tbody>
            {log.data.items.map((e) => {
              // Changes read from a document name it: the row then opens that document.
              const docId = typeof e.details?.document_id === 'number' ? e.details.document_id : undefined
              return (
                <ClickableRow key={e.id} to={docId !== undefined ? reviewPath(docId) : undefined}>
                  <td className="date">{formatDateTime(e.created_at)}</td>
                  <td>{e.action.replace(/_/g, ' ')}</td>
                  <td>{e.user?.name ?? 'System'}</td>
                  <td>
                    {describe(e.details)}
                    {docId !== undefined && (
                      <>
                        {' '}
                        <Link to={reviewPath(docId)}>
                          Open document<span className="visually-hidden"> {docId}</span>
                        </Link>
                      </>
                    )}
                  </td>
                </ClickableRow>
              )
            })}
          </tbody>
        </table>
      </TableWrap>
      <Pagination page={log.data.page} totalPages={log.data.total_pages} total={log.data.total} onPage={setPage} label="Activity pages" />
    </>
  )
}
