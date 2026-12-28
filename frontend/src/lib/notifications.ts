import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import type { NotificationRead } from './types'

/** How often the header's unread count is refreshed (it is also refreshed when the window gets focus). */
export const UNREAD_POLL_MS = 60_000

/** The unread count for the header. Not refreshed while the tab is hidden. */
export function useUnreadCount() {
  const query = useQuery({
    queryKey: ['notifications', 'unread-count'],
    queryFn: () => api.get('/api/v1/notifications', { query: { unread: true, page_size: 1 } }),
    select: (d) => d.unread,
    refetchInterval: UNREAD_POLL_MS,
    refetchOnWindowFocus: true,
    staleTime: 0,
  })
  // Switching tabs is covered by the query library; switching windows is not.
  const { refetch } = query
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState !== 'hidden') void refetch()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refetch])
  return query
}

export type NotificationTarget =
  | { type: 'link'; to: string; label: string }

/**
 * Where a notification leads, from what its payload holds. Unknown kinds, and known kinds
 * whose payload lacks the id, have no target: their text is shown without a link.
 */
export function notificationTarget(n: NotificationRead): NotificationTarget | null {
  switch (n.kind) {
    case 'vehicle_expiry':
      return { type: 'link', to: '/reminders', label: 'Open reminders' }
    case 'follow_up_due':
      return n.job_id ? { type: 'link', to: `/jobs/${n.job_id}#update-heading`, label: 'Open job update' } : null
    case 'job_assigned':
      return n.job_id ? { type: 'link', to: `/jobs/${n.job_id}`, label: 'Open job' } : null
    case 'ocr_failed':
      return n.document_id ? { type: 'link', to: `/documents/${n.document_id}`, label: 'Open document' } : null
    case 'vehicle_reading_mismatch':
    case 'vehicle_reading_matched':
      return n.document_id ? { type: 'link', to: `/documents/${n.document_id}`, label: 'Open vehicle reading' } : null
    case 'electricity_bill_due':
      return n.electricity_bill_id ? { type: 'link', to: `/electricity-bills/${n.electricity_bill_id}`, label: 'Open the bill' } : null
    case 'birthdays':
      return { type: 'link', to: '/#birthdays', label: 'Open birthdays' }
    case 'target_reached':
      return { type: 'link', to: '/leaderboard/me', label: 'Open my jobs' }
    case 'bonus_given':
    case 'paid':
      return { type: 'link', to: '/leaderboard/me', label: 'Open my pay' }
    case 'bonus_due':
      return { type: 'link', to: '/employees', label: 'Open Employees' }
    case 'task_failed':
      return { type: 'link', to: '/background', label: 'Open background work' }
    case 'export_ready':
    case 'export_failed':
      return n.report_export_id ? { type: 'link', to: '/reports?view=exports', label: 'Open exports' } : null
    default:
      return null
  }
}

/** "5 minutes ago", for a timestamp (the exact time is shown beside it). */
export function relativeTime(value: string, now: number = Date.now()): string {
  const then = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`)
  if (Number.isNaN(then)) return ''
  const seconds = Math.max(0, Math.round((now - then) / 1000))
  if (seconds < 60) return 'just now'
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'} ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return unit(minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return unit(hours, 'hour')
  return unit(Math.floor(hours / 24), 'day')
}
