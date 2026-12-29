import { useEffect } from 'react'
import { matchPath, useLocation } from 'react-router-dom'
import { CENTRE_NAME } from '../config'
import { MORE_ITEMS, NEW_JOB_ITEM, PRIMARY_TABS, currentTab } from '../nav'

/** Pages that are not a menu item. */
const OTHERS: [string, string][] = [
  ['/login', 'Sign in'],
  ['/change-password', 'Change password'],
  ['/customers/:id', 'Customer'],
  ['/jobs/new', 'New job'],
  ['/jobs/:id', 'Job'],
  ['/documents/:id', 'Document'],
  ['/departments/:id/*', 'Department'],
  ['/vehicles/:id', 'Vehicle'],
  ['/receipts/:id', 'Receipt'],
  ['/services/:id', 'Service'],
  ['/employees/:id', 'Employee'],
  ['/leaderboard/me', 'My progress'],
  ['/electricity-bills', 'Electricity bills'],
  ['/electricity-bills/:id', 'Electricity bill'],
]

/**
 * The name of a page for its browser tab. Never a person's name or a vehicle: the browser
 * keeps these names in its history.
 */
export function pageTitle(pathname: string): string {
  const other = OTHERS.find(([path]) => matchPath(path, pathname))
  const name = other?.[1] ?? currentTab([NEW_JOB_ITEM, ...PRIMARY_TABS, ...MORE_ITEMS], pathname)?.label
  return name ? `${name} - ${CENTRE_NAME}` : CENTRE_NAME
}

export function PageTitle() {
  const { pathname } = useLocation()
  useEffect(() => {
    document.title = pageTitle(pathname)
  }, [pathname])
  return null
}
