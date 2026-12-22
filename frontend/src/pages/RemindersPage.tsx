import { useSearchParams } from 'react-router-dom'
import { KEEP_INPUT } from '../lib/hooks'
import { EXPIRY_TYPES, REMINDER_STATUSES, expiryLabel } from '../lib/vehicles'
import { Field } from '../components/Field'
import { RemindersPanel } from '../components/RemindersPanel'
import { MoreFilters } from '../components/MoreFilters'
import { countActive } from '../lib/filters'
import { Help } from '../components/Help'

export function RemindersPage() {
  const [params, setParams] = useSearchParams()
  const status = REMINDER_STATUSES.some(([v]) => v === params.get('status')) ? (params.get('status') as string) : 'open'
  const type = EXPIRY_TYPES.some((t) => t === params.get('type')) ? (params.get('type') as string) : ''
  const page = Math.max(1, Number(params.get('page')) || 1)
  const update = (changes: Record<string, string>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(changes)) {
          if (v) next.set(k, v)
          else next.delete(k)
        }
        if (!('page' in changes)) next.delete('page')
        return next
      },
      { replace: true, state: KEEP_INPUT },
    )
  return (
    <div>
      <div className="page-head">
        <div className="title-help">
          <h1>Reminders</h1>
          <Help label="About reminders">
            <p>Reminders are vehicle dates you need to chase with the customer. Notifications tell you what has happened in the system.</p>
            <p>
              You are reminded three times: when 20, 10 and 5 days are left before a validity date. A newer reminder replaces the older one in this list. Open the WhatsApp link to write to the customer (nothing is sent until you press Send in
              WhatsApp), then mark the reminder done. Dates that have already passed are on the Expiries list of Vehicles.
            </p>
          </Help>
        </div>
      </div>
      <form className="filters card section" aria-label="Filter reminders" onSubmit={(e) => e.preventDefault()}>
        <MoreFilters
          activeCount={countActive([status !== 'open', type])}
          onClear={status !== 'open' || type ? () => update({ status: '', type: '' }) : undefined}
          clearOnWideScreens={false}
        >
        <Field label="Status">
          {(p) => (
            <select {...p} value={status} onChange={(e) => update({ status: e.target.value === 'open' ? '' : e.target.value })}>
              {REMINDER_STATUSES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Document">
          {(p) => (
            <select {...p} value={type} onChange={(e) => update({ type: e.target.value })}>
              <option value="">All</option>
              {EXPIRY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {expiryLabel(t)}
                </option>
              ))}
            </select>
          )}
        </Field>
        </MoreFilters>
      </form>
      <RemindersPanel status={status} expiryType={type || undefined} page={page} onPage={(p) => update({ page: String(p) })} />
    </div>
  )
}
