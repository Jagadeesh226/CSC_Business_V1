import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDate, formatTime, todayInIndia } from '../lib/format'
import { useUrlFilters } from '../lib/hooks'
import { addAmounts, bonusMissing, jobsText, monthLabel, monthName, monthParam, namesText, rupees, targetsText, useEmployees } from '../lib/performance'
import type { EmployeesOverview, EmployeeStatus, PayDue } from '../lib/types'
import { ClickableRow } from '../components/ClickableRow'
import { HowJobsCount } from '../components/HowJobsCount'
import { MonthSelect } from '../components/MonthSelect'
import { PayDialog } from '../components/PaySlip'
import { GoldStars, PlaceStar } from '../components/PlaceStar'
import { SalaryDialog } from '../components/SalaryForm'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { StatusBadge } from '../components/StatusBadge'
import { TableWrap } from '../components/TableWrap'
import { Meter } from '../components/TargetMeter'
import { TargetsDialog } from '../components/TargetsDialog'

/** Admins: every employee's work today and in a month, what to pay them for it, and the targets. */
export function EmployeesPage() {
  const { params, update } = useUrlFilters()
  const today = todayInIndia()
  const month = monthParam(params.get('month'), today)
  const overview = useEmployees(month)
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState<{ what: 'pay' | 'salary'; e: EmployeeStatus } | null>(null)
  const [news, setNews] = useState('')
  const o = overview.data
  return (
    <div className="performance">
      <div className="page-head">
        <div className="title-help">
          <h1>Employees</h1>
          <HowJobsCount />
        </div>
        <div className="inline">
          <MonthSelect month={month} today={today} onChange={(m) => update({ month: m })} />
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Targets and bonus
          </button>
        </div>
      </div>
      {news && (
        <div role="status" className="notice">
          {news}
        </div>
      )}
      {overview.isPending && <Loading label="Loading employees..." />}
      {overview.isError && <ErrorNotice error={overview.error} onRetry={() => void overview.refetch()} />}
      {o && (
        <div data-stale={overview.isPlaceholderData || undefined}>
          <NotPaidYet due={o.pays_due.filter((d) => d.month !== o.month)} onShow={(m) => update({ month: m })} />
          {o.days_left !== null && o.targets.bonus_amount === null && (
            <p className="notice">
              No bonus amount is set yet, so employees see the target but not what it earns them.{' '}
              <button type="button" className="link-button" onClick={() => setEditing(true)}>
                Set the bonus
              </button>
            </p>
          )}
          {o.employees.length === 0 ? (
            <Empty>
              No employees yet. Add them under <Link to="/users">Users</Link>.
            </Empty>
          ) : (
            <>
              <p className="performance-line">
                {o.days_left !== null && <strong>{jobsText(sum(o.employees, (e) => e.completed_today ?? 0))} completed today, </strong>}
                <strong>
                  {jobsText(sum(o.employees, (e) => e.completed))} in {monthName(o.month)}.
                </strong>{' '}
                {targetsText(o.targets)}
              </p>
              <EmployeesTable o={o} onPay={(e) => setOpen({ what: 'pay', e })} onSalary={(e) => setOpen({ what: 'salary', e })} />
              <PayTotal o={o} />
            </>
          )}
        </div>
      )}
      {editing && (
        <TargetsDialog
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false)
            setNews('Targets and bonus saved.')
          }}
        />
      )}
      {o && open?.what === 'pay' && <PayDialog employee={open.e.user} month={o.month} onClose={() => setOpen(null)} onNews={setNews} />}
      {o && open?.what === 'salary' && (
        <SalaryDialog
          employee={open.e.user}
          month={o.month}
          salary={open.e.pay?.salary ?? null}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null)
            setNews(`Salary of ${open.e.user.name} saved.`)
          }}
        />
      )}
    </div>
  )
}

const sum = (employees: EmployeeStatus[], of: (e: EmployeeStatus) => number) => employees.reduce((total, e) => total + of(e), 0)

/** Months that are over and still have someone to pay: one line each. */
function NotPaidYet({ due, onShow }: { due: PayDue[]; onShow: (month: string) => void }) {
  const months = [...new Set(due.map((d) => d.month))]
  if (months.length === 0) return null
  return (
    <section className="card pays-due" aria-labelledby="due-heading">
      <h2 id="due-heading">Not paid yet</h2>
      <ul>
        {months.map((month) => {
          const people = due.filter((d) => d.month === month)
          return (
            <li key={month}>
              <span>
                <strong>{monthLabel(month)}</strong>: {namesText(people.map((d) => d.user.name))}
              </span>
              <button type="button" className="btn btn-primary" onClick={() => onShow(month)}>
                Pay {monthName(month)}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** What the whole month comes to, once salaries are entered. */
function PayTotal({ o }: { o: EmployeesOverview }) {
  const pays = o.employees.flatMap((e) => (e.pay ? [e.pay] : []))
  const paid = addAmounts(...pays.map((p) => p.paid?.total ?? '0'))
  const open = addAmounts(...pays.map((p) => (p.paid ? '0' : p.total)))
  if (Number(paid) + Number(open) === 0) return null
  return (
    <p className="performance-line pay-total">
      {monthName(o.month)}: <strong>{rupees(open)}</strong> to pay, <strong>{rupees(paid)}</strong> paid.
    </p>
  )
}

/** The most completed jobs first, like the leaderboard; without a place by name. */
const byPlace = (a: EmployeeStatus, b: EmployeeStatus) => (a.place ?? Infinity) - (b.place ?? Infinity) || a.user.name.localeCompare(b.user.name)

type OnEmployee = (e: EmployeeStatus) => void

function EmployeesTable({ o, onPay, onSalary }: { o: EmployeesOverview; onPay: OnEmployee; onSalary: OnEmployee }) {
  const running = o.days_left !== null
  const { daily_target, monthly_target } = o.targets
  const query = running ? '' : `?month=${o.month}`
  return (
    <TableWrap>
      <table className="employees-table">
        <caption className="visually-hidden">Employees in {monthLabel(o.month)}</caption>
        <thead>
          <tr>
            <th scope="col">Employee</th>
            {running && <th scope="col">Today</th>}
            <th scope="col">{monthName(o.month)}</th>
            {running && (
              <>
                <th scope="col">Pending</th>
                <th scope="col">Overdue</th>
                <th scope="col">Follow-ups due</th>
              </>
            )}
            <th scope="col">Last finished</th>
            <th scope="col">Salary</th>
            <th scope="col">Bonus</th>
            <th scope="col">To pay</th>
          </tr>
        </thead>
        <tbody>
          {[...o.employees].sort(byPlace).map((e) => (
            <ClickableRow key={e.user.id} to={`/employees/${e.user.id}${query}`}>
              <th scope="row">
                <span className="cell-line">
                  <PlaceStar place={e.place} />
                  <Link to={`/employees/${e.user.id}${query}`}>{e.user.name}</Link>
                  <GoldStars count={e.gold_stars} />
                  {!e.is_active && <span className="chip chip-quiet">Not active</span>}
                </span>
              </th>
              {running && (
                <td>
                  <Count done={e.completed_today ?? 0} target={daily_target} />
                </td>
              )}
              <td>
                <Count done={e.completed} target={monthly_target} />
              </td>
              {running && (
                <>
                  <td>{e.pending}</td>
                  <td className={e.overdue > 0 ? 'text-danger' : undefined}>{e.overdue}</td>
                  <td>{e.follow_ups_due}</td>
                </>
              )}
              <td>{lastFinished(e.last_finished_at, o.as_of)}</td>
              <td>
                <button type="button" className="link-button salary-button" onClick={() => onSalary(e)}>
                  {e.pay?.salary ? rupees(e.pay.salary) : 'Set salary'} <span className="visually-hidden">{e.pay?.salary ? `(change the salary of ${e.user.name})` : `of ${e.user.name}`}</span>
                </button>
              </td>
              <td>
                <BonusCell e={e} running={running} />
              </td>
              <td>
                <PayCell e={e} onPay={onPay} />
              </td>
            </ClickableRow>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}

/** "13 of 20" over a thin meter. */
function Count({ done, target }: { done: number; target: number }) {
  return (
    <span className="count">
      <span>
        <strong>{done}</strong> of {target}
      </span>
      <Meter done={done} target={target} />
    </span>
  )
}

/** The time for a job finished today, else the date. */
function lastFinished(at: string | null, today: string): string {
  if (!at) return '-'
  return todayInIndia(new Date(at)) === today ? formatTime(at) : formatDate(at)
}

/** What it is worth once it is reached; before that how far it is. */
function BonusCell({ e, running }: { e: EmployeeStatus; running: boolean }) {
  const paid = e.pay?.paid
  if (paid && Number(paid.bonus) > 0) return <>{rupees(paid.bonus)}</>
  if (e.bonus.status !== 'not_reached') return <strong className="text-success">{e.bonus.calculated_amount ? rupees(e.bonus.calculated_amount) : 'Reached'}</strong>
  return <span className="hint">{running ? `${jobsText(e.bonus.jobs_to_go)} to go` : 'Not reached'}</span>
}

function PayCell({ e, onPay }: { e: EmployeeStatus; onPay: OnEmployee }) {
  const { pay } = e
  if (!pay) return null
  if (pay.paid) {
    return (
      <span className="cell-line">
        <StatusBadge tone="success">Paid {rupees(pay.paid.total)}</StatusBadge>
        {bonusMissing(pay) && <StatusBadge tone="warning">Bonus missing</StatusBadge>}
      </span>
    )
  }
  return (
    <span className="pay-cell">
      {Number(pay.total) > 0 && <strong>{rupees(pay.total)}</strong>}
      <button type="button" className="btn btn-primary" onClick={() => onPay(e)}>
        Pay <span className="visually-hidden">{e.user.name}</span>
      </button>
    </span>
  )
}
