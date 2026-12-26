import { describe, expect, it } from 'vitest'
import { referenceError } from './paymentReference'

describe('UPI transaction ID', () => {
  it.each(['12345678901', '1234567890123', '12345678901A', ''])('%j is refused, whatever the box let through', (v) => {
    expect(referenceError('upi', v)).toBe('A UPI transaction ID must be exactly 12 digits.')
  })
  it('12 digits are right', () => expect(referenceError('upi', '412345678901')).toBeUndefined())
})
