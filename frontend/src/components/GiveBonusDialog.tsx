import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { useOnce } from '../lib/hooks'
import { PERFORMANCE_KEY, amountInput, amountProblem, cleanAmount, jobsText, monthLabel, monthName, rupees, useEmployeeMonth } from '../lib/performance'
import type { BonusRead, EmployeePerformance } from '../lib/types'
import { Dialog } from './Dialog'
import { Field } from './Field'
import { ErrorNotice, Loading } from './Status'

interface Props {
  employee: { id: number; name: string }
  month: string
  onClose: () => void
  onGiven: (bonus: BonusRead) => void
}

/** Admins: record the bonus an employee earned in a month. The numbers are fetched again on opening. */
export function GiveBonusDialog({ employee, month, onClose, onGiven }: Props) {
  const details = useEmployeeMonth(employee.id, month)
  // Never the numbers kept from an earlier look: the amount is worked out from these.
  const fresh = details.isFetchedAfterMount && !details.isError ? details.data : undefined
  return (
    <Dialog title={`Bonus for ${employee.name}`} onClose={onClose}>
      {!fresh && !details.isError && <Loading label="Loading the month..." />}
      {details.isError && <ErrorNotice error={details.error} onRetry={() => void details.refetch()} />}
      {fresh && <GiveBonusForm d={fresh} onClose={onClose} onGiven={onGiven} />}
    </Dialog>
  )
}

function GiveBonusForm({ d, onClose, onGiven }: { d: EmployeePerformance; onClose: () => void; onGiven: (bonus: BonusRead) => void }) {
  const qc = useQueryClient()
  const once = useOnce()
  const [amount, setAmount] = useState(amountInput(d.bonus.calculated_amount))
  const [note, setNote] = useState('')
  const [touched, setTouched] = useState(false)
  const problem = amountProblem(amount)
  const give = useMutation({
    mutationFn: () =>
      api.post('/api/v1/performance/employees/{user_id}/bonus', {
        params: { user_id: d.user.id },
        body: { month: d.month, amount: cleanAmount(amount), note: note.trim() || null },
      }),
    onSettled: () => {
      // Also after a refusal: someone else may have given it, or a job was opened again.
      void qc.invalidateQueries({ queryKey: PERFORMANCE_KEY })
      void qc.invalidateQueries({ queryKey: ['notifications'] })
    },
    onSuccess: onGiven,
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!problem) void once(() => give.mutateAsync())
  }
  return (
    <form onSubmit={submit} noValidate>
      <p>
        {d.completed} of {jobsText(d.targets.monthly_target)} completed in {monthLabel(d.month)}.
      </p>
      <BeforeGiving d={d} onLeave={onClose} />
      <Field label="Amount (₹)" required error={touched ? problem : undefined} hint={sumText(d)}>
        {(p) => <input {...p} data-autofocus="" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />}
      </Field>
      <Field label="Note (optional)" hint={`${d.user.name} sees it with the bonus.`}>
        {(p) => <textarea {...p} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {give.isError && (
        <div role="alert" className="notice notice-error">
          {give.error instanceof ApiError ? give.error.message : 'Something went wrong. Please try again.'}
        </div>
      )}
      <p className="hint">This only keeps the record. Pay the money yourself.</p>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={give.isPending}>
          {give.isPending ? 'Saving...' : 'Give bonus'}
        </button>
        <button type="button" className="btn" onClick={onClose} disabled={give.isPending}>
          Cancel
        </button>
      </div>
    </form>
  )
}

/** How the amount was worked out: '₹2,000 + 12 jobs above the target × ₹10 = ₹2,120'. */
function sumText(d: EmployeePerformance): string {
  const { bonus_amount, extra_per_job, monthly_target } = d.targets
  if (bonus_amount === null) return 'No bonus amount was set for this month, so type it yourself.'
  const above = d.completed - monthly_target
  if (extra_per_job === null || above <= 0) return `The bonus you set: ${rupees(bonus_amount)}. You can change it.`
  return `${rupees(bonus_amount)} + ${jobsText(above)} above the target × ${rupees(extra_per_job)} = ${rupees(d.bonus.calculated_amount)}. You can change it.`
}

/** What to look at before money is promised: jobs without a fee, the same work twice, a month still running. */
function BeforeGiving({ d, onLeave }: { d: EmployeePerformance; onLeave: () => void }) {
  const page = (check: string) => `/employees/${d.user.id}?month=${d.month}&check=${check}#counted-heading`
  const repeated_jobs = d.admin?.repeated_jobs ?? 0
  const jobs_without_fees = d.admin?.jobs_without_fees ?? 0
  const running = d.days_left !== null
  if (repeated_jobs === 0 && jobs_without_fees === 0 && !running) return <p className="hint">No repeated jobs, and every job has a fee.</p>
  return (
    <div className="notice notice-warning check-first">
      <strong>Before you give it</strong>
      <ul>
        {jobs_without_fees > 0 && (
          <li>
            <Link to={page('no_fees')} onClick={onLeave}>
              {jobsText(jobs_without_fees)} without a fee
            </Link>
          </li>
        )}
        {repeated_jobs > 0 && (
          <li>
            <Link to={page('repeated')} onClick={onLeave}>
              {jobsText(repeated_jobs)} for the same customer and service more than once
            </Link>
          </li>
        )}
        {running && <li>{monthName(d.month)} is not over. Jobs finished later will not raise this bonus.</li>}
      </ul>
    </div>
  )
}
