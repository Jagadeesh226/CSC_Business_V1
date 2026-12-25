import { Fragment, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatMoney } from '../lib/format'
import { KEEP_INPUT, debounceConfig, useDebounced, useTypedText } from '../lib/hooks'
import { CustomerForm } from '../components/CustomerForm'
import { CustomerPhoto } from '../components/CustomerPhoto'
import { hasBalance } from '../lib/dues'
import { ClickableRow } from '../components/ClickableRow'
import { Icon } from '../components/Icon'
import { CustomerDueJobs, EyeIcon } from '../components/DueJobs'
import { Pagination } from '../components/Pagination'
import { WhatsAppLink } from '../components/WhatsAppLink'
import { whatsAppUrlFor } from '../lib/whatsapp'
import { PendingPayments } from '../components/PendingPayments'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { TableWrap } from '../components/TableWrap'

const PAGE_SIZE = 20
const SORTS = [
  ['regular', 'Regular customers first'],
  ['name', 'Name A\u2013Z'],
  ['recent', 'Newest'],
] as const
type Sort = (typeof SORTS)[number][0]
const asSort = (v: string | null): Sort => SORTS.find(([k]) => k === v)?.[0] ?? 'regular'

export function CustomersPage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  // What is typed is kept out of the address bar and browser history.
  const page = Math.max(1, Number(params.get('page')) || 1)
  const sort = asSort(params.get('sort'))
  const [text, setText] = useTypedText()
  const urlSearch = useDebounced(text.trim(), debounceConfig.ms)
  // Home's "New customer" button opens the form straight away (/customers?new=1).
  const [fromLink] = useState(() => params.get('new') === '1')
  const [creating, setCreating] = useState(fromLink)
  const newFormRef = useRef<HTMLElement>(null)
  // Read ?new=1 once, then take it out of the address (so Back or a reload does not reopen the
  // form), and put the cursor in the form's first field.
  useEffect(() => {
    if (!fromLink) return
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('new')
        return next
      },
      { replace: true, state: KEEP_INPUT },
    )
    newFormRef.current?.querySelector<HTMLElement>('input, select, textarea')?.focus()
  }, [fromLink, setParams])
  const [openDue, setOpenDue] = useState<number | null>(null)

  const list = useQuery({
    queryKey: ['customers', { search: urlSearch, page, sort }],
    queryFn: () =>
      api.get('/api/v1/customers', { query: { search: urlSearch || undefined, page, page_size: PAGE_SIZE, sort } }),
    placeholderData: keepPreviousData,
  })

  const setPage = (p: number) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.set('page', String(p))
        return next
      },
      { state: KEEP_INPUT },
    )
  const setSort = (value: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('page')
        if (value === 'regular') next.delete('sort')
        else next.set('sort', value)
        return next
      },
      { state: KEEP_INPUT },
    )
  const onSearch = (value: string) => {
    setText(value)
    // A new search starts again from the first page.
    if (params.has('page')) setParams({}, { replace: true, state: KEEP_INPUT })
  }

  return (
    <div className="customers-page">
      <div className="page-head">
        <h1>Customers</h1>
        <div className="actions">
          <PendingPayments />
          {!creating && (
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              <Icon name="plus" />
              New customer
            </button>
          )}
        </div>
      </div>

      {creating && (
        <section className="card section" aria-labelledby="new-customer-heading" ref={newFormRef}>
          <h2 id="new-customer-heading">New customer</h2>
          <CustomerForm
            onDone={(c) => navigate(`/customers/${c.id}`)}
            onUseExisting={(d) => navigate(`/customers/${d.id}`)}
            onCancel={() => setCreating(false)}
          />
        </section>
      )}

      <div role="search" className="list-toolbar">
        <div className="cust-search">
          <label htmlFor="customer-search" className="visually-hidden">
            Search by name or phone number
          </label>
          <Icon name="search" />
          <input
            id="customer-search"
            type="search"
            value={text}
            onChange={(e) => onSearch(e.target.value)}
            autoComplete="off"
            placeholder="Search name, phone, ID or vehicle..."
            aria-describedby="customer-search-hint"
          />
          <span id="customer-search-hint" className="visually-hidden">
            Name, phone number (at least 4 digits), customer ID or vehicle number.
          </span>
        </div>
        <div className="sort-box">
          <span aria-hidden="true">Sort:</span>
          <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value)}>
            {SORTS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <Icon name="chevron-down" />
        </div>
      </div>

      {list.isPending && <Loading label="Loading customers..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && list.data.items.length === 0 && (
        <Empty>{urlSearch ? `No customers match "${urlSearch}".` : 'No customers yet. Use "New customer" to add one.'}</Empty>
      )}
      {list.data && list.data.items.length > 0 && (
        <>
          <TableWrap>
            <table className="customers-table">
              <caption className="visually-hidden">Customers</caption>
              <thead>
                <tr>
                  <th scope="col">Customer</th>
                  <th scope="col">Mobile number</th>
                  <th scope="col">Vehicle</th>
                  <th scope="col" className="num">Open jobs</th>
                  <th scope="col" className="num">Balance due</th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((c) => {
                  const due = hasBalance(c.balance_due)
                  const expanded = due && openDue === c.id
                  const wa = whatsAppUrlFor(c.phone ?? c.phone_masked)
                  return (
                    <Fragment key={c.id}>
                      <ClickableRow to={`/customers/${c.id}`}>
                        <td>
                          <span className="customer-cell">
                            <CustomerPhoto id={c.id} version={c.photo_version} />
                            <span>
                              <Link className="customer-name" to={`/customers/${c.id}`}>
                                {c.name}
                              </Link>
                              <span className="customer-id">ID {c.id}</span>
                            </span>
                          </span>
                        </td>
                        <td className="muted">{c.phone ?? c.phone_masked ?? '—'}</td>
                        <td className="mono muted">{c.vehicle_registration || '—'}</td>
                        <td className="num">{c.open_job_count ?? '—'}</td>
                        <td className="num">
                          <span className="due-cell">
                            <span className={due ? 'money money-due' : 'money money-clear'}>{formatMoney(c.balance_due)}</span>
                            {due && (
                              <button
                                type="button"
                                className="btn btn-quiet btn-icon btn-tiny"
                                aria-label={`${expanded ? 'Hide' : 'Show'} pending payment for ${c.name}`}
                                aria-expanded={expanded}
                                aria-controls={`due-row-${c.id}`}
                                onClick={() => setOpenDue(expanded ? null : c.id)}
                              >
                                <EyeIcon />
                              </button>
                            )}
                          </span>
                        </td>
                        <td className="row-actions-cell">
                          <span className="row-actions">
                            {wa ? (
                              <WhatsAppLink
                                link={wa}
                                subject={c.name}
                                text={
                                  <>
                                    <Icon name="message" />
                                    <span className="visually-hidden">WhatsApp</span>
                                  </>
                                }
                                className="btn btn-quiet btn-icon btn-tiny row-action-wa"
                              />
                            ) : (
                              <span className="hint row-action-none">No WhatsApp</span>
                            )}
                            <Link className="btn btn-quiet btn-icon btn-tiny" to={`/jobs/new?customer_id=${c.id}`} title="New job">
                              <Icon name="plus" />
                              <span className="visually-hidden">New job: {c.name}</span>
                            </Link>
                            <Link className="btn btn-quiet btn-icon btn-tiny" to={`/customers/${c.id}?tab=documents`} title="Documents">
                              <Icon name="documents" />
                              <span className="visually-hidden">Documents: {c.name}</span>
                            </Link>
                          </span>
                        </td>
                      </ClickableRow>
                      {expanded && (
                        <tr id={`due-row-${c.id}`}>
                          <td colSpan={6}>
                            <CustomerDueJobs customerId={c.id} name={c.name} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </TableWrap>
          <Pagination page={list.data.page} totalPages={list.data.total_pages} total={list.data.total} onPage={setPage} label="Customer pages" />
        </>
      )}
    </div>
  )
}
