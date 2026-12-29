import { Link } from 'react-router-dom'
import { formatDate, formatMoney, paymentStateLabel, statusLabel } from '../lib/format'
import { documentProgressText, isCancelled, owesMoneyBack } from '../lib/jobs'
import { jobStatusTone } from '../lib/statusTone'
import { ClickableRow } from './ClickableRow'
import { StatusBadge } from './StatusBadge'
import type { Job } from '../lib/types'
import { TableWrap } from './TableWrap'

export function JobsTable({ jobs, showCustomer = true }: { jobs: Job[]; showCustomer?: boolean }) {
  return (
    <TableWrap>
      <table>
        <caption className="visually-hidden">Jobs</caption>
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Title</th>
            {showCustomer && <th scope="col">Customer</th>}
            <th scope="col">Status</th>
            <th scope="col">Due</th>
            <th scope="col">Documents</th>
            <th scope="col">Payment</th>
            <th scope="col">Assigned to</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((j) => (
            <ClickableRow key={j.id} to={`/jobs/${j.id}`}>
              <td>
                <Link to={`/jobs/${j.id}`}>{j.job_number}</Link>
              </td>
              <td>{j.title}</td>
              {showCustomer && (
                <td>
                  <Link to={`/customers/${j.customer.id}`}>{j.customer.name}</Link>
                </td>
              )}
              <td>
                <StatusBadge tone={jobStatusTone(j.status)}>{statusLabel(j.status)}</StatusBadge>
                {j.follow_up_due && j.status === 'pending' && <span className="chip chip-amber"> Follow-up due</span>}
              </td>
              <td className="date">{formatDate(j.due_date)}</td>
              <td>{documentProgressText(j)}</td>
              <td>
                {owesMoneyBack(j) ? (
                  <strong>{formatMoney(j.payment_summary?.paid)} to give back</strong>
                ) : j.payment_summary && !isCancelled(j) ? (
                  <>
                    {paymentStateLabel(j.payment_summary.state)}
                    {j.payment_summary.state !== 'no_fees' && j.payment_summary.state !== 'paid' && (
                      <span className="hint"> (balance {formatMoney(j.payment_summary.balance)})</span>
                    )}
                  </>
                ) : (
                  '-'
                )}
              </td>
              <td>{j.assignees.length ? j.assignees.map((a) => a.name).join(', ') : 'Unassigned'}</td>
            </ClickableRow>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}
