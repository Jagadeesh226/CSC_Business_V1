import { Link } from 'react-router-dom'
import { useUnreadCount } from '../lib/notifications'

/** Header link to the notifications page, with the unread count in its name. */
export function NotificationBell() {
  const unread = useUnreadCount()
  const count = unread.data
  const name = count === undefined ? 'Notifications' : `Notifications, ${count} unread`
  return (
    <Link className="btn bell" to="/notifications" aria-label={name}>
      <span aria-hidden="true">Alerts{count ? <span className="bell-count"> {count > 99 ? '99+' : count}</span> : null}</span>
    </Link>
  )
}
