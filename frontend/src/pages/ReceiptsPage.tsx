import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { positiveId } from '../lib/admin'
import { api, type GetQuery } from '../lib/api'
import { PAYMENT_METHODS, formatDate, formatMoney, paymentMethodLabel } from '../lib/format'
import { KEEP_INPUT, debounceConfig, useDebounced, useTypedText } from '../lib/hooks'
import { ClickableRow } from '../components/ClickableRow'
import { DateInput } from '../components/DateInput'
import { Field } from '../components/Field'
import { Pagination } from '../components/Pagination'
import { PersonFilter } from '../components/PersonFilter'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { TableWrap } from '../components/TableWrap'
import { MoreFilters } from '../components/MoreFilters'
import { countActive } from '../lib/filters'

type ReceiptQuery = NonNullable<GetQuery<'/api/v1/receipts'>>

const PAGE_SIZE = 20
const STATUSES: [string, string][] = [
  ['issued', 'Issued'],
  ['cancelled', 'Cancelled'],
]
const oneOf = (value: string, allowed: string[]) => (allowed.includes(value) ? value : '')
const DATE = /^\d{4}-\d{2}-\d{2}$/

export function ReceiptsPage() {
  const me = useMe()
  const isAdmin = me.data?.role === 'admin'
  const [params, setParams] = useSearchParams()
  const get = (k: string) => params.get(k) ?? ''
  const [text, setText] = useTypedText()
  const search = useDebounced(text.trim(), debounceConfig.ms)
  const page = Math.max(1, Number(params.get('page')) || 1)
  const method = oneOf(get('method'), PAYMENT_METHODS)
  const status = oneOf(get('status'), STATUSES.map(([v]) => v))
  // Only an admin may choose whose payments to see.
  const issuedBy = isAdmin ? positiveId(get('issued_by')) : undefined
  const dateFrom = DATE.test(get('date_from')) ? get('date_from') : ''
  const dateTo = DATE.test(get('date_to')) ? get('date_to') : ''
  const rangeError = dateFrom && dateTo && dateFrom > dateTo ? 'The "from" date must be on or before the "to" date.' : ''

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

  const query: ReceiptQuery = {
    page,
    page_size: PAGE_SIZE,
    search: search || undefined,
    method: (method || undefined) as ReceiptQuery['method'],
    status: (status || undefined) as ReceiptQuery['status'],
    issued_by: issuedBy,
    date_from: dateFrom || undefined,
    date_to: dateTo || undefined,
  }
  const list = useQuery({
    queryKey: ['receipts', query],
    queryFn: () => api.get('/api/v1/receipts', { query }),
    placeholderData: keepPreviousData,
    enabled: !rangeError,
  })

  const filtered = search !== '' || Boolean(issuedBy || method || status || dateFrom || dateTo)
  const select = (key: string, value: string, label: string, options: [string, string][]) => (
    <Field label={label}>
      {(p) => (
        <select {...p} value={value} onChange={(e) => update({ [key]: e.target.value })}>
          <option value="">Any</option>
          {options.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      )}
    </Field>
  )

  return (
    <div>
      <div className="page-head">
        <h1>Payments</h1>
      </div>

      <form className="filters card section" aria-label="Filter receipts" onSubmit={(e) => e.preventDefault()}>
        <Field label="Search receipts" hint="Receipt number, job number or customer name.">
          {(p) => (
            <input
              {...p}
              type="search"
              value={text}
              maxLength={100}
              autoComplete="off"
              onChange={(e) => {
                setText(e.target.value)
                if (params.has('page')) update({})
              }}
            />
          )}
        </Field>
        <MoreFilters
          activeCount={countActive([issuedBy, method, status, dateFrom, dateTo])}
          error={rangeError || undefined}
          onClear={
            filtered
              ? () => {
                  setText('')
                  setParams({}, { replace: true })
                }
              : undefined
          }
        >
        {isAdmin && <PersonFilter label="Issued by" value={issuedBy} onChange={(id) => update({ issued_by: id })} />}
        {select('method', method, 'Type', PAYMENT_METHODS.map((m) => [m, paymentMethodLabel(m)]))}
        {select('status', status, 'Status', STATUSES)}
        <Field label="Issued from">
          {(p) => <DateInput {...p} value={dateFrom} onChange={(v) => update({ date_from: v })} />}
        </Field>
        <Field label="Issued to" error={rangeError || undefined}>
          {(p) => <DateInput {...p} value={dateTo} onChange={(v) => update({ date_to: v })} />}
        </Field>
        </MoreFilters>
      </form>

      {!rangeError && list.isPending && <Loading label="Loading receipts..." />}
      {!rangeError && list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {!rangeError && list.data && list.data.items.length === 0 && (
        <Empty>{filtered ? 'No receipts match these filters.' : 'Receipts are created when a payment is recorded on a job.'}</Empty>
      )}
      {!rangeError && list.data && list.data.items.length > 0 && (
        <>
          <TableWrap>
            <table>
              <caption className="visually-hidden">Payments</caption>
              <thead>
                <tr>
                  <th scope="col">Service</th>
                  <th scope="col">Customer</th>
                  <th scope="col" className="num">
                    Amount
                  </th>
                  <th scope="col" className="num">
                    Balance
                  </th>
                  <th scope="col">Type</th>
                  {isAdmin && <th scope="col">Issued by</th>}
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((r) => (
                  <ClickableRow key={r.id} to={`/receipts/${r.id}`}>
                    <td>
                      <strong>{r.service_name ?? '-'}</strong>
                      <br />
                      <small className="hint">
                        <Link to={`/receipts/${r.id}`}>{r.receipt_number}</Link> · <span className="date">{formatDate(r.issued_at)}</span> · Job {r.job_number}
                      </small>
                    </td>
                    <td>{r.customer_name}</td>
                    <td className="num">{formatMoney(r.amount)}</td>
                    <td className="num">{formatMoney(r.balance_after)}</td>
                    <td>{paymentMethodLabel(r.method)}</td>
                    {isAdmin && <td>{r.issued_by?.name ?? '-'}</td>}
                    <td>{r.status === 'cancelled' ? <span className="status-cancelled">Cancelled</span> : 'Issued'}</td>
                  </ClickableRow>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <Pagination
            page={list.data.page}
            totalPages={list.data.total_pages}
            total={list.data.total}
            onPage={(p) => update({ page: String(p) })}
            label="Receipt pages"
          />
        </>
      )}
    </div>
  )
}
