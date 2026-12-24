import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDate, formatTime, todayInIndia } from '../lib/format'
import { useUrlFilters } from '../lib/hooks'
import { jobsText, monthLabel, monthName, monthParam, rupees, targetsText, useEmployees } from '../lib/performance'
import type { BonusDue, EmployeesOverview, EmployeeStatus } from '../lib/types'
import { ClickableRow } from '../components/ClickableRow'
import { GiveBonusDialog } from '../components/GiveBonusDialog'
import { HowJobsCount } from '../components/HowJobsCount'
import { MonthSelect } from '../components/MonthSelect'
import { GoldStars, PlaceStar } from '../components/PlaceStar'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { StatusBadge } from '../components/StatusBadge'
import { TableWrap } from '../components/TableWrap'
import { Meter } from '../components/TargetMeter'
import { TargetsDialog } from '../components/TargetsDialog'

/** Admins: every employee's work today and in a month, the bonuses to give, and the targets. */
export function EmployeesPage() {
  const { params, update } = useUrlFilters()
  const today = todayInIndia()
  const month = monthParam(params.get('month'), today)
  const overview = useEmployees(month)
  const [editing, setEditing] = useState(false)
  const [giving, setGiving] = useState<BonusDue | null>(null)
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
          {o.bonuses_due.length > 0 && <BonusesDue due={o.bonuses_due} onGive={setGiving} />}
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
              <EmployeesTable o={o} />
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
      {giving && (
        <GiveBonusDialog
          employee={giving.user}
          month={giving.month}
          onClose={() => setGiving(null)}
          onGiven={(b) => {
            setGiving(null)
            setNews(`Bonus of ${rupees(b.amount)} saved for ${b.user.name}.`)
          }}
        />
      )}
    </div>
  )
}

const sum = (employees: EmployeeStatus[], of: (e: EmployeeStatus) => number) => employees.reduce((total, e) => total + of(e), 0)

/** Whoever reached the target of this or last month and has not got the bonus yet. */
function BonusesDue({ due, onGive }: { due: BonusDue[]; onGive: (b: BonusDue) => void }) {
  return (
    <section className="card bonuses-due" aria-labelledby="due-heading">
      <h2 id="due-heading">{due.length === 1 ? 'Bonus to give' : `${due.length} bonuses to give`}</h2>
      <ul>
        {due.map((b) => (
          <li key={`${b.user.id} ${b.month}`}>
            <span>
              <strong>{b.user.name}</strong> completed {jobsText(b.completed)} in {monthLabel(b.month)}
              {b.calculated_amount && `: ${rupees(b.calculated_amount)}`}
            </span>
            <button type="button" className="btn btn-primary" onClick={() => onGive(b)}>
              Give bonus<span className="visually-hidden"> to {b.user.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The most completed jobs first, like the leaderboard; without a place by name. */
const byPlace = (a: EmployeeStatus, b: EmployeeStatus) => (a.place ?? Infinity) - (b.place ?? Infinity) || a.user.name.localeCompare(b.user.name)

function EmployeesTable({ o }: { o: EmployeesOverview }) {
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
            <th scope="col">Bonus</th>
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
                <BonusCell e={e} running={running} />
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

function BonusCell({ e, running }: { e: EmployeeStatus; running: boolean }) {
  if (e.bonus.bonus) return <StatusBadge tone="success">{rupees(e.bonus.bonus.amount)} given</StatusBadge>
  if (e.bonus.status === 'due') return <StatusBadge tone="warning">To give</StatusBadge>
  return <span className="hint">{running ? `${e.bonus.jobs_to_go} jobs to go` : 'Not reached'}</span>
}
