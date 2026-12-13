import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { defaultFollowUp, isFuture, istLocalToIso } from '../lib/followUp'
import { formatDateTime } from '../lib/format'
import { useOnce } from '../lib/hooks'
import type { Job } from '../lib/types'
import { Field } from './Field'
import { Empty, ErrorNotice, Loading } from './Status'

const message = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')

const OUTCOME_LABELS: Record<string, string> = {
  follow_up: 'Follow-up needed',
  end_service: 'Service ended',
}

/** The latest remark and the follow-up time, shown above the update box. */
export function LatestUpdate({ job }: { job: Job }) {
  if (!job.latest_remark && !job.follow_up_at) return null
  return (
    <div className="latest-update" data-testid="latest-update">
      {job.latest_remark && (
        <p>
          <span className="hint">Latest remark</span>
          <br />
          <strong className="latest-remark">{job.latest_remark}</strong>
        </p>
      )}
      {job.follow_up_at && job.status === 'pending' && (
        <p>
          <span className="hint">Follow up on</span>
          <br />
          <strong>{formatDateTime(job.follow_up_at)}</strong>
          {job.follow_up_due && <span className="chip chip-amber"> Follow-up due</span>}
        </p>
      )}
    </div>
  )
}

/**
 * One simple Update box: a remark and two buttons. "Follow-up needed" keeps the job pending
 * (and reopens a completed one); "End service" completes it. Documents never block either.
 */
export function JobUpdatePanel({ job, canUpdate }: { job: Job; canUpdate: boolean }) {
  const qc = useQueryClient()
  const once = useOnce()
  const [remark, setRemark] = useState('')
  const [remarkError, setRemarkError] = useState('')
  const [when, setWhen] = useState('')
  const [whenError, setWhenError] = useState('')
  const completed = job.status === 'completed'

  const defaults = useMemo(() => defaultFollowUp(job.due_date), [job.due_date])

  const post = useMutation({
    mutationFn: (v: { outcome: 'follow_up' | 'end_service'; remark: string; follow_up_at?: string }) =>
      api.post('/api/v1/jobs/{job_id}/updates', {
        params: { job_id: job.id },
        body: { remark: v.remark, outcome: v.outcome, ...(v.follow_up_at ? { follow_up_at: v.follow_up_at } : {}) },
      }),
    onSuccess: () => {
      setRemark('')
      setWhen('')
      setRemarkError('')
      setWhenError('')
      void qc.invalidateQueries({ queryKey: ['job', job.id] })
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      void qc.invalidateQueries({ queryKey: ['dashboard'] })
      void qc.invalidateQueries({ queryKey: ['work-queue'] })
    },
    onError: (err) => {
      // 409: the job was cancelled meanwhile. Reload it so the page shows the real state.
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: ['job', job.id] })
    },
  })

  const send = (outcome: 'follow_up' | 'end_service') => {
    post.reset()
    if (!remark.trim()) {
      setRemarkError('Write a short remark first.')
      return
    }
    setRemarkError('')
    let follow_up_at: string | undefined
    if (outcome === 'follow_up' && when) {
      const iso = istLocalToIso(when)
      if (!iso || !isFuture(when)) {
        setWhenError('Pick a date and time that is still ahead.')
        return
      }
      follow_up_at = iso
    }
    setWhenError('')
    void once(() => post.mutateAsync({ outcome, remark: remark.trim(), follow_up_at }))
  }

  if (!canUpdate) {
    return <p className="hint">Only an admin or the person assigned to this job can add updates.</p>
  }

  return (
    <form className="update-box" aria-label="Update" noValidate onSubmit={(e) => e.preventDefault()}>
      {post.isError && (
        <div role="alert" className="notice notice-error">
          {message(post.error)}
        </div>
      )}
      {post.isSuccess && (
        <div role="status" className="notice">
          Update saved.
        </div>
      )}
      <Field label="Remark" error={remarkError} hint="What happened, or what is still needed?">
        {(p) => (
          <textarea {...p} rows={3} maxLength={2000} value={remark} onChange={(e) => setRemark(e.target.value)} />
        )}
      </Field>
      {!completed && (
        <Field
          label="Ask me again on (optional)"
          error={whenError}
          hint={`If you leave this empty we will remind you ${defaults.text}. Times are India time.`}
        >
          {(p) => <input {...p} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />}
        </Field>
      )}
      <div className="actions update-actions">
        <button type="button" className="btn btn-big btn-amber" disabled={post.isPending} onClick={() => send('follow_up')}>
          {completed ? 'Reopen' : 'Follow-up needed'}
        </button>
        {!completed && (
          <button type="button" className="btn btn-big btn-primary" disabled={post.isPending} onClick={() => send('end_service')}>
            End service
          </button>
        )}
      </div>
      {completed && (
        <p className="hint">
          This job is completed. Reopen puts it back to pending and sets a follow-up
          {` ${defaults.text}.`}
        </p>
      )}
    </form>
  )
}

/** The remarks written on this job, newest first. */
export function RemarksList({ jobId }: { jobId: number }) {
  const updates = useQuery({
    queryKey: ['job', jobId, 'updates'],
    queryFn: () => api.get('/api/v1/jobs/{job_id}/updates', { params: { job_id: jobId } }),
  })
  if (updates.isPending) return <Loading label="Loading remarks..." />
  if (updates.isError) return <ErrorNotice error={updates.error} onRetry={() => void updates.refetch()} />
  if (updates.data.length === 0) return <Empty>No remarks yet.</Empty>
  return (
    <ul className="remarks">
      {updates.data.map((u) => (
        <li key={u.id}>
          <p className="remark-text">{u.remark}</p>
          <p className="hint">
            {u.created_by?.name ?? 'Someone'} · {formatDateTime(u.created_at)} · {OUTCOME_LABELS[u.outcome] ?? u.outcome}
            {u.outcome === 'follow_up' && u.follow_up_at && <> · follow up {formatDateTime(u.follow_up_at)}</>}
          </p>
        </li>
      ))}
    </ul>
  )
}
