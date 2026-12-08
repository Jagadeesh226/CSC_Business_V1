import type { IconName } from './components/Icon'

export interface NavItem {
  to: string
  label: string
  icon: IconName
  /** A different name for employees (the page is the same). */
  employeeLabel?: string
}

export interface NavGroup {
  heading: string
  adminOnly?: boolean
  items: NavItem[]
}

/** Shown as a filled button above the groups. */
export const NEW_JOB_ITEM: NavItem = { to: '/jobs/new', label: 'New Job', icon: 'plus' }

export const NAV_GROUPS: NavGroup[] = [
  {
    heading: 'Work',
    items: [
      { to: '/', label: 'Dashboard', icon: 'dashboard' },
      { to: '/jobs', label: 'Jobs', icon: 'jobs' },
      { to: '/documents', label: 'Documents to review', icon: 'documents' },
    ],
  },
  {
    heading: 'Records',
    items: [
      { to: '/customers', label: 'Customers', icon: 'customers' },
      { to: '/vehicles', label: 'Vehicles & Expiries', icon: 'vehicle' },
      { to: '/reminders', label: 'Reminders', icon: 'reminders' },
      { to: '/notifications', label: 'Notifications', icon: 'bell' },
    ],
  },
  {
    heading: 'Money',
    items: [
      { to: '/receipts', label: 'Receipts', icon: 'receipts' },
      { to: '/reports', label: 'Reports & Exports', employeeLabel: 'Exports', icon: 'reports' },
    ],
  },
  {
    heading: 'Admin',
    adminOnly: true,
    items: [
      { to: '/services', label: 'Service catalogue', icon: 'services' },
      { to: '/users', label: 'Users', icon: 'users' },
      { to: '/audit-log', label: 'Audit log', icon: 'audit' },
      { to: '/background', label: 'Background work', icon: 'background' },
    ],
  },
]
