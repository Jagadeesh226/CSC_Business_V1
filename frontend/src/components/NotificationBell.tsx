import { Link } from 'react-router-dom'
import { useUnreadCount } from '../lib/notifications'
import { Icon } from './Icon'

/** Header link to the notifications page, with the unread count in its name. */
export function NotificationBell() {
  const unread = useUnreadCount()
  const count = unread.data
  // The name starts with the visible text (WCAG 2.5.3).
  const name = count === undefined ? 'Alerts' : `Alerts, ${count} unread`
  return (
    <Link className="btn bell" to="/notifications" aria-label={name}>
      <span aria-hidden="true" className="with-icon">
        <Icon name="bell" />
        <span className="header-btn-text">Alerts</span>
        {count ? <span className="bell-count"> {count > 99 ? '99+' : count}</span> : null}
      </span>
    </Link>
  )
}
