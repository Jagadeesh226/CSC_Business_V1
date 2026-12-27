import { describe, expect, it } from 'vitest'
import { BOTTOM_TABS, NEW_JOB_ITEM, areaFor, currentTab } from './nav'

describe('areaFor', () => {
  it('maps pages and their sub-pages to their area, and everything else to other', () => {
    expect(areaFor('/')).toBe('home')
    expect(areaFor('/customers/7')).toBe('customers')
    expect(areaFor('/jobs/new')).toBe('jobs')
    expect(areaFor('/services/3')).toBe('departments')
    expect(areaFor('/reminders')).toBe('vehicles')
    expect(areaFor('/electricity-bills/4')).toBe('departments')
    expect(areaFor('/receipts/2')).toBe('payments')
    expect(areaFor('/jobsx')).toBe('other')
    expect(areaFor('/users')).toBe('other')
  })
})

describe('currentTab (bottom bar on phones)', () => {
  const items = [...BOTTOM_TABS, NEW_JOB_ITEM]
  it('marks the area of detail pages too, and New Job rather than Jobs on /jobs/new', () => {
    expect(currentTab(items, '/')?.label).toBe('Home')
    expect(currentTab(items, '/customers/12')?.label).toBe('Customers')
    expect(currentTab(items, '/jobs/5')?.label).toBe('Jobs')
    expect(currentTab(items, '/jobs/new')?.label).toBe('New Job')
    expect(currentTab(items, '/vehicles/3')?.label).toBe('Vehicles')
    expect(currentTab(items, '/reminders')).toBeUndefined()
    expect(currentTab(items, '/customersx')).toBeUndefined()
  })
})
