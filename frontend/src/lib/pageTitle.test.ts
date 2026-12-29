import { expect, it } from 'vitest'
import { MORE_ITEMS, PRIMARY_TABS } from '../nav'
import { pageTitle } from './pageTitle'

it.each([
  ['/', 'Home'],
  ['/jobs', 'Jobs'],
  ['/jobs/new', 'New job'],
  ['/jobs/21', 'Job'],
  ['/customers/7', 'Customer'],
  ['/departments/4', 'Department'],
  ['/departments/4/services/9', 'Department'],
  ['/receipts', 'Payments'],
  ['/receipts/61', 'Receipt'],
  ['/electricity-bills/3', 'Electricity bill'],
  ['/leaderboard/me', 'My progress'],
  ['/login', 'Sign in'],
])('%s is called %s in its browser tab', (path, name) => {
  expect(pageTitle(path)).toBe(`${name} - CSC Business CRM`)
})

it('every menu page has its own name', () => {
  const names = [...PRIMARY_TABS, ...MORE_ITEMS].map((i) => pageTitle(i.to))
  expect(new Set(names).size).toBe(names.length)
  expect(pageTitle('/no-such-page')).toBe('CSC Business CRM')
})
