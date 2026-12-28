import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { ApiError, api } from '../lib/api'
import { defaultFollowUp, followUpRange, isFuture, isWithinYear, istLocalToIso } from '../lib/followUp'
import { formatDateTime } from '../lib/format'
import { useOnce } from '../lib/hooks'
import { PERFORMANCE_KEY, jobsText, useMyPerformance } from '../lib/performance'
import { remarkSuggestions } from '../lib/suggestions'
import type { Job } from '../lib/types'
import { Field } from './Field'
import { Hurray } from './Hurray'
import { Empty, ErrorNotice, Loading } from './Status'
import { SuggestBox } from './SuggestBox'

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
 * (and "Reopen" reopens a completed one); "End service" completes it. Documents never block either.
 * The panel stays mounted when the status changes, so the saved message and focus survive.
 */
export function JobUpdatePanel({ job, canUpdate }: { job: Job; canUpdate: boolean }) {
  const qc = useQueryClient()
  const once = useOnce()
  const [remark, setRemark] = useState('')
  const [remarkError, setRemarkError] = useState('')
  const [when, setWhen] = useState('')
  const [whenError, setWhenError] = useState('')
  const whenRef = useRef<HTMLInputElement>(null)
  const isEmployee = useMe().data?.role === 'employee'
  const completed = job.status === 'completed'
  const cancelled = job.status === 'cancelled'

  // The default shown is worked out again every minute, so it never goes stale.
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(t)
  }, [])
  const defaults = defaultFollowUp(job.due_date, now)
  const range = followUpRange(now)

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
      void qc.invalidateQueries({ queryKey: ['notifications'] })
      void qc.invalidateQueries({ queryKey: PERFORMANCE_KEY })
      // The button that was pressed may disappear (End service on a job that is now completed).
      document.getElementById('update-heading')?.focus()
    },
    onError: (err) => {
      // 409: the job was cancelled meanwhile. Reload it so the page shows the real state.
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: ['job', job.id] })
    },
  })

  const finished = post.isSuccess && post.variables.outcome === 'end_service'

  const send = (outcome: 'follow_up' | 'end_service') => {
    post.reset()
    if (!remark.trim()) {
      setRemarkError('Write a short remark first.')
      return
    }
    setRemarkError('')
    let follow_up_at: string | undefined
    if (outcome === 'follow_up') {
      if (whenRef.current?.validity.badInput) {
        setWhenError('Enter both a date and a time, or leave it empty.')
        return
      }
      if (when) {
        const iso = istLocalToIso(when)
        if (!iso || !isFuture(when)) {
          setWhenError('Pick a date and time that is still ahead.')
          return
        }
        if (!isWithinYear(when)) {
          setWhenError('Pick a time within the next year.')
          return
        }
        follow_up_at = iso
      }
    }
    setWhenError('')
    void once(() => post.mutateAsync({ outcome, remark: remark.trim(), follow_up_at }))
  }

  if (cancelled) {
    return (
      <div>
        <p className="hint">This job was cancelled. No further updates are possible.</p>
        {post.isError && (
          <div role="alert" className="notice notice-error">
            {message(post.error)} Your remark was not saved: {remark}
          </div>
        )}
      </div>
    )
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
        <div role="status" className={finished ? 'notice notice-hurray' : 'notice'}>
          {finished ? 'Hurray! This job is completed.' : 'Update saved.'}
          {finished && isEmployee && <DayProgress since={post.submittedAt} />}
        </div>
      )}
      {finished && <Hurray key={post.submittedAt}>Job completed</Hurray>}
      <Field label="Remark" required error={remarkError} hint="What happened, or what is still needed?">
        {(p) => (
          <SuggestBox inputId={p.id} options={remarkSuggestions(job)} value={remark} onPick={setRemark} maxLength={2000}>
            <textarea {...p} rows={3} maxLength={2000} value={remark} onChange={(e) => setRemark(e.target.value)} />
          </SuggestBox>
        )}
      </Field>
      <Field
        label="Ask me again on (optional)"
        error={whenError}
        hint={`If you leave this empty we will remind you ${defaults.text}. Times are India time.`}
      >
        {(p) => (
          <input
            {...p}
            ref={whenRef}
            type="datetime-local"
            min={range.min}
            max={range.max}
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
        )}
      </Field>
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
      {completed && <p className="hint">This job is completed. Reopen puts it back to pending with a follow-up.</p>}
    </form>
  )
}

/** An employee's day right after a job was finished: "14 of 20 jobs today, 6 to go." */
function DayProgress({ since }: { since: number }) {
  const mine = useMyPerformance()
  // Not the number from before this job.
  if (!mine.data || mine.dataUpdatedAt < since) return null
  const done = mine.data.completed_today
  const target = mine.data.targets.daily_target
  return (
    <span className="day-progress">
      {done} of {jobsText(target)} today, {done < target ? `${target - done} to go.` : 'target reached!'}
    </span>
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
