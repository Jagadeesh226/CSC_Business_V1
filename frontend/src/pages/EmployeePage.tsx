import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { ApiError, api } from '../lib/api'
import { formatDateTime, formatMoney, paymentStateLabel, todayInIndia } from '../lib/format'
import { useUrlFilters } from '../lib/hooks'
import { PERFORMANCE_KEY, dayLabel, jobsText, monthLabel, monthName, monthParam, ordinal, useEmployeeMonth, useRefresh } from '../lib/performance'
import type { EmployeePerformance } from '../lib/types'
import { BonusPanel } from '../components/BonusPanel'
import { ClickableRow } from '../components/ClickableRow'
import { DayChart } from '../components/DayChart'
import { HowJobsCount } from '../components/HowJobsCount'
import { MonthSelect } from '../components/MonthSelect'
import { Pagination } from '../components/Pagination'
import { PayHistory } from '../components/PayHistory'
import { PaySlip } from '../components/PaySlip'
import { GoldStars, PlaceStar } from '../components/PlaceStar'
import { ErrorNotice, Loading } from '../components/Status'
import { TableWrap } from '../components/TableWrap'
import { TargetProgress } from '../components/TargetMeter'

/** Admins: one employee's work. */
export function EmployeePage() {
  const { id } = useParams()
  const userId = Number(id)
  if (!Number.isInteger(userId) || userId <= 0) return <NotFound />
  return <Progress key={userId} userId={userId} isAdmin />
}

/** An employee's own page. Admins are not on the board, so they have none. */
export function MyProgressPage() {
  const me = useMe().data
  if (!me) return null
  if (me.role === 'admin') return <Navigate to="/leaderboard" replace />
  return <Progress userId={me.id} isAdmin={false} />
}

function NotFound() {
  return (
    <div>
      <h1>Employee not found</h1>
      <Link to="/employees">Back to employees</Link>
    </div>
  )
}

type Check = 'repeated' | 'no_fees'

/** Someone who asked their device for less motion. */
const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

function Progress({ userId, isAdmin }: { userId: number; isAdmin: boolean }) {
  const { params, update } = useUrlFilters()
  const today = todayInIndia()
  const month = monthParam(params.get('month'), today)
  const employee = useEmployeeMonth(userId, month)
  useRefresh(employee.refetch)
  const [news, setNews] = useState('')
  const list = useRef<HTMLHeadingElement>(null)
  // The pay form links to the jobs worth checking (#counted-heading).
  const { hash, key } = useLocation()
  const ready = employee.isSuccess && !employee.isPlaceholderData
  useEffect(() => {
    if (!ready || hash !== '#counted-heading') return
    list.current?.scrollIntoView?.()
    list.current?.focus()
  }, [ready, hash, key])

  if (employee.isError && employee.error instanceof ApiError && employee.error.status === 404) return <NotFound />
  const d = employee.data
  const shown = month ?? today.slice(0, 7)
  const day = params.get('day') ?? undefined
  const check = params.get('check')
  return (
    <div className="performance">
      <p>{isAdmin ? <Link to={month ? `/employees?month=${month}` : '/employees'}>All employees</Link> : <Link to="/leaderboard">Leaderboard</Link>}</p>
      <div className="page-head">
        <div className="title-help">
          <h1>{isAdmin ? (d?.user.name ?? 'Employee') : 'My jobs and pay'}</h1>
          <HowJobsCount />
        </div>
        <MonthSelect month={month} today={today} onChange={(m) => update({ month: m, day: '', check: '' })} />
      </div>
      {news && (
        <div role="status" className="notice">
          {news}
        </div>
      )}
      {employee.isPending && <Loading label="Loading the month..." />}
      {employee.isError && <ErrorNotice error={employee.error} onRetry={() => void employee.refetch()} />}
      {d && (
        <div data-stale={employee.isPlaceholderData || undefined}>
          {d.place !== null && (
            <p className="own-place">
              <PlaceStar place={d.place} />
              <span aria-hidden="true">
                {ordinal(d.place)} in {monthName(d.month)}
              </span>
              <GoldStars count={d.gold_stars} />
            </p>
          )}
          {d.pay && (
            <section className="card section pay-card" aria-labelledby="pay-heading">
              <h2 id="pay-heading">Pay for {monthLabel(d.month)}</h2>
              <PaySlip key={d.month} d={d} pay={d.pay} onNews={setNews} />
            </section>
          )}
          <section className="card my-target" aria-label={`Targets in ${monthLabel(d.month)}`}>
            {d.completed_today !== null && (
              <div>
                <h2>Today</h2>
                <TargetProgress done={d.completed_today} target={d.targets.daily_target} marks />
              </div>
            )}
            <div>
              <h2>{monthName(d.month)}</h2>
              <TargetProgress done={d.completed} target={d.targets.monthly_target} over={d.days_left === null}>
                {d.days_left !== null && <p className="target-note">{d.days_left === 1 ? 'Today is the last day.' : `${d.days_left} days left, today included.`}</p>}
              </TargetProgress>
            </div>
            {!isAdmin && <BonusPanel d={d} />}
          </section>
          {!isAdmin && <PayHistory title="My pay" pays={d.pays} />}
          <Facts d={d} />
          <section className="card section" aria-labelledby="days-heading">
            <h2 id="days-heading">Jobs each day</h2>
            <DayChart
              key={d.month}
              month={d.month}
              days={d.days}
              target={d.targets.daily_target}
              selected={day}
              onSelect={(chosen) => {
                update({ day: chosen ?? '' })
                if (chosen) list.current?.scrollIntoView?.({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' })
              }}
            />
          </section>
          <CountedJobs
            d={d}
            month={shown}
            isAdmin={isAdmin}
            day={day?.startsWith(d.month) ? day : undefined}
            check={isAdmin && (check === 'repeated' || check === 'no_fees') ? check : undefined}
            page={Math.max(1, Number(params.get('page')) || 1)}
            update={update}
            headingRef={list}
          />
          {isAdmin && <PayHistory title="Paid before" pays={d.pays.filter((p) => p.month !== d.month)} />}
        </div>
      )}
    </div>
  )
}

/** What is open now (only while the month is running), and what the month looks like. */
function Facts({ d }: { d: EmployeePerformance }) {
  const facts: [string, string | number][] = []
  if (d.days_left !== null) facts.push(['Pending', d.pending], ['Overdue', d.overdue], ['Follow-ups due', d.follow_ups_due])
  facts.push(['Days on target', `${d.target_days} of ${d.days_worked} worked`])
  if (d.open_again > 0) facts.push(['Opened again', `${jobsText(d.open_again)}, not counted`])
  if (d.admin) facts.push(['Money collected', formatMoney(d.admin.collected)])
  return (
    <dl className="facts">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const PAGE_SIZE = 20

/** The jobs behind the number. Admins can pick out those worth checking before they pay. */
function CountedJobs({
  d,
  month,
  isAdmin,
  day,
  check,
  page,
  update,
  headingRef,
}: {
  d: EmployeePerformance
  month: string
  isAdmin: boolean
  day: string | undefined
  check: Check | undefined
  page: number
  update: (changes: Record<string, string>) => void
  headingRef: React.Ref<HTMLHeadingElement>
}) {
  const query = { month, day, check, page, page_size: PAGE_SIZE }
  const jobs = useQuery({
    // The number above is part of the key: when it changes, the list is fetched again.
    queryKey: [...PERFORMANCE_KEY, 'employee', d.user.id, 'jobs', query, d.completed],
    queryFn: () => api.get('/api/v1/performance/employees/{user_id}/jobs', { params: { user_id: d.user.id }, query }),
    placeholderData: keepPreviousData,
  })
  const checks: [Check | undefined, string][] = d.admin
    ? [
        [undefined, 'All'],
        ['repeated', `Repeated (${d.admin.repeated_jobs})`],
        ['no_fees', `No fee (${d.admin.jobs_without_fees})`],
      ]
    : []
  const items = jobs.data?.items ?? []
  // Jobs that were handed to a colleague later still count, but only an admin may open them.
  const hidden = !isAdmin && !day && jobs.data && !jobs.isPlaceholderData ? d.completed - jobs.data.total : 0
  return (
    <section className="card home-card home-card-flush counted" aria-labelledby="counted-heading" data-stale={jobs.isPlaceholderData || undefined}>
      <div className="home-card-head">
        <h2 id="counted-heading" ref={headingRef} tabIndex={-1}>
          Completed jobs{day ? `, ${dayLabel(day)}` : ''}
        </h2>
        <div className="inline">
          {day && (
            <button type="button" className="link-button" onClick={() => update({ day: '' })}>
              Show the whole month
            </button>
          )}
          {checks.length > 0 && (
            <div className="seg-tabs" role="group" aria-label="Show">
              {checks.map(([key, label]) => (
                <button key={label} type="button" className="seg-tab" aria-pressed={check === key} onClick={() => update({ check: key ?? '' })}>
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {jobs.isPending && <Loading label="Loading jobs..." />}
      {jobs.isError && <ErrorNotice error={jobs.error} onRetry={() => void jobs.refetch()} />}
      {jobs.data && items.length === 0 && <p className="home-card-empty">{check ? 'None here.' : 'No completed jobs.'}</p>}
      {items.length > 0 && (
        <TableWrap>
          <table className="table-flush">
            <caption className="visually-hidden">Completed jobs</caption>
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Title</th>
                <th scope="col">Customer</th>
                <th scope="col">Finished</th>
                <th scope="col">Payment</th>
              </tr>
            </thead>
            <tbody>
              {items.map(({ job, counted_at, repeated }) => (
                <ClickableRow key={job.id} to={`/jobs/${job.id}`}>
                  <td>
                    <Link to={`/jobs/${job.id}`}>{job.job_number}</Link>
                  </td>
                  <td>
                    <span className="cell-line">
                      {job.title}
                      {job.vehicle && <span className="hint">{job.vehicle.registration_number}</span>}
                      {repeated && <span className="chip chip-amber">Repeated</span>}
                    </span>
                  </td>
                  <td>{job.customer.name}</td>
                  <td>{formatDateTime(counted_at)}</td>
                  <td>{job.payment_summary ? paymentStateLabel(job.payment_summary.state) : '-'}</td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {hidden > 0 && <p className="home-card-empty">{hidden === 1 ? 'One more job counts for you. It was' : `${hidden} more jobs count for you. They were`} handed to someone else later.</p>}
      {jobs.data && jobs.data.total_pages > 1 && (
        <Pagination page={jobs.data.page} totalPages={jobs.data.total_pages} total={jobs.data.total} onPage={(p) => update({ page: String(p) })} label="Completed job pages" />
      )}
    </section>
  )
}
