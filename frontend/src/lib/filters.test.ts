import { describe, expect, it } from 'vitest'
import { activeFilterCount } from './filters'

describe('activeFilterCount', () => {
  it('counts the listed filters that are set in the address, ignoring empty values and other keys', () => {
    const params = new URLSearchParams('status=pending&due=&payment=unpaid&page=3&sort=due')
    expect(activeFilterCount(params, ['status', 'due', 'payment', 'readiness'])).toBe(2)
    expect(activeFilterCount(new URLSearchParams(), ['status'])).toBe(0)
  })
})
