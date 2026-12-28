import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api, type PostBody } from '../lib/api'
import { formatDate } from '../lib/format'
import { useOnce } from '../lib/hooks'
import { amountInput, amountProblem, cleanAmount, monthLabel, shiftMonth } from '../lib/performance'
import { COST_IDEAS } from '../lib/profit'
import type { CostRead } from '../lib/types'
import { Dialog } from './Dialog'
import { Field } from './Field'
import { SuggestBox } from './SuggestBox'

/** How many months back a monthly cost can start (an older one that is saved is added). */
const MONTHS = 12
const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Please try again.')

/** Admins: what the centre paid besides salaries, once or every month. */
export function CostDialog({
  cost,
  today,
  onClose,
  onDone,
}: {
  /** The one to correct; none to add a new one. */
  cost?: CostRead
  today: string
  onClose: () => void
  /** Saved (with the cost) or removed. */
  onDone: (saved: CostRead | null) => void
}) {
  const qc = useQueryClient()
  const once = useOnce()
  const thisMonth = today.slice(0, 7)
  const [name, setName] = useState(cost?.name ?? '')
  const [amount, setAmount] = useState(amountInput(cost?.amount ?? null))
  const [kind, setKind] = useState<CostRead['kind']>(cost?.kind ?? 'once')
  const [date, setDate] = useState(cost?.date ?? today)
  const [from, setFrom] = useState(cost?.from_month ?? thisMonth)
  const [until, setUntil] = useState(cost?.until_month ?? '')
  const [touched, setTouched] = useState(false)
  const [removing, setRemoving] = useState(false)

  const errors = {
    name: name.trim() ? undefined : 'Say what it is for.',
    amount: amountProblem(amount),
    date: kind === 'monthly' ? undefined : !date ? 'Choose the day.' : date > today ? 'Choose today or an earlier day.' : date < '2000-01-01' ? 'Use a date from 2000 on.' : undefined,
  }
  const shown: Partial<typeof errors> = touched ? errors : {}
  const done = (saved: CostRead | null) => qc.invalidateQueries({ queryKey: ['reports'] }).then(() => onDone(saved))
  const save = useMutation({
    mutationFn: () => {
      const body: PostBody<'/api/v1/costs'> = {
        name: name.trim(),
        kind,
        amount: cleanAmount(amount),
        ...(kind === 'once' ? { date } : { from_month: from, until_month: until || null }),
      }
      return cost ? api.put('/api/v1/costs/{cost_id}', { params: { cost_id: cost.id }, body }) : api.post('/api/v1/costs', { body })
    },
    onSuccess: done,
  })
  const remove = useMutation({
    mutationFn: () => api.delete('/api/v1/costs/{cost_id}', { params: { cost_id: cost!.id } }),
    onSuccess: () => done(null),
  })
  const pending = save.isPending || remove.isPending
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!errors.name && !errors.amount && !errors.date) void once(() => save.mutateAsync())
  }

  const starts = Array.from({ length: MONTHS }, (_, i) => shiftMonth(thisMonth, -i))
  if (!starts.includes(from)) starts.push(from)
  // From the first month to this one, and a later one that is saved.
  const ends: string[] = []
  for (let m = from; m <= thisMonth; m = shiftMonth(m, 1)) ends.push(m)
  if (until && !ends.includes(until)) ends.push(until)

  return (
    <Dialog title={cost ? `Edit ${cost.name}` : 'Add a cost'} onClose={onClose} busy={pending}>
      <form onSubmit={submit} noValidate>
        <Field label="What is it for?" required error={shown.name}>
          {(p) => (
            <SuggestBox inputId={p.id} options={COST_IDEAS} value={name} onPick={setName} maxLength={100} whole>
              <input {...p} data-autofocus="" value={name} maxLength={100} autoComplete="off" onChange={(e) => setName(e.target.value)} />
            </SuggestBox>
          )}
        </Field>
        <fieldset className="field plain-fieldset start-from">
          <legend>How often?</legend>
          <div className="radio-group">
            {(['once', 'monthly'] as const).map((k) => (
              <label key={k} className="radio-big">
                <input type="radio" name="cost-kind" checked={kind === k} onChange={() => setKind(k)} />
                {k === 'once' ? 'Once' : 'Every month'}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="field-pair">
          <Field label={kind === 'once' ? 'Amount (₹)' : 'Amount a month (₹)'} required error={shown.amount}>
            {(p) => <input {...p} inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />}
          </Field>
          {kind === 'once' && (
            <Field label="Date" required error={shown.date}>
              {(p) => <input {...p} type="date" min="2000-01-01" max={today} value={date} onChange={(e) => setDate(e.target.value)} />}
            </Field>
          )}
        </div>
        {kind === 'monthly' && (
          <>
            <div className="field-pair">
              <Field label="First month">
                {(p) => (
                  <select
                    {...p}
                    value={from}
                    onChange={(e) => {
                      setFrom(e.target.value)
                      if (until && until < e.target.value) setUntil('')
                    }}
                  >
                    {starts.map((m) => (
                      <option key={m} value={m}>
                        {monthLabel(m)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="Last month">
                {(p) => (
                  <select {...p} value={until} onChange={(e) => setUntil(e.target.value)}>
                    <option value="">It goes on</option>
                    {ends.map((m) => (
                      <option key={m} value={m}>
                        {monthLabel(m)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
            {cost?.kind === 'monthly' && <p className="hint">New price? Choose the last month of the old one here, then add the new price as a new cost.</p>}
          </>
        )}
        {(save.isError || remove.isError) && (
          <div role="alert" className="notice notice-error">
            {message(save.isError ? save.error : remove.error)}
          </div>
        )}
        {removing ? (
          <div role="group" aria-label="Remove this cost" className="notice notice-warning remove-cost">
            <p>
              Remove {cost!.name}
              {cost!.kind === 'once' ? ` of ${formatDate(cost!.date)}` : ''}? It stops counting{cost!.kind === 'monthly' ? ', also in past months' : ''}.
            </p>
            <div className="inline">
              <button type="button" className="btn btn-danger" disabled={pending} onClick={() => void once(() => remove.mutateAsync())}>
                {remove.isPending ? 'Removing...' : 'Yes, remove'}
              </button>
              <button type="button" className="btn" data-keep="" disabled={pending} onClick={() => setRemoving(false)}>
                Keep it
              </button>
            </div>
          </div>
        ) : null}
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {save.isPending ? 'Saving...' : cost ? 'Save' : 'Add cost'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={pending}>
            Cancel
          </button>
          {cost && !removing && (
            <button type="button" className="btn btn-quiet btn-danger" onClick={() => setRemoving(true)} disabled={pending}>
              Remove
            </button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
