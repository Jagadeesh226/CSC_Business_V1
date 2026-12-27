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
  { to: '/departments', label: 'Departments', icon: 'services' },
  { to: '/documents', label: 'Documents', icon: 'documents' },
  { to: '/vehicles', label: 'Vehicles', icon: 'vehicle' },
  { to: '/receipts', label: 'Payments', icon: 'receipts' },
  { to: '/leaderboard', label: 'Leaderboard', icon: 'trophy' },
  { to: '/employees', label: 'Employees', icon: 'user-check', adminOnly: true },
]

/**
 * Everything else lives under "More". Departments is a primary tab (for everyone).
 */
export const MORE_ITEMS: NavItem[] = [
  { to: '/reminders', label: 'Reminders', icon: 'reminders' },
  { to: '/electricity-bills', label: 'Electricity bills', icon: 'bolt' },
  { to: '/notifications', label: 'Notifications', icon: 'bell' },
  { to: '/reports', label: 'Reports & Exports', employeeLabel: 'Exports', icon: 'reports' },
  { to: '/services', label: 'Service catalogue', icon: 'services', adminOnly: true },
  { to: '/users', label: 'Users', icon: 'users', adminOnly: true },
  { to: '/audit-log', label: 'Audit log', icon: 'audit', adminOnly: true },
  { to: '/background', label: 'Background work', icon: 'background', adminOnly: true },
  { to: '/settings', label: 'Settings', icon: 'settings', adminOnly: true },
]

/** The items this person sees (the backend enforces it too). */
export const itemsFor = (items: NavItem[], isAdmin: boolean): NavItem[] => items.filter((i) => !i.adminOnly || isAdmin)

/** Phones: the bottom bar holds the most used areas; New Job sits in its middle. */
export const BOTTOM_TABS: NavItem[] = PRIMARY_TABS.filter((i) => ['/', '/customers', '/jobs', '/vehicles'].includes(i.to))

/** Phones: everything not in the bottom bar, shown in the More sheet (admin items for admins only). */
export function phoneMoreItems(isAdmin: boolean): NavItem[] {
  const bottom = new Set(BOTTOM_TABS.map((i) => i.to))
  return itemsFor([...PRIMARY_TABS.filter((i) => !bottom.has(i.to)), ...MORE_ITEMS], isAdmin)
}

/** True when the page at `pathname` is one of `items` (or below one of them). */
export function isWithin(items: NavItem[], pathname: string): boolean {
  return items.some((i) => (i.to === '/' ? pathname === '/' : pathname === i.to || pathname.startsWith(`${i.to}/`)))
}

/** The item for this page: the one whose address is the longest match (so /jobs/new is New Job, not Jobs). */
export function currentTab(items: NavItem[], pathname: string): NavItem | undefined {
  return items.filter((i) => isWithin([i], pathname)).sort((a, b) => b.to.length - a.to.length)[0]
}

/** The colour family of a part of the app: used on page headings and the active tab. */
export type Area = 'home' | 'customers' | 'jobs' | 'departments' | 'documents' | 'vehicles' | 'payments' | 'team' | 'other'

const AREA_PREFIXES: [string, Area][] = [
  ['/customers', 'customers'],
  ['/jobs', 'jobs'],
  ['/departments', 'departments'],
  ['/services', 'departments'],
  ['/electricity-bills', 'departments'],
  ['/documents', 'documents'],
  ['/vehicles', 'vehicles'],
  ['/reminders', 'vehicles'],
  ['/receipts', 'payments'],
  ['/leaderboard', 'team'],
  ['/employees', 'team'],
]

export function areaFor(pathname: string): Area {
  if (pathname === '/') return 'home'
  for (const [prefix, area] of AREA_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return area
  }
  return 'other'
}
