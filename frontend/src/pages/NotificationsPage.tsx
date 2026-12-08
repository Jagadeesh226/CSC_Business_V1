import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatDateTime } from '../lib/format'
import { KEEP_INPUT } from '../lib/hooks'
import { notificationTarget, relativeTime } from '../lib/notifications'
import type { NotificationRead } from '../lib/types'
import { errorText } from '../lib/vehicles'
import { Pagination } from '../components/Pagination'
import { Empty, ErrorNotice, Loading } from '../components/Status'

export function NotificationsPage() {
  const [params, setParams] = useSearchParams()
  const filter = params.get('show') === 'all' ? 'all' : 'unread'
  const page = Math.max(1, Number(params.get('page')) || 1)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const noticeRef = useRef<HTMLDivElement>(null)

  const query = { page, page_size: 20, unread: filter === 'unread' }
  const list = useQuery({
    queryKey: ['notifications', 'list', query],
    queryFn: () => api.get('/api/v1/notifications', { query }),
    placeholderData: keepPreviousData,
  })

  // The button that was pressed is gone once the item is read: move focus to the confirmation.
  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  const refresh = () => void qc.invalidateQueries({ queryKey: ['notifications'] })
  const markOne = useMutation({
    mutationFn: (n: NotificationRead) => api.post('/api/v1/notifications/{notification_id}/read', { params: { notification_id: n.id } }),
    onSuccess: () => refresh(),
  })
  const markAll = useMutation({
    mutationFn: () => api.post('/api/v1/notifications/read-all'),
    onSuccess: (r) => {
      setProblem('')
      setNotice(r.marked === 0 ? 'Nothing was unread.' : `${r.marked} ${r.marked === 1 ? 'notification' : 'notifications'} marked as read.`)
      refresh()
    },
    onError: (e) => setProblem(errorText(e)),
  })

  const readOne = (n: NotificationRead) => {
    setProblem('')
    markOne.mutate(n, {
      onSuccess: () => setNotice(`"${n.title}" marked as read.`),
      onError: (e) => setProblem(errorText(e)),
    })
  }
  // Following a notification's link counts as reading it (the page may open before the answer arrives).
  const followed = (n: NotificationRead) => {
    if (!n.read_at) markOne.mutate(n)
  }
  const openLookup = async (n: NotificationRead, lookupId: number) => {
    setProblem('')
    try {
      const lookup = await api.get('/api/v1/vehicle-lookups/{lookup_id}', { params: { lookup_id: lookupId } })
      followed(n)
      navigate(`/vehicles/${lookup.vehicle_id}`)
    } catch (e) {
      setProblem(errorText(e))
    }
  }

  const setPage = (changes: Record<string, string>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(changes)) {
          if (v) next.set(k, v)
          else next.delete(k)
        }
        if (!('page' in changes)) next.delete('page')
        return next
      },
      { replace: true, state: KEEP_INPUT },
    )

  const items = list.data?.items ?? []
  const unread = list.data?.unread ?? 0
  return (
    <div>
      <div className="page-head">
        <h1>Notifications</h1>
        <button type="button" className="btn" disabled={markAll.isPending || unread === 0} onClick={() => markAll.mutate()}>
          {markAll.isPending ? 'Marking...' : 'Mark all as read'}
        </button>
      </div>
      <p className="hint">Notifications tell you what has happened in the system. Reminders are vehicle dates you need to chase with the customer.</p>
      <p className="hint">
        Notifications appear here only; nothing is sent by SMS or email. They are marked as read, never deleted.
      </p>
      <form className="filters card section" aria-label="Filter notifications" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <label htmlFor="notif-show">Show</label>
          <select id="notif-show" value={filter} onChange={(e) => setPage({ show: e.target.value === 'all' ? 'all' : '' })}>
            <option value="unread">Unread</option>
            <option value="all">All</option>
          </select>
        </div>
      </form>
      {notice && (
        <div ref={noticeRef} tabIndex={-1} role="status" className="notice">
          {notice}
        </div>
      )}
      {problem && (
        <div role="alert" className="notice notice-error">
          {problem}
        </div>
      )}
      {list.isPending && <Loading label="Loading notifications..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && items.length === 0 && <Empty>{filter === 'unread' ? 'You have no unread notifications.' : 'You have no notifications.'}</Empty>}
      {items.length > 0 && (
        <ul className="notification-list">
          {items.map((n) => {
            const target = notificationTarget(n)
            const unreadItem = !n.read_at
            return (
              <li key={n.id} data-unread={unreadItem}>
                <h2>
                  {n.title}
                  {unreadItem && <span className="hint"> (unread)</span>}
                  {n.occurrences > 1 && <span className="hint"> ({n.occurrences} times)</span>}
                </h2>
                <p style={{ margin: 0 }}>{n.body}</p>
                <p className="hint" style={{ margin: '4px 0' }}>
                  <time dateTime={n.created_at}>
                    {relativeTime(n.created_at)} ({formatDateTime(n.created_at)})
                  </time>
                </p>
                <div className="actions">
                  {target?.type === 'link' && (
                    <Link className="btn" to={target.to} onClick={() => followed(n)}>
                      {target.label}
                      <span className="visually-hidden">: {n.title}</span>
                    </Link>
                  )}
                  {target?.type === 'lookup' && (
                    <button type="button" className="btn" onClick={() => void openLookup(n, target.lookupId)}>
                      {target.label}
                      <span className="visually-hidden">: {n.title}</span>
                    </button>
                  )}
                  {unreadItem && (
                    <button type="button" className="btn" disabled={markOne.isPending} onClick={() => readOne(n)}>
                      Mark as read<span className="visually-hidden">: {n.title}</span>
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {list.data && (
        <Pagination page={list.data.page} totalPages={list.data.total_pages} total={list.data.total} onPage={(p) => setPage({ page: String(p) })} label="Notification pages" />
      )}
    </div>
  )
}
