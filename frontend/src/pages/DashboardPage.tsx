import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import { api } from '../lib/api'
import type { components } from '../api/schema'
import { formatDate, formatDateTime, statusLabel, todayInIndia } from '../lib/format'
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
  /** A colour by meaning (forest, slate, amber); otherwise picked by the icon. */
  tone?: string
  /** A one-word pill on the card (Home's four big cards). */
  pill?: string
  /** Marks follow-ups, which are amber rather than terracotta when they need attention. */
  kind?: string
}

/** A soft colour for each kind of tile, picked by its icon. */
const TONES: Partial<Record<IconName, string>> = {
  jobs: 'teal',
  reminders: 'indigo',
  documents: 'sky',
  bell: 'violet',
  receipts: 'green',
  vehicle: 'cyan',
  users: 'blue',
  plus: 'blue',
}

function Tile({ t }: { t: TileData }) {
  const { shown, counting } = useCountUp(t.value)
  const attention = t.attention && t.value > 0
  const tone = attention ? 'attention' : t.done ? 'green' : (t.tone ?? TONES[t.icon] ?? 'blue')
  return (
    <li className={attention ? 'tile tile-attention' : t.done ? 'tile tile-done' : 'tile tile-work'} data-tone={tone} data-kind={t.kind}>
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
      {t.pill && (
        <span className="tile-pill" aria-hidden="true">
          {t.pill}
        </span>
      )}
      {attention && <span className="visually-hidden"> (needs attention)</span>}
    </li>
  )
}

function Tiles({ tiles, className = 'tiles' }: { tiles: TileData[]; className?: string }) {
  return (
    <ul className={className}>
      {tiles.map((t) => (
        <Tile key={t.label} t={t} />
      ))}
    </ul>
  )
}

/** "Good morning, Asha", today's date (both by the time in India) and a few quick buttons. */
function Greeting() {
  const name = useMe().data?.name
  const now = new Date()
  return (
    <div className="home-hero">
      <h1 className="visually-hidden">Dashboard</h1>
      <div className="home-hero-text">
        <p className="greeting">{greetingFor(name, now)}</p>
        <p className="today">
          <Icon name="calendar" />
          <time dateTime={todayInIndia(now)}>{longDateInIndia(now)}</time>
        </p>
      </div>
      <div className="home-quick">
        <Link className="btn" to="/customers?new=1">
          <Icon name="user-plus" />
          New customer
        </Link>
        <Link className="btn" to="/vehicles?view=expiries">
          <Icon name="vehicle" />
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
  const dashboard = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api.get('/api/v1/dashboard'),
  })
  const queue = useQuery({
    queryKey: ['work-queue'],
    queryFn: () => api.get('/api/v1/work-queue'),
  })

  return (
    <div className="home">
      <Greeting />

      <section aria-labelledby="jobs-heading">
        <h2 id="jobs-heading" className="visually-hidden">Jobs</h2>
        {dashboard.isPending && <Loading label="Loading jobs..." />}
        {dashboard.isError && <ErrorNotice error={dashboard.error} onRetry={() => void dashboard.refetch()} />}
        {dashboard.data && <JobCounts data={dashboard.data} />}
      </section>

      <div className="home-grid">
        <div className="home-main">
          {dashboard.data && <RecentJobs data={dashboard.data} />}

          <section className="card home-card" aria-labelledby="queue-heading">
            <div className="home-card-head">
              <h2 id="queue-heading">Work to do</h2>
            </div>
            {queue.isPending && <Loading label="Loading work queue..." />}
            {queue.isError && <ErrorNotice error={queue.error} onRetry={() => void queue.refetch()} />}
            {queue.data && (
              <Tiles
                className="tiles tiles-small"
                tiles={[
                  { label: 'Documents to review', value: queue.data.documents_to_review, icon: 'documents', to: '/documents' },
                  { label: 'Reminders to send', value: queue.data.reminders_to_send, icon: 'reminders', to: '/reminders' },
                  { label: 'Unread notifications', value: queue.data.unread_notifications, icon: 'bell', to: '/notifications' },
                  { label: 'Jobs missing documents', value: queue.data.jobs_missing_documents, icon: 'jobs', to: '/jobs?readiness=missing_documents' },
                  { label: 'Jobs with all documents ready', value: queue.data.jobs_ready_to_submit, icon: 'jobs', to: '/jobs?readiness=ready_to_submit' },
                  { label: 'Jobs with balance due', value: queue.data.jobs_with_balance_due, icon: 'receipts', to: '/jobs?payment=due' },
                  // Readings to check open in the documents list (the Vehicle readings tab).
                  { label: 'Vehicle readings to check', value: queue.data.vehicle_readings_to_check, icon: 'vehicle', to: '/documents?view=readings' },
                  ...(queue.data.unassigned_jobs != null
                    ? [{ label: 'Unassigned jobs', value: queue.data.unassigned_jobs, icon: 'users' as const, to: '/jobs?unassigned=1' }]
                    : []),
                  ...(queue.data.jobs_overpaid != null
                    ? [{ label: 'Overpaid jobs', value: queue.data.jobs_overpaid, icon: 'receipts' as const, to: '/jobs?payment=overpaid' }]
                    : []),
                ]}
              />
            )}
          </section>

          {dashboard.data?.workload && <Workload workload={dashboard.data.workload} />}
        </div>

        <div className="home-side">
          <BirthdaysCard />
          <QuickActions />
        </div>
      </div>
    </div>
  )
}

/** Four big cards (pending, overdue, follow-ups, unassigned) and a thin strip of today's numbers. */
function JobCounts({ data }: { data: DashboardData }) {
  const open = data.jobs.open
  const unassigned = data.unassigned_open_jobs
  const dueToday: TileData = { label: 'Due today', value: data.jobs.due_today, icon: 'calendar', to: '/jobs?due=today', tone: 'forest', pill: 'Today' }
  return (
    <>
      <Tiles
        className="tiles tiles-hero"
        tiles={[
          { label: statusLabel('pending'), value: open.pending, icon: 'clock', to: '/jobs?status=pending', tone: 'forest', pill: 'Open' },
          { label: 'Overdue', value: data.jobs.overdue, icon: 'alert', attention: true, to: '/jobs?due=overdue', tone: 'forest', pill: data.jobs.overdue > 0 ? 'Urgent' : 'Clear' },
          { label: 'Follow-ups due', value: data.jobs.follow_ups_due, icon: 'phone-call', attention: true, to: '/jobs?follow_up_due=true', tone: 'amber', pill: 'Call', kind: 'follow-up' },
          unassigned != null
            ? { label: 'Unassigned open jobs', value: unassigned, icon: 'user-x', attention: true, to: '/jobs?unassigned=1', tone: 'slate', pill: 'Assign', kind: 'unassigned' }
            : dueToday,
        ]}
      />
      {/* Created today and the completed counts have no matching list filter, so they are not links. */}
      <Tiles
        className="today-strip"
        tiles={[
          ...(unassigned != null ? [{ ...dueToday, pill: undefined }] : []),
          { label: 'Created today', value: data.jobs.created_today, icon: 'plus' },
          { label: 'Completed today', value: data.jobs.completed_today, icon: 'audit', done: true },
          { label: 'Completed this month', value: data.jobs.completed_this_month, icon: 'audit', done: true },
        ]}
      />
    </>
  )
}

const FILTERS = [
  ['all', 'All'],
  ['pending', 'Pending'],
  ['completed', 'Completed'],
  ['cancelled', 'Cancelled'],
] as const

/** The latest jobs, with quick status filter pills. */
function RecentJobs({ data }: { data: DashboardData }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all')
  const jobs = data.recent_jobs
  const shown = filter === 'all' ? jobs : jobs.filter((j) => j.status === filter)
  return (
    <section className="card home-card" aria-labelledby="recent-heading">
      <div className="home-card-head">
        <h2 id="recent-heading">Recent jobs</h2>
        <Link className="link-arrow" to="/jobs">
          View all jobs
          <Icon name="arrow-right" />
        </Link>
      </div>
      {jobs.length > 0 && (
        <div className="pills" role="group" aria-label="Show">
          {FILTERS.map(([key, label]) => {
            const n = key === 'all' ? jobs.length : jobs.filter((j) => j.status === key).length
            return (
              <button key={key} type="button" className="pill" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {label}
                <span className="pill-count">{n}</span>
              </button>
            )
          })}
        </div>
      )}
      {jobs.length === 0 ? (
        <Empty>No jobs yet.</Empty>
      ) : shown.length === 0 ? (
        <Empty>None here.</Empty>
      ) : (
        <TableWrap>
          <table>
            <caption className="visually-hidden">Recent jobs</caption>
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Title</th>
                <th scope="col">Customer</th>
                <th scope="col">Status</th>
                <th scope="col">Last activity</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((j) => (
                <ClickableRow key={j.id} to={`/jobs/${j.id}`}>
                  <td>
                    <Link to={`/jobs/${j.id}`}>{j.job_number}</Link>
                  </td>
                  <td>{j.title}</td>
                  <td>{j.customer_name}</td>
                  <td>
                    <StatusBadge tone={jobStatusTone(j.status)}>{statusLabel(j.status)}</StatusBadge>
                  </td>
                  <td>{formatDateTime(j.last_activity_at)}</td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <p className="card-foot">
        {data.scope === 'mine' ? 'Showing your own jobs.' : 'Showing all jobs.'} As of {formatDate(data.as_of)}.
      </p>
    </section>
  )
}

function Workload({ workload }: { workload: NonNullable<DashboardData['workload']> }) {
  return (
    <section className="card home-card" aria-labelledby="workload-heading">
      <div className="home-card-head">
        <h2 id="workload-heading">Team workload</h2>
      </div>
      {workload.length === 0 ? (
        <Empty>No staff to show.</Empty>
      ) : (
        <TableWrap layout="scroll">
          <table>
            <caption className="visually-hidden">Team workload</caption>
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col" className="num">Open jobs</th>
                <th scope="col" className="num">Overdue</th>
                <th scope="col" className="num">Completed this month</th>
              </tr>
            </thead>
            <tbody>
              {workload.map((w) => (
                <tr key={w.user.id}>
                  <th scope="row">{w.user.name}</th>
                  <td className="num">{w.open_jobs}</td>
                  <td className="num">{w.overdue}</td>
                  <td className="num">{w.completed_this_month}</td>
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
    { to: '/reminders', label: 'Reminders', icon: 'reminders' },
    { to: '/receipts', label: 'Payments', icon: 'rupee' },
    { to: '/departments', label: 'Departments', icon: 'services' },
    { to: '/reports', label: isAdmin ? 'Reports & Exports' : 'Exports', icon: 'reports' },
  ]
  return (
    <section className="card home-card" aria-labelledby="quick-heading">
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
      <section id="birthdays" className="card home-card" aria-labelledby="birthdays-heading">
        <div className="home-card-head">
          <h2 id="birthdays-heading" ref={heading} tabIndex={-1}>
            Birthdays today
          </h2>
        </div>
        <p className="soft-row">
          <span className="soft-row-icon" aria-hidden="true">
            <Icon name="gift" />
          </span>
          <span className="hint">No birthdays today.</span>
        </p>
      </section>
    )
  }
  return (
    <section id="birthdays" className="card home-card" aria-labelledby="birthdays-heading">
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
