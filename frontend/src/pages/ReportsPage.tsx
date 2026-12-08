import { useEffect, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api } from '../lib/api'
import { formatDate, formatMoney, paymentMethodLabel, todayInIndia } from '../lib/format'
import { hasBalance } from '../lib/dues'
import { ExportsSection } from '../components/ExportsSection'
import { Field } from '../components/Field'
import { Empty, ErrorNotice, Loading } from '../components/Status'

const MAX_DAYS = 366
const EARLIEST = '2000-01-01'
const LATEST = '2099-12-31'
const DATE = /^\d{4}-\d{2}-\d{2}$/

const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000

function validateRange(from: string, to: string): { from?: string; to?: string } {
  const errors: { from?: string; to?: string } = {}
  if (!DATE.test(from)) errors.from = 'Choose the first day.'
  else if (from < EARLIEST || from > LATEST) errors.from = 'Use a date between 2000 and 2099.'
  if (!DATE.test(to)) errors.to = 'Choose the last day.'
  else if (to < EARLIEST || to > LATEST) errors.to = 'Use a date between 2000 and 2099.'
  if (!errors.from && !errors.to) {
    if (from > to) errors.to = 'The last day must be on or after the first day.'
    else if (dayNumber(to) - dayNumber(from) + 1 > MAX_DAYS) errors.to = `Choose a period of at most ${MAX_DAYS} days.`
  }
  return errors
}

export function ReportsPage() {
  const me = useMe()
  if (me.isPending) return <Loading />
  const isAdmin = me.data?.role === 'admin'
  return (
    <div>
      <div className="page-head">
        <h1>Reports &amp; Exports</h1>
      </div>
      {isAdmin ? (
        <CollectionsSection />
      ) : (
        <div className="notice">
          <p style={{ margin: 0 }}>Reports are for admins. Ask an admin if you need a report.</p>
        </div>
      )}
      <ExportsSection />
    </div>
  )
}

function CollectionsSection() {
  const [applied, setApplied] = useState<{ from: string; to: string } | null>(null)
  return (
    <>
      <CollectionsCard onApplied={setApplied} />
      {applied && <BillingCard from={applied.from} to={applied.to} />}
    </>
  )
}

function BillingCard({ from, to }: { from: string; to: string }) {
  const report = useQuery({
    queryKey: ['reports', 'billing', { from, to }],
    queryFn: () => api.get('/api/v1/reports/billing', { query: { date_from: from, date_to: to } }),
  })
  const r = report.data
  const showOverpaid = Boolean(r?.by_day.some((d) => hasBalance(d.overpaid)))
  return (
    <section className="section card" aria-labelledby="billing-heading">
      <h2 id="billing-heading">Billed vs received</h2>
      <p className="notes">Jobs created in the period, using the same dates as Collections above.</p>
      {report.isPending && <Loading label="Loading billed vs received..." />}
      {report.isError && <ErrorNotice error={report.error} onRetry={() => void report.refetch()} />}
      {r && (
        <div>
          <p>
            <strong>Period:</strong> {formatDate(r.date_from)} to {formatDate(r.date_to)}
          </p>
          <p className="billing-summary">
            Billed <strong>{formatMoney(r.billed)}</strong> · Received <strong>{formatMoney(r.received)}</strong> · Pending{' '}
            <strong>{formatMoney(r.pending)}</strong>
            {hasBalance(r.overpaid) && (
              <>
                {' '}
                · Overpaid <strong>{formatMoney(r.overpaid)}</strong>
              </>
            )}
          </p>
          <p>
            {r.job_count} {r.job_count === 1 ? 'job' : 'jobs'}, {r.jobs_with_balance} still with a balance.
          </p>
          {r.by_day.length === 0 ? (
            <Empty>No jobs were created in this period.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <caption className="visually-hidden">Billed vs received by day</caption>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col" className="num">
                      Jobs
                    </th>
                    <th scope="col" className="num">
                      Billed
                    </th>
                    <th scope="col" className="num">
                      Received
                    </th>
                    <th scope="col" className="num">
                      Pending
                    </th>
                    {showOverpaid && (
                      <th scope="col" className="num">
                        Overpaid
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {r.by_day.map((d) => (
                    <tr key={d.date}>
                      <td>{formatDate(d.date)}</td>
                      <td className="num">{d.job_count}</td>
                      <td className="num">{formatMoney(d.billed)}</td>
                      <td className="num">{formatMoney(d.received)}</td>
                      <td className="num">{formatMoney(d.pending)}</td>
                      {showOverpaid && <td className="num">{formatMoney(d.overpaid)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="notes">
            <small>{r.note}</small>
          </p>
        </div>
      )}
    </section>
  )
}

function CollectionsCard({ onApplied }: { onApplied: (p: { from: string; to: string }) => void }) {
  const [today] = useState(() => todayInIndia())
  const monthStart = `${today.slice(0, 8)}01`
  const [from, setFrom] = useState(monthStart)
  const [to, setTo] = useState(today)
  const [applied, setApplied] = useState({ from: monthStart, to: today })
  const [touched, setTouched] = useState(false)
  useEffect(() => onApplied(applied), [applied, onApplied])
  const errors = validateRange(from, to)
  const invalid = Boolean(errors.from || errors.to)

  const report = useQuery({
    queryKey: ['reports', 'collections', applied],
    queryFn: () => api.get('/api/v1/reports/collections', { query: { date_from: applied.from, date_to: applied.to } }),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!invalid) setApplied({ from, to })
  }

  const r = report.data
  return (
    <section className="section card" aria-labelledby="collections-heading">
      <h2 id="collections-heading">Collections</h2>
      <p className="notes">Money collected in the period (includes old dues paid).</p>
      <form onSubmit={submit} noValidate aria-label="Collections period" className="filters">
        <Field label="From" error={touched ? errors.from : undefined}>
          {(p) => <input {...p} type="date" min={EARLIEST} max={LATEST} value={from} onChange={(e) => setFrom(e.target.value)} />}
        </Field>
        <Field label="To" error={touched ? errors.to : undefined}>
          {(p) => <input {...p} type="date" min={EARLIEST} max={LATEST} value={to} onChange={(e) => setTo(e.target.value)} />}
        </Field>
        <div className="field">
          <button type="submit" className="btn btn-primary">
            Show collections
          </button>
        </div>
      </form>

      {report.isPending && <Loading label="Loading collections..." />}
      {report.isError && <ErrorNotice error={report.error} onRetry={() => void report.refetch()} />}
      {r && (
        <div>
          <p className="notes">{r.note}</p>
          <p>
            <strong>Period:</strong> {formatDate(r.date_from)} to {formatDate(r.date_to)}
          </p>
          <dl className="facts">
            <div>
              <dt>Payments received</dt>
              <dd>{r.count}</dd>
            </div>
            <div>
              <dt>Total collected</dt>
              <dd>{formatMoney(r.total)}</dd>
            </div>
            <div>
              <dt>Voided since (not in total)</dt>
              <dd>
                {r.voided.count} ({formatMoney(r.voided.total)})
              </dd>
            </div>
            <div>
              <dt>Voids made in this period</dt>
              <dd>
                {r.voids_in_period.count} ({formatMoney(r.voids_in_period.total)})
              </dd>
            </div>
          </dl>

          {r.count === 0 ? (
            <Empty>No payments were received in this period.</Empty>
          ) : (
            <div className="totals-grid">
              <div>
                <h3>By method</h3>
                <div className="table-wrap">
                  <table>
                    <caption className="visually-hidden">Collections by method</caption>
                    <thead>
                      <tr>
                        <th scope="col">Method</th>
                        <th scope="col" className="num">
                          Payments
                        </th>
                        <th scope="col" className="num">
                          Total
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.by_method.map((m) => (
                        <tr key={m.method}>
                          <td>{paymentMethodLabel(m.method)}</td>
                          <td className="num">{m.count}</td>
                          <td className="num">{formatMoney(m.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div>
                <h3>By person who received</h3>
                <div className="table-wrap">
                  <table>
                    <caption className="visually-hidden">Collections by receiver</caption>
                    <thead>
                      <tr>
                        <th scope="col">Received by</th>
                        <th scope="col" className="num">
                          Payments
                        </th>
                        <th scope="col" className="num">
                          Total
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.by_receiver.map((x, i) => (
                        <tr key={x.received_by?.id ?? `none-${i}`}>
                          <td>{x.received_by?.name ?? 'Unknown'}</td>
                          <td className="num">{x.count}</td>
                          <td className="num">{formatMoney(x.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {r.by_day.length > 0 && (
            <div>
              <h3>By day</h3>
              <div className="table-wrap">
                <table>
                  <caption className="visually-hidden">Collections by day</caption>
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col" className="num">
                        Payments
                      </th>
                      <th scope="col" className="num">
                        Total
                      </th>
                      <th scope="col">Methods</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.by_day.map((d) => (
                      <tr key={d.date}>
                        <td>{formatDate(d.date)}</td>
                        <td className="num">{d.count}</td>
                        <td className="num">{formatMoney(d.total)}</td>
                        <td>{d.by_method.map((m) => `${paymentMethodLabel(m.method)} ${formatMoney(m.total)}`).join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
