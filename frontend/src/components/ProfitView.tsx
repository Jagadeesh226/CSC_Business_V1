import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { formatDate } from '../lib/format'
import { monthName, namesText, rupees } from '../lib/performance'
import { periodText, type Period } from '../lib/period'
import { PROFIT_KEY, columnsOf, costWhen, money, staffCost, stepsOf, type Column } from '../lib/profit'
import type { CostInPeriod, CostRead, ProfitReport } from '../lib/types'
import { CostDialog } from './CostDialog'
import { Help } from './Help'
import { ProfitChart } from './ProfitChart'
import { ErrorNotice, Loading } from './Status'
import { TableWrap } from './TableWrap'

/** Admins: what is left of the money collected after department fees, salaries and other costs. */
export function ProfitView({ period, today }: { period: Period; today: string }) {
  const [editing, setEditing] = useState<CostRead | 'new' | null>(null)
  const [news, setNews] = useState('')
  const report = useQuery({
    queryKey: [...PROFIT_KEY, period],
    queryFn: () => api.get('/api/v1/reports/profit', { query: { date_from: period.from, date_to: period.to } }),
    placeholderData: keepPreviousData,
  })
  const r = report.data
  return (
    <>
      {news && (
        <div role="status" className="notice">
          {news}
        </div>
      )}
      {report.isPending && <Loading label="Working out the profit..." />}
      {report.isError && <ErrorNotice error={report.error} onRetry={() => void report.refetch()} />}
      {r && !report.isError && (
        <div className="profit-page" data-stale={report.isPlaceholderData || undefined}>
          <SalaryMissing missing={r.salary_missing} />
          <Statement r={r} />
          <div className="profit-parts">
            <OtherCosts costs={r.costs} onAdd={() => setEditing('new')} onEdit={setEditing} />
            <Salaries r={r} />
          </div>
          <EachDay r={r} />
        </div>
      )}
      {editing && (
        <CostDialog
          cost={editing === 'new' ? undefined : editing}
          today={today}
          onClose={() => setEditing(null)}
          onDone={(saved) => {
            setEditing(null)
            setNews(newsOf(saved, editing === 'new', period))
          }}
        />
      )}
    </>
  )
}

/** What happened, and where to find a cost that the period on the screen leaves out. */
function newsOf(saved: CostRead | null, added: boolean, period: Period): string {
  if (!saved) return 'Cost removed.'
  const done = added ? 'Cost added.' : 'Cost saved.'
  if (saved.date && (saved.date < period.from || saved.date > period.to)) return `${done} It counts on ${formatDate(saved.date)}.`
  return done
}

/** Without a salary the profit is too high: say whose, and in which month. */
function SalaryMissing({ missing }: { missing: ProfitReport['salary_missing'] }) {
  if (missing.length === 0) return null
  const month = missing[0].months[0]
  const people = missing.filter((m) => m.months.includes(month))
  return (
    <p className="notice notice-warning">
      No salary is set for {namesText(people.map((m) => m.user.name))} in {monthName(month)}, so the profit shown is too high.{' '}
      <Link to={`/employees?month=${month}`}>Set the salary</Link>
    </p>
  )
}

/** The sum, line by line, with the answer at the bottom as on a bill. */
function Statement({ r }: { r: ProfitReport }) {
  const steps = stepsOf(r)
  const low = Math.min(...steps.map((s) => s.from))
  const range = Math.max(...steps.map((s) => s.to)) - low
  return (
    <section className="card profit-statement" aria-labelledby="profit-heading">
      <div className="title-help">
        <h2 id="profit-heading">{periodText({ from: r.date_from, to: r.date_to })}</h2>
        <Help label="How the profit is worked out">
          <p>Collected is the money received from customers. It covers the department fee of a job first; the rest is yours.</p>
          <p>Salaries come off a little each day by themselves: the month&apos;s salary divided by the days of the month. Once you pay a month, what you paid counts, with the additional incentive and extra money.</p>
          <p>A monthly cost also comes off a little each day. Other costs come off on their date.</p>
        </Help>
      </div>
      {r.counted_to !== r.date_to && <p className="hint">{r.counted_to ? `Counted until today, ${formatDate(r.counted_to)}.` : 'These days are still to come.'}</p>}
      <dl className="profit-steps">
        {steps.map((s, i) => (
          <div key={s.label} data-kind={s.kind} data-answer={i === steps.length - 1 || undefined} data-loss={(s.kind === 'left' && s.amount < 0) || undefined}>
            <dt>{s.label}</dt>
            <dd>
              <span className="profit-bar" aria-hidden="true">
                {range > 0 && s.to > s.from && <span style={{ left: `${((s.from - low) / range) * 100}%`, width: `${((s.to - s.from) / range) * 100}%` }} />}
              </span>
              <span className="profit-amount">{s.kind === 'off' ? `${s.amount > 0 ? '−' : ''}${rupees(s.amount)}` : s.label === 'Loss' ? rupees(-s.amount) : money(s.amount)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function OtherCosts({ costs, onAdd, onEdit }: { costs: CostInPeriod[]; onAdd: () => void; onEdit: (c: CostRead) => void }) {
  return (
    <section className="card" aria-labelledby="costs-heading">
      <div className="part-head">
        <h2 id="costs-heading">Other costs</h2>
        <button type="button" className="btn btn-primary" onClick={onAdd}>
          Add cost
        </button>
      </div>
      {costs.length === 0 ? (
        <p className="hint">None in this period. Add electricity, internet, rent and so on.</p>
      ) : (
        <ul className="part-list">
          {costs.map(({ cost, amount }) => (
            <li key={cost.id}>
              <span>
                <strong>{cost.name}</strong>
                <span className="hint">{costWhen(cost, formatDate)}</span>
              </span>
              <span className="part-amount">{rupees(amount)}</span>
              <button type="button" className="btn btn-quiet" aria-label={`Edit ${cost.name}`} onClick={() => onEdit(cost)}>
                Edit
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Salaries({ r }: { r: ProfitReport }) {
  return (
    <section className="card" aria-labelledby="salaries-heading">
      <div className="part-head">
        <h2 id="salaries-heading">Salaries</h2>
        <Link to="/employees">Employees</Link>
      </div>
      {r.by_employee.length === 0 ? (
        <p className="hint">None in this period. Set each salary under Employees; it then comes off by itself every day.</p>
      ) : (
        <ul className="part-list">
          {r.by_employee.map((e) => (
            <li key={e.user.id}>
              <span>
                <strong>{e.user.name}</strong>
                <span className="hint">
                  {e.days} {e.days === 1 ? 'day' : 'days'}
                  {Number(e.incentives) > 0 && `, and ${rupees(e.incentives)} incentive and extra`}
                </span>
              </span>
              <span className="part-amount">{rupees(e.salary)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** The chart, and the same numbers as a table. Not for a single day: the sum above says it all. */
function EachDay({ r }: { r: ProfitReport }) {
  const { by, columns } = columnsOf(r.by_day)
  if (columns.length < 2 || columns.every((c) => Number(c.collected) === 0 && Number(c.profit) === 0)) return null
  return (
    <section className="card" aria-labelledby="each-heading">
      <h2 id="each-heading">Profit each {by}</h2>
      <ProfitChart key={columns[0].key + columns.length} columns={columns} by={by} />
      <details className="each-numbers">
        <summary>Show the numbers</summary>
        <NumbersTable columns={columns} by={by} />
      </details>
    </section>
  )
}

function NumbersTable({ columns, by }: { columns: Column[]; by: 'day' | 'month' }) {
  return (
    <TableWrap layout="scroll">
      <table>
        <caption className="visually-hidden">Profit each {by}</caption>
        <thead>
          <tr>
            <th scope="col">{by === 'day' ? 'Date' : 'Month'}</th>
            {['Collected', 'Department fees', 'Salaries', 'Other costs', 'Profit'].map((name) => (
              <th key={name} scope="col" className="num">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {columns.map((c) => (
            <tr key={c.key}>
              <td className="date">{by === 'day' ? formatDate(c.key) : c.label}</td>
              <td className="num">{rupees(c.collected)}</td>
              <td className="num">{rupees(c.department_fees)}</td>
              <td className="num">{rupees(staffCost(c))}</td>
              <td className="num">{rupees(c.other_costs)}</td>
              <td className="num" data-loss={Number(c.profit) < 0 || undefined}>
                {money(c.profit)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}
