import { describe, expect, it } from 'vitest'
import { countActive } from './filters'

describe('countActive', () => {
  it('counts the values that are in use, ignoring empty, missing and false ones', () => {
    expect(countActive(['pending', '', undefined, null, false, true, 7])).toBe(3)
    expect(countActive([])).toBe(0)
  })
})
