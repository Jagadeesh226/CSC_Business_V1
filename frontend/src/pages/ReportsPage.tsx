import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api } from '../lib/api'
import { formatDate, formatMoney, paymentMethodLabel, todayInIndia } from '../lib/format'
import { hasBalance } from '../lib/dues'
import { useUrlFilters } from '../lib/hooks'
import { periodFrom, periodText, type Period, type PeriodKey } from '../lib/period'
import { ExportsSection } from '../components/ExportsSection'
import { Help } from '../components/Help'
import { PeriodPicker } from '../components/PeriodPicker'
import { ProfitView } from '../components/ProfitView'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { TableWrap } from '../components/TableWrap'
import { Tabs } from '../components/Tabs'

const VIEWS = [
  { key: 'profit', label: 'Profit' },
  { key: 'collections', label: 'Collections' },
  { key: 'exports', label: 'Exports' },
] as const

export function ReportsPage() {
  const me = useMe()
  if (me.isPending) return <Loading />
  if (me.data?.role === 'admin') return <AdminReports />
  return (
    <div>
      <div className="page-head">
        <h1>Exports</h1>
      </div>
      <ExportsSection />
    </div>
  )
}

/** Profit and Collections share the period, so going from one to the other keeps it. */
function AdminReports() {
  const { params, update } = useUrlFilters()
  const [today] = useState(() => todayInIndia())
  const view = VIEWS.find((v) => v.key === params.get('view'))?.key ?? 'profit'
  const { key, period } = periodFrom(params, today)
  const choose = (chosen: PeriodKey, dates?: Period) => update({ period: chosen === 'month' ? '' : chosen, from: dates?.from ?? '', to: dates?.to ?? '' })
  return (
    <div>
      <div className="page-head">
        <h1>Reports &amp; Exports</h1>
      </div>
      <Tabs label="Reports" active={view} onSelect={(v) => update({ view: v === 'profit' ? '' : v })} tabs={[...VIEWS]} />
      <div role="tabpanel" id={`panel-${view}`} aria-labelledby={`tab-${view}`} className="tabpanel">
        {view !== 'exports' && <PeriodPicker active={key} period={period} onChange={choose} />}
        {view === 'profit' && <ProfitView period={period} today={today} />}
        {view === 'collections' && (
          <>
            <CollectionsCard period={period} />
            <BillingCard period={period} />
          </>
        )}
        {view === 'exports' && <ExportsSection />}
      </div>
    </div>
  )
}

function CollectionsCard({ period }: { period: Period }) {
  const report = useQuery({
    queryKey: ['reports', 'collections', period],
    queryFn: () => api.get('/api/v1/reports/collections', { query: { date_from: period.from, date_to: period.to } }),
    placeholderData: keepPreviousData,
  })
  const r = report.data
  return (
    <section className="section card" aria-labelledby="collections-heading">
      <div className="title-help">
        <h2 id="collections-heading">Collections</h2>
        <Help label="About collections">
          <p>Money collected in the period (includes old dues paid).</p>
          {r && <p>{r.note}</p>}
        </Help>
      </div>
      {report.isPending && <Loading label="Loading collections..." />}
      {report.isError && <ErrorNotice error={report.error} onRetry={() => void report.refetch()} />}
      {r && (
        <div data-stale={report.isPlaceholderData || undefined}>
          <p className="collected">
            <strong>{formatMoney(r.total)}</strong> {periodText({ from: r.date_from, to: r.date_to })}
          </p>
          <dl className="facts">
            <div>
              <dt>Payments received</dt>
              <dd>{r.count}</dd>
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
                <TableWrap layout="scroll">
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
                </TableWrap>
              </div>
              <div>
                <h3>By person who received</h3>
                <TableWrap layout="scroll">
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
                </TableWrap>
              </div>
            </div>
          )}

          {r.by_day.length > 0 && (
            <div>
              <h3>By day</h3>
              <TableWrap layout="scroll">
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
                        <td className="date">{formatDate(d.date)}</td>
                        <td className="num">{d.count}</td>
                        <td className="num">{formatMoney(d.total)}</td>
                        <td>{d.by_method.map((m) => `${paymentMethodLabel(m.method)} ${formatMoney(m.total)}`).join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function BillingCard({ period: { from, to } }: { period: Period }) {
  const report = useQuery({
    queryKey: ['reports', 'billing', { from, to }],
    queryFn: () => api.get('/api/v1/reports/billing', { query: { date_from: from, date_to: to } }),
    placeholderData: keepPreviousData,
  })
  const r = report.data
  const showOverpaid = Boolean(r?.by_day.some((d) => hasBalance(d.overpaid)))
  return (
    <section className="section card" aria-labelledby="billing-heading">
      <div className="title-help">
        <h2 id="billing-heading">Billed vs received</h2>
        <Help label="About billed vs received">
          <p>Only jobs created in the period.</p>
          {r && <p>{r.note}</p>}
        </Help>
      </div>
      {report.isPending && <Loading label="Loading billed vs received..." />}
      {report.isError && <ErrorNotice error={report.error} onRetry={() => void report.refetch()} />}
      {r && (
        <div data-stale={report.isPlaceholderData || undefined}>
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
            <TableWrap layout="scroll">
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
                      <td className="date">{formatDate(d.date)}</td>
                      <td className="num">{d.job_count}</td>
                      <td className="num">{formatMoney(d.billed)}</td>
                      <td className="num">{formatMoney(d.received)}</td>
                      <td className="num">{formatMoney(d.pending)}</td>
                      {showOverpaid && <td className="num">{formatMoney(d.overpaid)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </div>
      )}
    </section>
  )
}
