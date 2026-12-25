import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { PERFORMANCE_KEY, amountInput, amountProblem, cleanAmount, jobsText, monthLabel, rupees, shiftMonth } from '../lib/performance'
import type { Targets, TargetsRead } from '../lib/types'
import { Dialog } from './Dialog'
import { Field } from './Field'
import { ErrorNotice, Loading } from './Status'

type From = 'this_month' | 'next_month'
interface Values {
  daily: string
  monthly: string
  bonus: string
  extra: string
}

const valuesOf = (t: Targets): Values => ({
  daily: String(t.daily_target),
  monthly: String(t.monthly_target),
  bonus: amountInput(t.bonus_amount),
  extra: amountInput(t.extra_per_job),
})
const wholeNumber = (typed: string) => (/^\d{1,5}$/.test(typed.trim()) ? Number(typed) : NaN)

function problemsOf(v: Values): Partial<Values> {
  const problems: Partial<Values> = {}
  const daily = wholeNumber(v.daily)
  const monthly = wholeNumber(v.monthly)
  if (!(daily >= 1 && daily <= 1000)) problems.daily = 'Enter a whole number from 1 to 1000.'
  if (!(monthly >= 1 && monthly <= 30000)) problems.monthly = 'Enter a whole number from 1 to 30000.'
  else if (monthly < daily) problems.monthly = 'This cannot be less than the daily target.'
  if (cleanAmount(v.bonus)) problems.bonus = amountProblem(v.bonus)
  if (cleanAmount(v.extra)) problems.extra = cleanAmount(v.bonus) ? amountProblem(v.extra) : 'Set the bonus for the month first.'
  return problems
}

/** Admins: the targets, and what reaching the month's target earns. */
export function TargetsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const saved = useQuery({ queryKey: [...PERFORMANCE_KEY, 'targets'], queryFn: () => api.get('/api/v1/performance/targets') })
  // Never the numbers kept from an earlier look: another admin may have changed them.
  const fresh = saved.isFetchedAfterMount && !saved.isError ? saved.data : undefined
  return (
    <Dialog title="Targets and bonus" onClose={onClose}>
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
  const problems = problemsOf(values)
  // The bonus is one fixed amount; the extra for each job is only there where it was set before.
  const withExtra = now.extra_per_job !== null || next.extra_per_job !== null
  const shown = touched ? problems : {}
  const nextMonth = monthLabel(shiftMonth(now.month, 1))

  const save = useMutation({
    mutationFn: () =>
      api.put('/api/v1/performance/targets', {
        body: {
          applies_from: from,
          daily_target: wholeNumber(values.daily),
          monthly_target: wholeNumber(values.monthly),
          bonus_amount: cleanAmount(values.bonus) || null,
          extra_per_job: cleanAmount(values.extra) || null,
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
    if (Object.values(problems).some(Boolean) || save.isPending) return
    save.mutate()
  }
  const input = (key: keyof Values, inputMode: 'numeric' | 'decimal') => ({
    inputMode,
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
          {(p) => <input {...p} {...input('daily', 'numeric')} data-autofocus="" />}
        </Field>
        <Field label="Jobs a month" required error={shown.monthly}>
          {(p) => <input {...p} {...input('monthly', 'numeric')} />}
        </Field>
      </div>
      <div className="field-pair">
        <Field label="Bonus for the month (₹)" error={shown.bonus} hint="For reaching the month's target. Empty means no amount yet.">
          {(p) => <input {...p} {...input('bonus', 'decimal')} />}
        </Field>
        {withExtra && (
          <Field label="Extra for each job above (₹)" error={shown.extra} hint="Optional.">
            {(p) => <input {...p} {...input('extra', 'decimal')} />}
          </Field>
        )}
      </div>
      <Example values={values} valid={!Object.values(problems).some(Boolean)} />
      {save.isError && (
        <div role="alert" className="notice notice-error">
          {save.error instanceof ApiError ? save.error.message : 'Something went wrong. Please try again.'}
        </div>
      )}
      <p className="hint">Every employee sees the targets and the bonus. Months that are over keep theirs.</p>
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

/** The rule in one worked example, so a wrong number is noticed before it is saved. */
function Example({ values, valid }: { values: Values; valid: boolean }) {
  const bonus = Number(cleanAmount(values.bonus))
  if (!valid || !bonus) return null
  const extra = Number(cleanAmount(values.extra))
  const monthly = Number(values.monthly)
  const above = 20
  return (
    <p className="example">
      {extra
        ? `Example: ${jobsText(monthly + above)} in a month earn ${rupees(bonus)} + ${above} × ${rupees(extra)} = ${rupees(bonus + above * extra)}.`
        : `Example: ${jobsText(monthly)} or more in a month earn ${rupees(bonus)}.`}
    </p>
  )
}
