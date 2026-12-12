import { Fragment, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatDate, formatMoney } from '../lib/format'
import { KEEP_INPUT, debounceConfig, useDebounced, useTypedText } from '../lib/hooks'
import { CustomerForm } from '../components/CustomerForm'
import { hasBalance } from '../lib/dues'
import { ClickableRow } from '../components/ClickableRow'
import { Field } from '../components/Field'
import { CustomerDueJobs, EyeIcon } from '../components/DueJobs'
import { Pagination } from '../components/Pagination'
import { PendingPayments } from '../components/PendingPayments'
import { Empty, ErrorNotice, Loading } from '../components/Status'

const PAGE_SIZE = 20

export function CustomersPage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  // What is typed is kept out of the address bar and browser history.
  const page = Math.max(1, Number(params.get('page')) || 1)
  const [text, setText] = useTypedText()
  const urlSearch = useDebounced(text.trim(), debounceConfig.ms)
  const [creating, setCreating] = useState(false)
  const [openDue, setOpenDue] = useState<number | null>(null)

  const list = useQuery({
    queryKey: ['customers', { search: urlSearch, page }],
    queryFn: () =>
      api.get('/api/v1/customers', { query: { search: urlSearch || undefined, page, page_size: PAGE_SIZE } }),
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
        <section className="card section" aria-labelledby="new-customer-heading">
          <h2 id="new-customer-heading">New customer</h2>
          <CustomerForm
            onDone={(c) => navigate(`/customers/${c.id}`)}
            onUseExisting={(d) => navigate(`/customers/${d.id}`)}
            onCancel={() => setCreating(false)}
          />
        </section>
      )}

      <div role="search" className="section">
        <Field label="Search by name or phone number" hint="Name, phone number (at least 4 digits), customer ID or vehicle number.">
          {(p) => (
            <input {...p} type="search" value={text} onChange={(e) => onSearch(e.target.value)} autoComplete="off" />
          )}
        </Field>
      </div>

      {list.isPending && <Loading label="Loading customers..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && list.data.items.length === 0 && (
        <Empty>{urlSearch ? `No customers match "${urlSearch}".` : 'No customers yet. Use "New customer" to add one.'}</Empty>
      )}
      {list.data && list.data.items.length > 0 && (
        <>
          <div className="table-wrap">
            <table>
              <caption className="visually-hidden">Customers</caption>
              <thead>
                <tr>
                  <th scope="col">Customer ID</th>
                  <th scope="col">Name</th>
                  <th scope="col">Mobile number</th>
                  <th scope="col">Added</th>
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
                        <td>{c.phone_masked ?? '-'}</td>
                        <td>{formatDate(c.created_at)}</td>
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
                          <Link className="btn btn-quiet" to={`/jobs/new?customer_id=${c.id}`}>
                            New job<span className="visually-hidden">: {c.name}</span>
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
          </div>
          <Pagination page={list.data.page} totalPages={list.data.total_pages} total={list.data.total} onPage={setPage} label="Customer pages" />
        </>
      )}
    </div>
  )
}
