import type { IconName } from './components/Icon'

export interface NavItem {
  to: string
  label: string
  icon: IconName
  /** A different name for employees (the page is the same). */
  employeeLabel?: string
  /** Only admins see this item. */
  adminOnly?: boolean
}

/** Shown as a filled button at the end of the top bar. */
export const NEW_JOB_ITEM: NavItem = { to: '/jobs/new', label: 'New Job', icon: 'plus' }

/** The short row of tabs across the top. */
export const PRIMARY_TABS: NavItem[] = [
  { to: '/', label: 'Home', icon: 'dashboard' },
  { to: '/customers', label: 'Customers', icon: 'customers' },
  { to: '/jobs', label: 'Jobs', icon: 'jobs' },
  { to: '/documents', label: 'Documents', icon: 'documents' },
  { to: '/vehicles', label: 'Vehicles', icon: 'vehicle' },
  { to: '/receipts', label: 'Payments', icon: 'receipts' },
]

/**
 * Everything else lives under "More". A later phase adds "Departments" here
 * (for admins) once that page exists; keep it next to the other admin items.
 */
export const MORE_ITEMS: NavItem[] = [
  { to: '/reminders', label: 'Reminders', icon: 'reminders' },
  { to: '/notifications', label: 'Notifications', icon: 'bell' },
  { to: '/reports', label: 'Reports & Exports', employeeLabel: 'Exports', icon: 'reports' },
  { to: '/services', label: 'Service catalogue', icon: 'services', adminOnly: true },
  { to: '/users', label: 'Users', icon: 'users', adminOnly: true },
  { to: '/audit-log', label: 'Audit log', icon: 'audit', adminOnly: true },
  { to: '/background', label: 'Background work', icon: 'background', adminOnly: true },
  { to: '/settings', label: 'Settings', icon: 'background', adminOnly: true },
]
