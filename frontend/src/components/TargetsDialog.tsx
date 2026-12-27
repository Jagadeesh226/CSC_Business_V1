import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { amountProblems, useDepartments, type Amounts } from '../lib/jobAmounts'
import { PERFORMANCE_KEY, amountInput, cleanAmount, jobsText, monthLabel, rupees, shiftMonth } from '../lib/performance'
import type { Targets, TargetsRead } from '../lib/types'
import { Dialog } from './Dialog'
import { Field } from './Field'
import { JobAmounts } from './JobAmounts'
import { ErrorNotice, Loading } from './Status'

type From = 'this_month' | 'next_month'
interface Values {
  daily: string
  monthly: string
  /** By department: what a finished job of it earns. */
  amounts: Amounts
}

const valuesOf = (t: Targets): Values => ({
  daily: String(t.daily_target),
  monthly: String(t.monthly_target),
  amounts: Object.fromEntries((t.job_amounts ?? []).map((a) => [a.category.id, amountInput(a.amount)])),
})
const wholeNumber = (typed: string) => (/^\d{1,5}$/.test(typed.trim()) ? Number(typed) : NaN)

function problemsOf(v: Values): { daily?: string; monthly?: string } {
  const problems: { daily?: string; monthly?: string } = {}
  const daily = wholeNumber(v.daily)
  const monthly = wholeNumber(v.monthly)
  if (!(daily >= 1 && daily <= 1000)) problems.daily = 'Enter a whole number from 1 to 1000.'
  if (!(monthly >= 1 && monthly <= 30000)) problems.monthly = 'Enter a whole number from 1 to 30000.'
  else if (monthly < daily) problems.monthly = 'This cannot be less than the daily target.'
  return problems
}

/** Admins: the targets, and what a finished job of each department earns. */
export function TargetsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const saved = useQuery({ queryKey: [...PERFORMANCE_KEY, 'targets'], queryFn: () => api.get('/api/v1/performance/targets') })
  // Never the numbers kept from an earlier look: another admin may have changed them.
  const fresh = saved.isFetchedAfterMount && !saved.isError ? saved.data : undefined
  return (
    <Dialog title="Targets and additional incentive" onClose={onClose}>
      {!fresh && !saved.isError && <Loading label="Loading the targets..." />}
      {saved.isError && <ErrorNotice error={saved.error} onRetry={() => void saved.refetch()} />}
      {fresh && <TargetsForm saved={fresh} onClose={onClose} onSaved={onSaved} />}
    </Dialog>
  )
}

function TargetsForm({ saved, onClose, onSaved }: { saved: TargetsRead; onClose: () => void; onSaved: () => void }) {
  const qc = useQueryClient()
  const now = saved.this_month
  const next = saved.next_month ?? now
  const [from, setFrom] = useState<From>('this_month')
  // What was typed; until then the fields show what is saved for the chosen month.
  const [typed, setTyped] = useState<Values | null>(null)
  const values = typed ?? valuesOf(from === 'this_month' ? now : next)
  const [touched, setTouched] = useState(false)
  const [department, setDepartment] = useState<number | null>(null)
  const departments = useDepartments(now, next)
  const problems = problemsOf(values)
  const wrongAmounts = amountProblems(values.amounts)
  const valid = !Object.values(problems).some(Boolean) && wrongAmounts.length === 0
  const shown = touched ? problems : {}
  const nextMonth = monthLabel(shiftMonth(now.month, 1))

  const save = useMutation({
    mutationFn: () =>
      api.put('/api/v1/performance/targets', {
        body: {
          applies_from: from,
          daily_target: wholeNumber(values.daily),
          monthly_target: wholeNumber(values.monthly),
          job_amounts: Object.entries(values.amounts).flatMap(([id, typed]) => {
            const amount = cleanAmount(typed)
            return amount ? [{ category_id: Number(id), amount }] : []
          }),
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: PERFORMANCE_KEY })
      void qc.invalidateQueries({ queryKey: ['notifications'] })
      onSaved()
    },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    // A wrong amount may be of a department that is not shown now.
    if (wrongAmounts.length > 0 && !wrongAmounts.some(([id]) => id === department)) setDepartment(wrongAmounts[0][0])
    if (!valid || save.isPending) return
    save.mutate()
  }
  const input = (key: 'daily' | 'monthly') => ({
    inputMode: 'numeric' as const,
    autoComplete: 'off',
    value: values[key],
    onChange: (e: { target: { value: string } }) => setTyped({ ...values, [key]: e.target.value }),
  })

  return (
    <form onSubmit={submit} noValidate>
      <fieldset className="field plain-fieldset start-from">
        <legend>Start from</legend>
        <div className="radio-group">
          {(['this_month', 'next_month'] as const).map((f) => (
            <label key={f} className="radio-big">
              <input type="radio" name="applies-from" checked={from === f} onChange={() => setFrom(f)} />
              {f === 'this_month' ? monthLabel(now.month) : nextMonth}
            </label>
          ))}
        </div>
      </fieldset>
      {saved.next_month && from === 'this_month' && (
        <p className="hint">
          Already planned from {nextMonth}: {saved.next_month.daily_target} jobs a day and {saved.next_month.monthly_target} a month. That stays.
        </p>
      )}
      <div className="field-pair">
        <Field label="Jobs a day" required error={shown.daily}>
          {(p) => <input {...p} {...input('daily')} data-autofocus="" />}
        </Field>
        <Field label="Jobs a month" required error={shown.monthly}>
          {(p) => <input {...p} {...input('monthly')} />}
        </Field>
      </div>
      <fieldset className="field plain-fieldset incentive">
        <legend>Additional incentive</legend>
        <JobAmounts
          departments={departments}
          amounts={values.amounts}
          chosen={department}
          problems={touched ? wrongAmounts : []}
          onChoose={setDepartment}
          onChange={(amounts) => setTyped({ ...values, amounts })}
        />
        {valid && <Rule values={values} department={department} names={departments.names} />}
      </fieldset>
      {save.isError && (
        <div role="alert" className="notice notice-error">
          {save.error instanceof ApiError ? save.error.message : 'Something went wrong. Please try again.'}
        </div>
      )}
      <p className="hint">Employees see the targets, not the amounts. Months that are over keep theirs.</p>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          {save.isPending ? 'Saving...' : 'Save'}
        </button>
        <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>
          Cancel
        </button>
      </div>
    </form>
  )
}

/** When the amounts are earned, in one worked example, so a wrong number is noticed before it is saved. */
function Rule({ values, department, names }: { values: Values; department: number | null; names: Map<number, string> }) {
  const set = Object.keys(values.amounts).map(Number).filter((id) => cleanAmount(values.amounts[id]))
  const id = department !== null && set.includes(department) ? department : set[0]
  if (id === undefined) return null
  const daily = Number(values.daily)
  const amount = Number(cleanAmount(values.amounts[id]))
  return (
    <div className="example">
      <p>
        {daily} {names.get(id)} {daily === 1 ? 'job' : 'jobs'} in a day: {daily} × {rupees(amount)} = {rupees(daily * amount)}.
      </p>
      <p>
        A day below {daily} earns nothing, unless the month reaches {jobsText(Number(values.monthly))}. Then every job earns.
      </p>
    </div>
  )
}
