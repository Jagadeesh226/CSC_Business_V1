import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState, type ComponentProps } from 'react'
import { Link } from 'react-router-dom'
import { api, type GetQuery } from '../lib/api'
import { codeParam, isIsoDate, pageParam, positiveId } from '../lib/admin'
import { formatDateTime } from '../lib/format'
import { useUrlFilters } from '../lib/hooks'
import { Field } from '../components/Field'
import { JsonDetails } from '../components/JsonDetails'
import { Pagination } from '../components/Pagination'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { ClickableRow } from '../components/ClickableRow'
import { TableWrap } from '../components/TableWrap'
import { MoreFilters } from '../components/MoreFilters'
import { countActive } from '../lib/filters'

type AuditQuery = NonNullable<GetQuery<'/api/v1/audit-logs'>>

const PAGE_SIZE = 50
// The backend allows one year at a time (inclusive).
const MAX_DAYS = 366

/** A text box whose value is applied to the address (checked first) when the person leaves it or presses Enter. */
function AppliedInput({
  value,
  normalize,
  onApply,
  numeric,
  ...rest
}: { value: string; normalize: (v: string) => string; onApply: (v: string) => void; numeric?: boolean } & Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'onBlur' | 'onKeyDown'>) {
  const [text, setText] = useState(value)
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    // The address changed (Clear filters, back button): show what it now says.
    setSeen(value)
    setText(value)
  }
  const apply = () => {
    const next = normalize(text)
    setText(next)
    if (next !== value) onApply(next)
  }
  return (
    <input
      {...rest}
      type="text"
      inputMode={numeric ? 'numeric' : undefined}
      autoComplete="off"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={apply}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          apply()
        }
      }}
    />
  )
}

const day = (v: string) => Date.parse(`${v}T00:00:00Z`)

/** Why a pair of dates cannot be asked for, or '' when it can. */
function rangeProblem(from: string, to: string): string {
  if (!from || !to) return ''
  if (day(from) > day(to)) return 'The start date is after the end date.'
  if ((day(to) - day(from)) / 86_400_000 + 1 > MAX_DAYS) return 'Choose at most one year at a time.'
  return ''
}

export function AuditLogPage() {
  const { params, update, setParams } = useUrlFilters()
  // Every value from the address bar is checked; anything odd is ignored.
  const action = codeParam(params.get('action'))
  const entityType = codeParam(params.get('entity_type'))
  const entityId = positiveId(params.get('entity_id'))
  const actor = positiveId(params.get('user_id'))
  const rawFrom = params.get('from') ?? ''
  const rawTo = params.get('to') ?? ''
  const from = isIsoDate(rawFrom) ? rawFrom : ''
  const to = isIsoDate(rawTo) ? rawTo : ''
  const page = pageParam(params.get('page'))
  const problem = rangeProblem(from, to)

  const people = useQuery({
    queryKey: ['users', 'admin', 'audit-actors'],
    queryFn: () => api.get('/api/v1/users', { query: { page_size: 100 } }),
  })

  const query: AuditQuery = {
    page,
    page_size: PAGE_SIZE,
    action: action || undefined,
    entity_type: entityType || undefined,
    entity_id: entityId,
    user_id: actor,
    date_from: from || undefined,
    date_to: to || undefined,
  }
  const list = useQuery({
    queryKey: ['audit-logs', query],
    queryFn: () => api.get('/api/v1/audit-logs', { query }),
    placeholderData: keepPreviousData,
    enabled: !problem,
  })
  const filtered = Boolean(action || entityType || entityId || actor || from || to)
  const items = list.data?.items ?? []

  return (
    <div>
      <div className="page-head">
        <h1>Audit log</h1>
      </div>
      <p className="hint">
        Who did what, newest first. Dates are the centre&apos;s calendar (India time).
      </p>
      <form className="filters card section" aria-label="Filter the audit log" onSubmit={(e) => e.preventDefault()}>
        <MoreFilters
          activeCount={countActive([actor, action, entityType, entityId, from, to])}
          error={problem || undefined}
          onClear={filtered ? () => setParams({}, { replace: true }) : undefined}
        >
        <Field label="Who">
          {(p) => (
            <select {...p} value={actor ? String(actor) : ''} onChange={(e) => update({ user_id: e.target.value })}>
              <option value="">Anyone</option>
              {actor && !(people.data?.items ?? []).some((u) => u.id === actor) && <option value={actor}>User {actor}</option>}
              {(people.data?.items ?? []).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                  {u.is_active ? '' : ' (inactive)'}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Action" hint="For example job_created.">
          {(p) => <AppliedInput {...p} value={action} maxLength={100} normalize={(v) => codeParam(v.trim().toLowerCase())} onApply={(v) => update({ action: v })} />}
        </Field>
        <Field label="Record type" hint="For example customer or job.">
          {(p) => <AppliedInput {...p} value={entityType} maxLength={100} normalize={(v) => codeParam(v.trim().toLowerCase())} onApply={(v) => update({ entity_type: v })} />}
        </Field>
        <Field label="Record number">
          {(p) => <AppliedInput {...p} value={entityId ? String(entityId) : ''} maxLength={10} numeric normalize={(v) => (positiveId(v.trim()) ? v.trim() : '')} onApply={(v) => update({ entity_id: v })} />}
        </Field>
        <Field label="From date" error={problem}>
          {(p) => <input {...p} type="date" value={from} max={to || undefined} onChange={(e) => update({ from: e.target.value })} />}
        </Field>
        <Field label="To date">
          {(p) => <input {...p} type="date" value={to} min={from || undefined} onChange={(e) => update({ to: e.target.value })} />}
        </Field>
        </MoreFilters>
      </form>

      {!problem && list.isPending && <Loading label="Loading the audit log..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && items.length === 0 && <Empty>{filtered ? 'No entries match these filters.' : 'Nothing has been recorded yet.'}</Empty>}
      {items.length > 0 && (
        <TableWrap layout="scroll">
          <table>
            <caption className="visually-hidden">Audit log, newest first</caption>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Who</th>
                <th scope="col">Action</th>
                <th scope="col">Record</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <ClickableRow key={e.id} to={e.entity_id !== null ? recordPath(e.entity_type, e.entity_id) : undefined}>
                  <td>{formatDateTime(e.created_at)}</td>
                  <td>{e.user ? e.user.name : <span className="hint">System</span>}</td>
                  <td>{e.action}</td>
                  <td>
                    {e.entity_type}
                    {e.entity_id !== null && <> #{e.entity_id}</>}
                    {e.entity_id !== null && recordLink(e.entity_type, e.entity_id)}
                  </td>
                  <td>
                    <details>
                      <summary>
                        Show details <span className="visually-hidden">for entry {e.id}</span>
                      </summary>
                      <JsonDetails data={e.details} />
                    </details>
                  </td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {list.data && (
        <Pagination page={list.data.page} totalPages={list.data.total_pages} total={list.data.total} onPage={(p) => update({ page: String(p) })} label="Audit log pages" />
      )}
    </div>
  )
}

const LINKS: Record<string, string> = { customer: 'customers', job: 'jobs', vehicle: 'vehicles', receipt: 'receipts', document: 'documents', service: 'services' }
function recordPath(type: string, id: number): string | undefined {
  const base = LINKS[type]
  return base ? `/${base}/${id}` : undefined
}
function recordLink(type: string, id: number) {
  const base = LINKS[type]
  if (!base) return null
  return (
    <>
      {' '}
      <Link to={`/${base}/${id}`}>
        Open <span className="visually-hidden">{`${type} ${id}`}</span>
      </Link>
    </>
  )
}
