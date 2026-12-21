import { Fragment, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatMoney } from '../lib/format'
import { KEEP_INPUT, debounceConfig, useDebounced, useTypedText } from '../lib/hooks'
import { CustomerForm } from '../components/CustomerForm'
import { hasBalance } from '../lib/dues'
import { ClickableRow } from '../components/ClickableRow'
import { Field } from '../components/Field'
import { CustomerDueJobs, EyeIcon } from '../components/DueJobs'
import { Pagination } from '../components/Pagination'
import { WhatsAppLink } from '../components/WhatsAppLink'
import { whatsAppUrlFor } from '../lib/whatsapp'
import { PendingPayments } from '../components/PendingPayments'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { TableWrap } from '../components/TableWrap'
import { MoreFilters } from '../components/MoreFilters'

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
    <div>
      <div className="page-head">
        <h1>Customers</h1>
        <div className="actions">
          <PendingPayments />
          {!creating && (
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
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

      <div role="search" className="section filters filters-customers">
        <Field label="Search by name or phone number" hint="Name, phone number (at least 4 digits), customer ID or vehicle number.">
          {(p) => (
            <input {...p} type="search" value={text} onChange={(e) => onSearch(e.target.value)} autoComplete="off" />
          )}
        </Field>
        <MoreFilters label="Sort">
          <Field label="Sort">
            {(p) => (
              <select {...p} value={sort} onChange={(e) => setSort(e.target.value)}>
                {SORTS.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </MoreFilters>
      </div>

      {list.isPending && <Loading label="Loading customers..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && list.data.items.length === 0 && (
        <Empty>{urlSearch ? `No customers match "${urlSearch}".` : 'No customers yet. Use "New customer" to add one.'}</Empty>
      )}
      {list.data && list.data.items.length > 0 && (
        <>
          <TableWrap>
            <table>
              <caption className="visually-hidden">Customers</caption>
              <thead>
                <tr>
                  <th scope="col">Customer ID</th>
                  <th scope="col">Name</th>
                  <th scope="col">Mobile number</th>
                  <th scope="col" className="num">Visits</th>
                  <th scope="col">Balance</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((c) => {
                  const due = hasBalance(c.balance_due)
                  const expanded = due && openDue === c.id
                  return (
                    <Fragment key={c.id}>
                      <ClickableRow to={`/customers/${c.id}`}>
                        <td>{c.id}</td>
                        <td>
                          <Link to={`/customers/${c.id}`}>{c.name}</Link>
                        </td>
                        <td>{c.phone ?? c.phone_masked ?? '-'}</td>
                        <td className="num">{c.visit_count}</td>
                        <td>
                          {due && (
                            <span className="due-cell">
                              <span>{formatMoney(c.balance_due)} due</span>
                              <button
                                type="button"
                                className="btn btn-icon"
                                aria-label={`${expanded ? 'Hide' : 'Show'} pending payment for ${c.name}`}
                                aria-expanded={expanded}
                                aria-controls={`due-row-${c.id}`}
                                onClick={() => setOpenDue(expanded ? null : c.id)}
                              >
                                <EyeIcon />
                              </button>
                            </span>
                          )}
                        </td>
                        <td>
                          <WhatsAppLink
                            link={whatsAppUrlFor(c.phone ?? c.phone_masked)}
                            subject={c.name}
                            text="WhatsApp"
                            className="btn btn-whatsapp"
                            noLinkText="No WhatsApp"
                          />{' '}
                          <Link className="btn btn-quiet" to={`/jobs/new?customer_id=${c.id}`}>
                            New job<span className="visually-hidden">: {c.name}</span>
                          </Link>{' '}
                          <Link className="btn btn-quiet" to={`/customers/${c.id}?tab=documents`}>
                            Documents<span className="visually-hidden">: {c.name}</span>
                          </Link>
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
