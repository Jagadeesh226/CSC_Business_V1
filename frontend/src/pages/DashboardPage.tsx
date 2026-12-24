import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import { api } from '../lib/api'
import type { components } from '../api/schema'
import { statusLabel, todayInIndia } from '../lib/format'
import { Icon, type IconName } from '../components/Icon'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { WhatsAppLink } from '../components/WhatsAppLink'
import { StatusBadge } from '../components/StatusBadge'
import { ClickableRow } from '../components/ClickableRow'
import { jobStatusTone } from '../lib/statusTone'
import { useCountUp } from '../lib/countUp'
import { greetingFor, longDateInIndia } from '../lib/dayGreeting'
import { useMe } from '../auth/useAuth'
import { TableWrap } from '../components/TableWrap'
import { LeaderboardCard, MyTargetCard } from '../components/HomePerformance'

type DashboardData = components['schemas']['DashboardSummary']

interface TileData {
  label: string
  value: number
  icon: IconName
  attention?: boolean
  /** Finished work is shown in green. */
  done?: boolean
  /** The list this number counts, using a filter that list already supports. */
  to?: string
  /** A colour by meaning (forest, slate, amber); otherwise forest. */
  tone?: string
  /** A short word with an arrow at the card's foot (Home's four big cards), e.g. "Filter →". */
  cue?: string
  /** Marks follow-ups, which are amber rather than terracotta when they need attention. */
  kind?: string
}

/**
 * One number with its label. The label is the link (its ::after covers the whole card or row),
 * and its name carries the number, so screen readers hear "Overdue: 2, needs attention".
 */
function Tile({ t }: { t: TileData }) {
  const { shown, counting } = useCountUp(t.value)
  const attention = t.attention && t.value > 0
  const tone = attention ? 'attention' : t.done ? 'green' : (t.tone ?? 'forest')
  return (
    <li className={attention ? 'tile tile-attention' : t.done ? 'tile tile-done' : 'tile tile-work'} data-tone={tone} data-kind={t.kind} data-zero={t.value === 0 || undefined}>
      <span className="label">
        <span className="dot" aria-hidden="true" />
        {t.to ? (
          <Link to={t.to} aria-label={`${t.label}: ${t.value}${attention ? ', needs attention' : ''}`}>
            {t.label}
          </Link>
        ) : (
          <span>{t.label}</span>
        )}
      </span>
      <span className="value" aria-hidden={counting || undefined}>
        {shown}
      </span>
      {counting && <span className="visually-hidden">{t.value}</span>}
      <span className="tile-icon" aria-hidden="true">
        <Icon name={t.icon} />
      </span>
      {t.cue && (
        <span className="tile-cue" aria-hidden="true">
          {t.cue}
          <Icon name="arrow-right" />
        </span>
      )}
      {attention && <span className="visually-hidden"> (needs attention)</span>}
    </li>
  )
}

function Tiles({ tiles, className, label }: { tiles: TileData[]; className: string; label?: string }) {
  return (
    <ul className={className} aria-label={label}>
      {tiles.map((t) => (
        <Tile key={t.label} t={t} />
      ))}
    </ul>
  )
}

/** "Good evening, Asha", today's date under it (both by the time in India) and three quick buttons. */
function Greeting() {
  const name = useMe().data?.name
  const now = new Date()
  return (
    <div className="home-hero">
      <h1 className="visually-hidden">Dashboard</h1>
      <div className="home-hero-text">
        <p className="greeting">{greetingFor(name, now)}</p>
        <p className="today">
          <time dateTime={todayInIndia(now)}>{longDateInIndia(now)}</time>
        </p>
      </div>
      <div className="home-quick">
        <Link className="btn" to="/customers?new=1">
          <Icon name="user-plus" />
          New customer
        </Link>
        <Link className="btn" to="/vehicles?view=expiries">
          <Icon name="calendar" />
          Renewals due
        </Link>
        <Link className="btn" to="/documents">
          <Icon name="documents" />
          Review documents
        </Link>
      </div>
    </div>
  )
}

export function DashboardPage() {
  const isEmployee = useMe().data?.role === 'employee'
  const dashboard = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api.get('/api/v1/dashboard'),
  })

  return (
    <div className="home">
      <Greeting />
      {isEmployee && <MyTargetCard />}

      <section aria-labelledby="jobs-heading">
        <h2 id="jobs-heading" className="visually-hidden">Jobs</h2>
        {dashboard.isPending && <Loading label="Loading jobs..." />}
        {dashboard.isError && <ErrorNotice error={dashboard.error} onRetry={() => void dashboard.refetch()} />}
        {dashboard.data && <JobCounts data={dashboard.data} />}
      </section>

      <div className="home-grid">
        <div className="home-main">
          {dashboard.data && <RecentJobs data={dashboard.data} />}
          <WorkToDo />
        </div>

        <div className="home-side">
          <LeaderboardCard />
          <BirthdaysCard />
          <QuickActions />
          {dashboard.data?.workload && <Workload workload={dashboard.data.workload} />}
        </div>
      </div>
    </div>
  )
}

/** Four big cards (pending, overdue, follow-ups, due today) and one thin line of today's numbers. */
function JobCounts({ data }: { data: DashboardData }) {
  const unassigned = data.unassigned_open_jobs
  return (
    <>
      <Tiles
        className="stat-cards"
        tiles={[
          { label: statusLabel('pending'), value: data.jobs.open.pending, icon: 'clock', to: '/jobs?status=pending', cue: 'Filter' },
          { label: 'Overdue', value: data.jobs.overdue, icon: 'alert', attention: true, to: '/jobs?due=overdue', cue: 'Clear' },
          { label: 'Follow-ups due', value: data.jobs.follow_ups_due, icon: 'phone-call', attention: true, to: '/jobs?follow_up_due=true', cue: 'Call', kind: 'follow-up' },
          { label: 'Due today', value: data.jobs.due_today, icon: 'calendar', to: '/jobs?due=today', cue: 'Today' },
        ]}
      />
      {/* Created today and the completed counts have no matching list filter, so they are not links. */}
      <Tiles
        className="today-strip"
        label="Today"
        tiles={[
          { label: 'Created today', value: data.jobs.created_today, icon: 'plus' },
          { label: 'Completed today', value: data.jobs.completed_today, icon: 'audit' },
          { label: 'Completed this month', value: data.jobs.completed_this_month, icon: 'audit', done: true },
          ...(unassigned != null ? [{ label: 'Unassigned open jobs', value: unassigned, icon: 'user-x' as const, to: '/jobs?unassigned=1' }] : []),
        ]}
      />
    </>
  )
}

/** Remembers the "Hide zeros" choice on Work to do (this browser only). */
const HIDE_ZEROS_KEY = 'csc-home-hide-zeros'
function readHideZeros(): boolean {
  try {
    return window.localStorage.getItem(HIDE_ZEROS_KEY) === '1'
  } catch {
    return false
  }
}

/** Work waiting for someone, as a list of rows with a count each. */
function WorkToDo() {
  const queue = useQuery({
    queryKey: ['work-queue'],
    queryFn: () => api.get('/api/v1/work-queue'),
  })
  const [hideZeros, setHideZeros] = useState(readHideZeros)
  const toggle = () => {
    const next = !hideZeros
    setHideZeros(next)
    try {
      window.localStorage.setItem(HIDE_ZEROS_KEY, next ? '1' : '0')
    } catch {
      // Storage blocked: the choice lasts until the page is closed.
    }
  }
  const q = queue.data
  const rows: TileData[] = q
    ? [
        { label: 'Documents to review', value: q.documents_to_review, icon: 'documents', to: '/documents' },
        { label: 'Reminders to send', value: q.reminders_to_send, icon: 'bell', to: '/reminders' },
        { label: 'Unread notifications', value: q.unread_notifications, icon: 'mail', to: '/notifications' },
        { label: 'Jobs missing documents', value: q.jobs_missing_documents, icon: 'file-alert', to: '/jobs?readiness=missing_documents' },
        { label: 'Jobs with all documents ready', value: q.jobs_ready_to_submit, icon: 'file-check', to: '/jobs?readiness=ready_to_submit' },
        { label: 'Jobs with balance due', value: q.jobs_with_balance_due, icon: 'rupee', to: '/jobs?payment=due' },
        // Readings to check open in the documents list (the Vehicle readings tab).
        { label: 'Vehicle readings to check', value: q.vehicle_readings_to_check, icon: 'gauge', to: '/documents?view=readings' },
        ...(q.unassigned_jobs != null ? [{ label: 'Unassigned jobs', value: q.unassigned_jobs, icon: 'user-x' as const, to: '/jobs?unassigned=1' }] : []),
        ...(q.jobs_overpaid != null ? [{ label: 'Overpaid jobs', value: q.jobs_overpaid, icon: 'receipts' as const, to: '/jobs?payment=overpaid' }] : []),
      ]
    : []
  const shown = hideZeros ? rows.filter((r) => r.value > 0) : rows
  return (
    <section className="card home-card" aria-labelledby="queue-heading">
      <div className="home-card-head">
        <h2 id="queue-heading">Work to do</h2>
        {q && (
          <button type="button" className="link-button" aria-pressed={hideZeros} onClick={toggle}>
            Hide zeros
          </button>
        )}
      </div>
      {queue.isPending && <Loading label="Loading work queue..." />}
      {queue.isError && <ErrorNotice error={queue.error} onRetry={() => void queue.refetch()} />}
      {q && shown.length === 0 && <p className="home-card-empty">Nothing waiting. All clear.</p>}
      {q && shown.length > 0 && <Tiles className="work-list" tiles={shown} />}
    </section>
  )
}

const RECENT_TABS = [
  ['all', 'All'],
  ['pending', 'Pending'],
  ['overdue', 'Overdue'],
  ['follow-ups', 'Follow-ups'],
] as const
type RecentTab = (typeof RECENT_TABS)[number][0]
const RECENT_LIMIT = 6

interface RecentRow {
  id: number
  job_number: string
  title: string
  customer_name: string
  status: string
}

/**
 * The latest jobs. All shows the dashboard's own newest jobs; Pending, Overdue and Follow-ups ask
 * the jobs list for its matching filter, so their totals are real. Every tab shows up to six rows.
 */
function RecentJobs({ data }: { data: DashboardData }) {
  const [tab, setTab] = useState<RecentTab>('all')
  const jobs = data.recent_jobs
  const remote = tab !== 'all'
  const filtered = useQuery({
    queryKey: ['jobs', 'home-recent', tab],
    queryFn: () =>
      api.get('/api/v1/jobs', {
        query:
          tab === 'overdue'
            ? { due: 'overdue', sort: 'urgency', page_size: RECENT_LIMIT }
            : tab === 'follow-ups'
              ? { follow_up_due: true, page_size: RECENT_LIMIT }
              : { status: 'pending', page_size: RECENT_LIMIT },
      }),
    enabled: remote,
  })
  let rows: RecentRow[] = []
  let total: number | null = null
  if (!remote) {
    rows = jobs.slice(0, RECENT_LIMIT)
  } else if (filtered.data) {
    rows = filtered.data.items.map((j) => ({ id: j.id, job_number: j.job_number, title: j.title, customer_name: j.customer.name, status: j.status }))
    total = filtered.data.total
  }
  const ready = !remote || filtered.data !== undefined
  const allLink = tab === 'overdue' ? '/jobs?due=overdue' : tab === 'follow-ups' ? '/jobs?follow_up_due=true' : tab === 'pending' ? '/jobs?status=pending' : '/jobs'
  const badge = (status: string) =>
    tab === 'overdue' ? (
      <StatusBadge tone="danger">Overdue</StatusBadge>
    ) : tab === 'follow-ups' ? (
      <StatusBadge tone="warning">Follow-up</StatusBadge>
    ) : (
      <StatusBadge tone={jobStatusTone(status)}>{statusLabel(status)}</StatusBadge>
    )
  return (
    <section className="card home-card home-card-flush" aria-labelledby="recent-heading">
      <div className="home-card-head">
        <h2 id="recent-heading">Recent jobs</h2>
        {jobs.length > 0 && (
          <div className="seg-tabs" role="group" aria-label="Show">
            {RECENT_TABS.map(([key, label]) => (
              <button key={key} type="button" className="seg-tab" aria-pressed={tab === key} onClick={() => setTab(key)}>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {jobs.length === 0 ? (
        <Empty>No jobs yet.</Empty>
      ) : remote && filtered.isPending ? (
        <Loading label="Loading jobs..." />
      ) : remote && filtered.isError ? (
        <ErrorNotice error={filtered.error} onRetry={() => void filtered.refetch()} />
      ) : rows.length === 0 ? (
        <p className="home-card-empty">None here.</p>
      ) : (
        <TableWrap>
          <table className="table-flush">
            <caption className="visually-hidden">Recent jobs</caption>
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Title</th>
                <th scope="col">Customer</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((j) => (
                <ClickableRow key={j.id} to={`/jobs/${j.id}`}>
                  <td>
                    <Link className="mono-link" to={`/jobs/${j.id}`}>
                      {j.job_number}
                    </Link>
                  </td>
                  <td>{j.title}</td>
                  <td className="muted">{j.customer_name}</td>
                  <td>{badge(j.status)}</td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <p className="card-foot">
        {/* All lists the newest jobs only, so it gives no total; the other tabs know theirs. Nothing while loading. */}
        <span>
          {ready &&
            (total === null
              ? `Showing ${rows.length} ${rows.length === 1 ? 'job' : 'jobs'}`
              : `Showing ${rows.length} of ${total} ${total === 1 ? 'job' : 'jobs'}`)}
          {ready && data.scope === 'mine' ? ' (your own jobs)' : ''}
        </span>
        <Link className="link-arrow" to={allLink}>
          View all jobs
          <Icon name="arrow-right" />
        </Link>
      </p>
    </section>
  )
}

function Workload({ workload }: { workload: NonNullable<DashboardData['workload']> }) {
  return (
    <section className="card home-card home-card-flush" aria-labelledby="workload-heading">
      <div className="home-card-head">
        <h2 id="workload-heading">Team workload</h2>
        <Link className="link-arrow" to="/employees">
          Employees
          <Icon name="arrow-right" />
        </Link>
      </div>
      {workload.length === 0 ? (
        <p className="home-card-empty">No staff to show.</p>
      ) : (
        <TableWrap layout="scroll">
          <table className="table-flush table-compact">
            <caption className="visually-hidden">Team workload</caption>
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col" className="num">
                  Today<span className="visually-hidden">: completed</span>
                </th>
                <th scope="col" className="num">Pending</th>
                <th scope="col" className="num">Overdue</th>
              </tr>
            </thead>
            <tbody>
              {workload.map((w) => (
                <tr key={w.user.id}>
                  <th scope="row">
                    <Link to={`/employees/${w.user.id}`}>{w.user.name}</Link>
                  </th>
                  <td className="num">{w.completed_today}</td>
                  <td className="num">{w.open_jobs}</td>
                  <td className={w.overdue > 0 ? 'num text-danger' : 'num'}>{w.overdue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  )
}

/**
 * Other everyday pages, one tap each. The buttons by the greeting already cover New customer,
 * renewals and documents, and New Job is the button in the top bar, so none of those repeat here.
 */
function QuickActions() {
  const isAdmin = useMe().data?.role === 'admin'
  const quick: { to: string; label: string; icon: IconName }[] = [
    { to: '/reminders', label: 'Reminders', icon: 'bell' },
    { to: '/receipts', label: 'Payments', icon: 'receipts' },
    { to: '/departments', label: 'Departments', icon: 'dashboard' },
    { to: '/reports', label: isAdmin ? 'Reports & Exports' : 'Exports', icon: 'download' },
  ]
  return (
    <section className="card home-card home-card-flush" aria-labelledby="quick-heading">
      <div className="home-card-head">
        <h2 id="quick-heading">Quick actions</h2>
      </div>
      <ul className="quick-list">
        {quick.map((q) => (
          <li key={q.to}>
            <Link className="quick-row" to={q.to}>
              <Icon name={q.icon} />
              <span>{q.label}</span>
              <span className="chev" aria-hidden="true">
                <Icon name="chevron-right" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Customers whose birthday is today, each with a WhatsApp greeting ready to send. */
function BirthdaysCard() {
  const birthdays = useQuery({
    queryKey: ['birthdays', todayInIndia()],
    queryFn: () => api.get('/api/v1/customers/birthdays'),
  })
  const { hash } = useLocation()
  const heading = useRef<HTMLHeadingElement>(null)
  const ready = birthdays.data !== undefined
  // A birthdays notification links here (/#birthdays).
  useEffect(() => {
    if (hash === '#birthdays' && ready) {
      heading.current?.scrollIntoView?.()
      heading.current?.focus()
    }
  }, [hash, ready])
  const items = birthdays.data?.items ?? []
  if (birthdays.data && items.length === 0) {
    return (
      <section id="birthdays" className="card home-card home-card-plain" aria-labelledby="birthdays-heading">
        <div className="home-card-head">
          <h2 id="birthdays-heading" ref={heading} tabIndex={-1}>
            Birthdays today
          </h2>
        </div>
        <p className="quiet-row">
          <Icon name="cake" />
          <span>No birthdays today.</span>
        </p>
      </section>
    )
  }
  return (
    <section id="birthdays" className="card home-card home-card-plain" aria-labelledby="birthdays-heading">
      <div className="home-card-head">
        <h2 id="birthdays-heading" ref={heading} tabIndex={-1}>
          Birthdays today
        </h2>
      </div>
      {birthdays.isPending && <Loading label="Loading birthdays..." />}
      {birthdays.isError && <ErrorNotice error={birthdays.error} onRetry={() => void birthdays.refetch()} />}
      {items.length > 0 && (
        <ul className="birthday-list">
          {items.map((b) => (
            <li key={b.id}>
              <span>
                <Link to={`/customers/${b.id}`}>
                  <strong>{b.name}</strong>
                </Link>{' '}
                turns {b.age} today
                <br />
                <span className="hint">{b.phone ?? 'No mobile number'}</span>
              </span>
              <WhatsAppLink
                link={b.whatsapp_url}
                subject={b.name}
                text="Send wishes on WhatsApp"
                className="btn btn-whatsapp"
                noLinkText="No WhatsApp: no valid Indian mobile number."
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
