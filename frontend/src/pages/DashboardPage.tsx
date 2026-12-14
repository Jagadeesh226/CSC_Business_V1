import { useEffect, useRef } from 'react'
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
  const tone = attention ? 'attention' : t.done ? 'green' : (TONES[t.icon] ?? 'blue')
  return (
    <li className={attention ? 'tile tile-attention' : t.done ? 'tile tile-done' : 'tile tile-work'} data-tone={tone}>
      <span className="value" aria-hidden={counting || undefined}>
        {shown}
      </span>
      {counting && <span className="visually-hidden">{t.value}</span>}
      <span className="tile-icon">
        <Icon name={t.icon} />
      </span>
      <span className="label">
        {t.to ? (
          <Link to={t.to} aria-label={`${t.label}: ${t.value}${attention ? ', needs attention' : ''}`}>
            {t.label}
          </Link>
        ) : (
          t.label
        )}
      </span>
      {attention && <span className="label"> (needs attention)</span>}
    </li>
  )
}

function Tiles({ tiles }: { tiles: TileData[] }) {
  return (
    <ul className="tiles">
      {tiles.map((t) => (
        <Tile key={t.label} t={t} />
      ))}
    </ul>
  )
}

/** "Good morning, Asha" and today's date, both by the time in India. */
function Greeting() {
  const name = useMe().data?.name
  const now = new Date()
  return (
    <div className="home-hero">
      <h1 className="home-title">Dashboard</h1>
      <p className="greeting">{greetingFor(name, now)}</p>
      <p className="today">
        <time dateTime={todayInIndia(now)}>{longDateInIndia(now)}</time>
      </p>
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
    <div>
      <Greeting />

      <BirthdaysCard />

      <section className="section" aria-labelledby="jobs-heading">
        <h2 id="jobs-heading">Jobs</h2>
        {dashboard.isPending && <Loading label="Loading jobs..." />}
        {dashboard.isError && <ErrorNotice error={dashboard.error} onRetry={() => void dashboard.refetch()} />}
        {dashboard.data && <JobsSection data={dashboard.data} />}
      </section>

      <section className="section" aria-labelledby="queue-heading">
        <h2 id="queue-heading">Work to do</h2>
        {queue.isPending && <Loading label="Loading work queue..." />}
        {queue.isError && <ErrorNotice error={queue.error} onRetry={() => void queue.refetch()} />}
        {queue.data && (
          <Tiles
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
    </div>
  )
}

function JobsSection({ data }: { data: DashboardData }) {
  const open = data.jobs.open
  return (
    <>
      <p className="hint">
        {data.scope === 'mine' ? 'Showing your own jobs.' : 'Showing all jobs.'} As of {formatDate(data.as_of)}.
      </p>
      <Tiles
        tiles={[
          // Created today and the completed counts have no matching list filter, so they are not links.
          { label: statusLabel('pending'), value: open.pending, icon: 'jobs', to: '/jobs?status=pending' },
          { label: 'Follow-ups due', value: data.jobs.follow_ups_due, icon: 'reminders', attention: true, to: '/jobs?follow_up_due=true' },
          { label: 'Due today', value: data.jobs.due_today, icon: 'reminders', to: '/jobs?due=today' },
          { label: 'Overdue', value: data.jobs.overdue, icon: 'reminders', attention: true, to: '/jobs?due=overdue' },
          { label: 'Created today', value: data.jobs.created_today, icon: 'plus' },
          { label: 'Completed today', value: data.jobs.completed_today, icon: 'audit', done: true },
          { label: 'Completed this month', value: data.jobs.completed_this_month, icon: 'audit', done: true },
          ...(data.unassigned_open_jobs != null
            ? [{ label: 'Unassigned open jobs', value: data.unassigned_open_jobs, icon: 'users' as const, attention: true, to: '/jobs?unassigned=1' }]
            : []),
        ]}
      />
      <h3>Recent jobs</h3>
      {data.recent_jobs.length === 0 ? (
        <Empty>No jobs yet.</Empty>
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
              {data.recent_jobs.map((j) => (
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

      {data.workload && (
        <>
          <h3>Team workload</h3>
          {data.workload.length === 0 ? (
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
                  {data.workload.map((w) => (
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
        </>
      )}
    </>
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
      <section id="birthdays" className="section" aria-labelledby="birthdays-heading">
        <h2 id="birthdays-heading" ref={heading} tabIndex={-1}>
          Birthdays today
        </h2>
        <p className="hint">No birthdays today.</p>
      </section>
    )
  }
  return (
    <section id="birthdays" className="card section" aria-labelledby="birthdays-heading">
      <h2 id="birthdays-heading" ref={heading} tabIndex={-1}>
        Birthdays today
      </h2>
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
