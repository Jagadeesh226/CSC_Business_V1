import { useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { formatDate } from '../lib/format'
import { useOnce } from '../lib/hooks'
import { complimentIdeas, improvementIdeas } from '../lib/payWords'
import { PERFORMANCE_KEY, addAmounts, amountInput, amountProblem, cleanAmount, hasIncentive, jobsText, monthLabel, monthName, rupees, useEmployeeMonth } from '../lib/performance'
import type { EarnedAmount, EmployeePerformance, PayRead, PayState } from '../lib/types'
import { Dialog } from './Dialog'
import { Field } from './Field'
import { Icon } from './Icon'
import { ReasonDialog } from './ReasonDialog'
import { SalaryForm } from './SalaryForm'
import { ErrorNotice, Loading } from './Status'
import { SuggestBox } from './SuggestBox'

type OnNews = (text: string) => void
/** Without a salary there is nothing to add up, so it is asked for first. */
const needsSalary = (pay: PayState) => pay.salary === null && pay.paid === null

/** Admins: the pay of one employee, opened from the list. The numbers are fetched again on opening. */
export function PayDialog({ employee, month, onClose, onNews }: { employee: { id: number; name: string }; month: string; onClose: () => void; onNews: OnNews }) {
  const details = useEmployeeMonth(employee.id, month)
  // Never the numbers kept from an earlier look: money is paid by these.
  const fresh = details.isFetchedAfterMount && !details.isPlaceholderData && !details.isError ? details.data : undefined
  return (
    <Dialog title={`${employee.name}, ${monthLabel(month)}`} onClose={onClose} className="dialog-wide">
      {!fresh && !details.isError && <Loading label="Loading the month..." />}
      {details.isError && <ErrorNotice error={details.error} onRetry={() => void details.refetch()} />}
      {fresh?.pay && (
        <PaySlip
          d={fresh}
          pay={fresh.pay}
          onLeave={onClose}
          onNews={(text) => {
            onNews(text)
            onClose()
          }}
        />
      )}
      {!(fresh?.pay && needsSalary(fresh.pay)) && (
        <div className="actions pay-close">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      )}
    </Dialog>
  )
}

/** What to pay for a month, line by line like a payslip, or what was paid. */
export function PaySlip({ d, pay, onNews, onLeave }: { d: EmployeePerformance; pay: PayState; onNews: OnNews; onLeave?: () => void }) {
  return pay.paid ? <Paid d={d} pay={pay} paid={pay.paid} onNews={onNews} /> : <ToPay d={d} pay={pay} onNews={onNews} onLeave={onLeave} />
}

function Line({ label, note, amount, total, children }: { label: string; note?: ReactNode; amount?: string; total?: boolean; children?: ReactNode }) {
  return (
    <div className={total ? 'slip-line slip-total' : 'slip-line'}>
      <dt>
        {label}
        {note && <span className="slip-note">{note}</span>}
      </dt>
      <dd>{children ?? rupees(amount)}</dd>
    </div>
  )
}

/** Why the additional incentive is what it is: which jobs of the month earn it. */
function incentiveNote(d: EmployeePerformance): string {
  if (!hasIncentive(d.targets)) return 'No amounts are set for this month.'
  const { monthly_target } = d.targets
  if (d.completed >= monthly_target) return `${d.completed} of ${jobsText(monthly_target)}: target reached`
  return `${d.target_days} of ${d.days_worked} ${d.days_worked === 1 ? 'day' : 'days'} on target`
}

/** Department by department, how the amount was worked out. */
function Parts({ items, changedFrom, onReset }: { items: EarnedAmount[]; changedFrom: string | null; onReset: () => void }) {
  if (items.length === 0 && changedFrom === null) return null
  return (
    <ul className="slip-parts" aria-label="How the additional incentive is worked out">
      {items.map((i) => (
        <li key={i.category.id}>
          <span>
            {i.category.name}, {i.amount === null ? `${jobsText(i.jobs)}: no amount set` : `${jobsText(i.jobs)} × ${rupees(i.amount)}`}
          </span>
          <span>{rupees(i.total)}</span>
        </li>
      ))}
      {changedFrom !== null && (
        <li className="slip-changed">
          <button type="button" className="link-button slip-change" onClick={onReset}>
            Back to {rupees(changedFrom)}
          </button>
        </li>
      )}
    </ul>
  )
}

function ToPay({ d, pay, onNews, onLeave }: { d: EmployeePerformance; pay: PayState; onNews: OnNews; onLeave?: () => void }) {
  const qc = useQueryClient()
  const once = useOnce()
  const [changing, setChanging] = useState(false)
  // What was typed instead of the amount worked out; null while that is still there.
  const [incentive, setIncentive] = useState<string | null>(null)
  const [extra, setExtra] = useState('')
  const [compliment, setCompliment] = useState('')
  const [improvement, setImprovement] = useState('')
  const [touched, setTouched] = useState(false)
  const typed = cleanAmount(extra)
  const problem = typed ? amountProblem(extra, { zero: true }) : undefined
  const own = incentive === null ? null : cleanAmount(incentive) || '0'
  const ownProblem = own === null ? undefined : amountProblem(own, { zero: true })
  // The amount worked out, typed again, is no change.
  const changed = own !== null && (ownProblem !== undefined || Number(own) !== Number(pay.bonus))
  const bonus = changed && !ownProblem ? own : pay.bonus
  const total = addAmounts(pay.salary ?? '0', bonus, typed && !problem ? typed : '0')
  const month = monthLabel(d.month)

  const record = useMutation({
    mutationFn: () =>
      api.post('/api/v1/performance/employees/{user_id}/pay', {
        params: { user_id: d.user.id },
        // Left out, the server takes the amount worked out, and says no when that has changed.
        body: { month: d.month, ...(changed ? { bonus } : {}), extra: typed || '0', compliment: compliment.trim() || null, improvement: improvement.trim() || null, total },
      }),
    onSettled: () => {
      // Also after a refusal: the amount may have changed, or someone else has paid.
      void qc.invalidateQueries({ queryKey: PERFORMANCE_KEY })
      void qc.invalidateQueries({ queryKey: ['notifications'] })
    },
    onSuccess: (paid) => onNews(`${rupees(paid.total)} for ${month} saved as paid to ${paid.user.name}.`),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!problem && !ownProblem && pay.salary !== null && Number(total) > 0) void once(() => record.mutateAsync())
  }
  const salary =
    pay.salary === null || changing ? (
      <SalaryForm
        key={d.month}
        employee={d.user}
        month={d.month}
        salary={pay.salary}
        onSaved={() => setChanging(false)}
        onCancel={changing ? () => setChanging(false) : onLeave}
      />
    ) : null

  if (needsSalary(pay)) {
    return (
      <div className="slip-start">
        <p>Enter the salary of {d.user.name} once. After that this shows what to pay every month.</p>
        {salary}
      </div>
    )
  }
  return (
    <form className="slip" onSubmit={submit} noValidate>
      <div className="slip-sheet">
        {salary}
        {!salary && (
          <dl>
            <Line label="Salary">
              {rupees(pay.salary)}
              <button type="button" className="link-button slip-change" onClick={() => setChanging(true)}>
                Change <span className="visually-hidden">the salary</span>
              </button>
            </Line>
          </dl>
        )}
        <Field label="Additional incentive" hint={incentiveNote(d)} error={touched ? ownProblem : undefined}>
          {(p) => <input {...p} inputMode="decimal" autoComplete="off" placeholder="0" value={incentive ?? amountInput(pay.bonus)} onChange={(e) => setIncentive(e.target.value)} />}
        </Field>
        <Parts items={pay.bonus_items} changedFrom={changed ? pay.bonus : null} onReset={() => setIncentive(null)} />
        <Field label="Extra money" error={touched ? problem : undefined}>
          {(p) => <input {...p} inputMode="decimal" autoComplete="off" placeholder="0" value={extra} onChange={(e) => setExtra(e.target.value)} />}
        </Field>
        <dl aria-live="polite">
          <Line label="To pay" amount={total} total />
        </dl>
      </div>
      <div className="slip-words">
        <Field label="Compliment (optional)">
          {(p) => (
            <SuggestBox inputId={p.id} options={complimentIdeas(d)} value={compliment} onPick={setCompliment} maxLength={500}>
              <textarea {...p} rows={2} maxLength={500} value={compliment} onChange={(e) => setCompliment(e.target.value)} />
            </SuggestBox>
          )}
        </Field>
        <Field label="Improvement needed (optional)">
          {(p) => (
            <SuggestBox inputId={p.id} options={improvementIdeas(d)} value={improvement} onPick={setImprovement} maxLength={500}>
              <textarea {...p} rows={2} maxLength={500} value={improvement} onChange={(e) => setImprovement(e.target.value)} />
            </SuggestBox>
          )}
        </Field>
        <CheckFirst d={d} bonus={bonus} onLeave={onLeave} />
        {record.isError && (
          <div role="alert" className="notice notice-error">
            {record.error instanceof ApiError ? record.error.message : 'Something went wrong. Please try again.'}
          </div>
        )}
        <button type="submit" className="btn btn-primary slip-pay" disabled={record.isPending || changing || Number(total) === 0}>
          <Icon name="check" />
          {record.isPending ? 'Saving...' : `Mark ${rupees(total)} as paid`}
        </button>
        <p className="hint">Pay the money yourself; this keeps the record. Of the employees, only {d.user.name} sees it.</p>
      </div>
    </form>
  )
}

/** What to look at before the additional incentive is paid: jobs without a fee, the same work twice, a month still running. */
function CheckFirst({ d, bonus, onLeave }: { d: EmployeePerformance; bonus: string; onLeave?: () => void }) {
  const page = (check: string) => `/employees/${d.user.id}?month=${d.month}&check=${check}#counted-heading`
  const repeated = Number(bonus) > 0 ? (d.admin?.repeated_jobs ?? 0) : 0
  const withoutFees = Number(bonus) > 0 ? (d.admin?.jobs_without_fees ?? 0) : 0
  const running = d.days_left !== null
  if (repeated === 0 && withoutFees === 0 && !running) return null
  return (
    <div className="notice notice-warning check-first">
      <strong>Before you pay</strong>
      <ul>
        {withoutFees > 0 && (
          <li>
            <Link to={page('no_fees')} onClick={onLeave}>
              {jobsText(withoutFees)} without a fee
            </Link>
          </li>
        )}
        {repeated > 0 && (
          <li>
            <Link to={page('repeated')} onClick={onLeave}>
              {jobsText(repeated)} for the same customer and service more than once
            </Link>
          </li>
        )}
        {running && <li>{monthName(d.month)} is not over yet.</li>}
      </ul>
    </div>
  )
}

/** '512 of 500 jobs', and what had been worked out when the admin paid another amount. */
function paidNote(pay: PayState, paid: PayRead): string {
  const workedOut = pay.bonus_when_paid ?? '0'
  const changed = Number(workedOut) !== Number(paid.bonus)
  return `${paid.completed_jobs} of ${jobsText(paid.monthly_target)}${changed ? `. Worked out: ${rupees(workedOut)}` : ''}`
}

function Paid({ d, pay, paid, onNews }: { d: EmployeePerformance; pay: PayState; paid: PayRead; onNews: OnNews }) {
  const [undoing, setUndoing] = useState(false)
  return (
    <div className="slip">
      <div className="slip-sheet">
        <dl>
          <Line label="Salary" amount={paid.salary} />
          <Line label="Additional incentive" note={paidNote(pay, paid)} amount={paid.bonus} />
          {Number(paid.extra) > 0 && <Line label="Extra money" amount={paid.extra} />}
          <Line label="Paid" amount={paid.total} total />
        </dl>
      </div>
      <div className="slip-words">
        <p className="slip-paid">
          <Icon name="check" />
          Paid on {formatDate(paid.paid_at)} by {paid.paid_by.name}
        </p>
        {pay.bonus_missing && (
          <p className="notice notice-warning">
            {d.user.name} finished more jobs after this was paid: the additional incentive is {rupees(pay.bonus)} now. Undo it and pay again.
          </p>
        )}
        <PayWords paid={paid} />
        <button type="button" className="btn btn-quiet btn-danger" onClick={() => setUndoing(true)}>
          Undo
        </button>
      </div>
      {undoing && (
        <UndoPayDialog
          paid={paid}
          onClose={() => setUndoing(false)}
          onUndone={() => {
            setUndoing(false)
            onNews(`The pay of ${paid.user.name} for ${monthLabel(paid.month)} was undone.`)
          }}
        />
      )}
    </div>
  )
}

/** The compliment and what to improve, as the employee reads them. */
export function PayWords({ paid }: { paid: PayRead }) {
  if (!paid.compliment && !paid.improvement) return null
  return (
    <dl className="pay-words">
      {paid.compliment && (
        <div>
          <dt>Compliment</dt>
          <dd>{paid.compliment}</dd>
        </div>
      )}
      {paid.improvement && (
        <div data-improve="">
          <dt>Improvement needed</dt>
          <dd>{paid.improvement}</dd>
        </div>
      )}
    </dl>
  )
}

const UNDO_REASONS = ['Wrong amount.', 'Recorded by mistake.', 'Some of the additional incentive was missing.']

function UndoPayDialog({ paid, onClose, onUndone }: { paid: PayRead; onClose: () => void; onUndone: () => void }) {
  const qc = useQueryClient()
  const undo = useMutation({
    mutationFn: (reason: string) => api.post('/api/v1/performance/pays/{pay_id}/cancel', { params: { pay_id: paid.id }, body: { reason } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: PERFORMANCE_KEY }),
    onSuccess: onUndone,
  })
  return (
    <ReasonDialog
      title="Undo this pay"
      intro={`${paid.user.name} will no longer see the ${rupees(paid.total)} for ${monthLabel(paid.month)}. The record stays, with your reason, and you can pay the month again.`}
      reasonLabel="Why?"
      suggestions={UNDO_REASONS}
      submitLabel="Undo pay"
      pendingLabel="Undoing..."
      danger
      pending={undo.isPending}
      error={undo.error}
      onSubmit={(reason) => undo.mutate(reason)}
      onClose={onClose}
    />
  )
}
