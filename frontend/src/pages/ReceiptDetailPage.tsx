import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { formatDateTime, formatMoney, paymentMethodLabel } from '../lib/format'
import { ReceiptPrint } from '../components/ReceiptPrint'
import { ErrorNotice, Loading } from '../components/Status'

const FEE_TYPE_LABELS: Record<string, string> = {
  service: 'Service fee',
  third_party: 'Third-party fee',
  department: 'Department fee',
}

export function ReceiptDetailPage() {
  const { id } = useParams()
  const receiptId = Number(id)
  const valid = Number.isInteger(receiptId) && receiptId > 0
  const receipt = useQuery({
    queryKey: ['receipts', 'detail', receiptId],
    queryFn: () => api.get('/api/v1/receipts/{receipt_id}', { params: { receipt_id: receiptId } }),
    enabled: valid,
  })

  if (!valid || (receipt.isError && receipt.error instanceof ApiError && receipt.error.status === 404)) {
    return (
      <div>
        <h1>Receipt not found</h1>
        <p>This receipt does not exist, or you do not have access to its job.</p>
        <Link to="/receipts">Back to receipts</Link>
      </div>
    )
  }
  if (receipt.isPending) return <Loading label="Loading receipt..." />
  if (receipt.isError) return <ErrorNotice error={receipt.error} onRetry={() => void receipt.refetch()} />

  const r = receipt.data
  const s = r.snapshot
  const cancelled = r.status === 'cancelled'

  return (
    <div>
      <p>
        <Link to="/receipts">All receipts</Link>
      </p>
      <header className="job-head">
        <h1>Receipt {r.receipt_number}</h1>
        <p>
          {cancelled ? <span className="status-cancelled">CANCELLED</span> : <span className="status-text">Issued</span>}
        </p>
      </header>

      {cancelled && (
        <div role="alert" className="notice notice-error">
          <p style={{ margin: 0 }}>
            This receipt was cancelled on {formatDateTime(r.cancelled_at)} because its payment was voided. It is not
            valid as proof of payment. Reason: {r.cancel_reason ?? 'not recorded'}.
          </p>
        </div>
      )}

      <section className="section card" aria-labelledby="rc-details">
        <h2 id="rc-details">Details</h2>
        <dl className="facts">
          <div>
            <dt>Customer</dt>
            <dd>
              <Link to={`/customers/${r.customer_id}`}>{s.customer.name}</Link>
              {s.customer.phone && <span className="hint"> {s.customer.phone}</span>}
            </dd>
          </div>
          <div>
            <dt>Job</dt>
            <dd>
              <Link to={`/jobs/${r.job_id}`}>{s.job.job_number}</Link>: {s.job.title}
            </dd>
          </div>
          {s.job.service_name && (
            <div>
              <dt>Service</dt>
              <dd>{s.job.service_name}</dd>
            </div>
          )}
          <div>
            <dt>Issued</dt>
            <dd>{formatDateTime(r.issued_at)}</dd>
          </div>
          <div>
            <dt>Received by</dt>
            <dd>{s.received_by}</dd>
          </div>
          <div>
            <dt>Method</dt>
            <dd>{paymentMethodLabel(s.method)}</dd>
          </div>
          {s.reference_number && (
            <div>
              <dt>Reference</dt>
              <dd>{s.reference_number}</dd>
            </div>
          )}
          <div>
            <dt>Times printed</dt>
            <dd>{r.print_count}</dd>
          </div>
        </dl>
      </section>

      <section className="section card" aria-labelledby="rc-fees">
        <h2 id="rc-fees">Fees at the time</h2>
        {s.fees.length === 0 ? (
          <p className="hint">No fees were listed.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <caption className="visually-hidden">Fees on this receipt</caption>
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  <th scope="col">Description</th>
                  <th scope="col" className="num">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {s.fees.map((f, i) => (
                  <tr key={i}>
                    <td>{FEE_TYPE_LABELS[f.fee_type] ?? f.fee_type}</td>
                    <td>{f.description}</td>
                    <td className="num">{formatMoney(f.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={2}>
                    Fees total
                  </th>
                  <td className="num">
                    <strong>{formatMoney(s.fees_total)}</strong>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <dl className="facts">
          <div>
            <dt>Paid before</dt>
            <dd>{formatMoney(s.paid_before)}</dd>
          </div>
          <div>
            <dt>Amount received</dt>
            <dd>{formatMoney(s.amount)}</dd>
          </div>
          <div>
            <dt>Balance after</dt>
            <dd>{formatMoney(s.balance_after)}</dd>
          </div>
        </dl>
        <p>
          <strong>In words:</strong> {r.amount_in_words}
        </p>
      </section>

      <section className="section card" aria-labelledby="rc-print">
        <h2 id="rc-print">Print</h2>
        <ReceiptPrint receiptId={r.id} receiptNumber={r.receipt_number} printCount={r.print_count} />
      </section>
    </div>
  )
}
