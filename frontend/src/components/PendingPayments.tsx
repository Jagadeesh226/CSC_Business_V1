import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatMoney } from '../lib/format'
import { debounceConfig, useDebounced } from '../lib/hooks'
import { Dialog } from './Dialog'
import { DueJobsTable } from './DueJobs'
import { Field } from './Field'
import { Pagination } from './Pagination'
import { Empty, ErrorNotice, Loading } from './Status'
import { vehicleSearchText } from '../lib/capitals'

const PAGE_SIZE = 10

/** The "Pending payments" button (count and total) that opens the list of who still owes money. */
export function PendingPayments() {
  const [open, setOpen] = useState(false)
  const summary = useQuery({
    queryKey: ['dues', 'summary'],
    queryFn: () => api.get('/api/v1/dues', { query: { page: 1, page_size: 1 } }),
  })
  const s = summary.data
  const owing = s !== undefined && s.customer_count > 0
  return (
    <>
      {/* The total is shown; the number of customers is read out with it. */}
      <button type="button" className={owing ? 'pending-pill pending-pill-due' : 'pending-pill'} onClick={() => setOpen(true)} aria-haspopup="dialog">
        {s === undefined ? (
          'Pending payments'
        ) : !owing ? (
          'Pending payments: none'
        ) : (
          <>
            Pending payments: {formatMoney(s.total_due)}{' '}
            <span className="visually-hidden">
              from {s.customer_count} {s.customer_count === 1 ? 'customer' : 'customers'}
            </span>
          </>
        )}
      </button>
      {open && <PendingDialog onClose={() => setOpen(false)} />}
    </>
  )
}

function PendingDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('')
  const [page, setPage] = useState(1)
  const search = useDebounced(text.trim(), debounceConfig.ms)
  const dues = useQuery({
    queryKey: ['dues', 'list', { search, page }],
    queryFn: () => api.get('/api/v1/dues', { query: { search: search || undefined, page, page_size: PAGE_SIZE } }),
    placeholderData: keepPreviousData,
  })
  const d = dues.data
  const lastPage = d ? Math.max(d.total_pages, 1) : 1
  const stale = dues.isPlaceholderData
  // After a search or refresh the current page may no longer exist: go back to the last one.
  if (d && !stale && page > lastPage) setPage(lastPage)
  return (
    <Dialog title="Pending payments" onClose={onClose}>
      <div className="dialog-wide">
        <Field label="Search pending payments" hint="Customer name, mobile number or vehicle number.">
          {(p) => (
            <input
              {...p}
              type="search"
              value={text}
              autoComplete="off"
              onChange={(e) => {
                setText(vehicleSearchText(e))
                setPage(1)
              }}
            />
          )}
        </Field>
        {dues.isPending && <Loading label="Loading pending payments..." />}
        {dues.isError && <ErrorNotice error={dues.error} onRetry={() => void dues.refetch()} />}
        {d && d.items.length === 0 && <Empty>{search ? `No pending payments match "${search}".` : 'Nobody has a payment pending.'}</Empty>}
        {d &&
          d.items.map((c) => (
            <section key={c.id} className="due-customer" aria-label={`Pending payment: ${c.name}`}>
              <h3>
                <Link to={`/customers/${c.id}`}>{c.name}</Link>
              </h3>
              <p>
                {c.phone_masked ?? '-'} · Total due <strong>{formatMoney(c.total_due)}</strong>
              </p>
              <DueJobsTable jobs={c.jobs} caption={`Pending jobs for ${c.name}`} />
            </section>
          ))}
        {d && <Pagination page={d.page} totalPages={d.total_pages} total={d.total} onPage={setPage} label="Pending payment pages" />}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Dialog>
  )
}
