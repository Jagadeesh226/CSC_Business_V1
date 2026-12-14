import { describe, expect, it } from 'vitest'
import { areaFor } from './nav'

describe('areaFor', () => {
  it('maps pages and their sub-pages to their area, and everything else to other', () => {
    expect(areaFor('/')).toBe('home')
    expect(areaFor('/customers/7')).toBe('customers')
    expect(areaFor('/jobs/new')).toBe('jobs')
    expect(areaFor('/services/3')).toBe('departments')
    expect(areaFor('/reminders')).toBe('vehicles')
    expect(areaFor('/receipts/2')).toBe('payments')
    expect(areaFor('/jobsx')).toBe('other')
    expect(areaFor('/users')).toBe('other')
  })
})
