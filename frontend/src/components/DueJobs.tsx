import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatDate, formatMoney } from '../lib/format'
import type { DueJob } from '../lib/types'
import { ErrorNotice, Loading } from './Status'
import { ClickableRow } from './ClickableRow'
import { TableWrap } from './TableWrap'

/** An eye drawn inline (no icon library). Decorative: the button carries the label. */
export function EyeIcon() {
  return (
    <svg className="eye-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" focusable="false">
      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

/** The jobs that still owe money: job (linked), service, date, fees, paid and balance. */
export function DueJobsTable({ jobs, caption }: { jobs: DueJob[]; caption: string }) {
  return (
    <TableWrap>
      <table>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Service</th>
            <th scope="col">Date</th>
            <th scope="col" className="num">
              Fees
            </th>
            <th scope="col" className="num">
              Paid
            </th>
            <th scope="col" className="num">
              Balance
            </th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((j) => (
            <ClickableRow key={j.id} to={`/jobs/${j.id}`}>
              <td>
                <Link to={`/jobs/${j.id}`}>{j.job_number}</Link>
              </td>
              <td>{j.service_name ?? j.title}</td>
              <td className="date">{formatDate(j.created_at)}</td>
              <td className="num">{formatMoney(j.fees_total)}</td>
              <td className="num">{formatMoney(j.paid)}</td>
              <td className="num">{formatMoney(j.balance)}</td>
            </ClickableRow>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}

/** One customer's due jobs, fetched from /dues?customer_id=. Shows nothing when there are none. */
export function CustomerDueJobs({ customerId, name }: { customerId: number; name: string }) {
  const dues = useQuery({
    queryKey: ['dues', { customerId }],
    queryFn: () => api.get('/api/v1/dues', { query: { customer_id: customerId, page: 1, page_size: 50 } }),
  })
  if (dues.isPending) return <Loading label="Loading pending payments..." />
  if (dues.isError) return <ErrorNotice error={dues.error} onRetry={() => void dues.refetch()} />
  const jobs = dues.data.items.flatMap((i) => i.jobs)
  if (jobs.length === 0) return null
  return <DueJobsTable jobs={jobs} caption={`Pending payments for ${name}`} />
}
