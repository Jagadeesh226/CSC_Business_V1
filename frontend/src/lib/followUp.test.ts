import { describe, expect, it } from 'vitest'
import { defaultFollowUp, isFuture, istLocalToIso } from './followUp'

describe('follow-up times', () => {
  it('reads a picked time as India time, whatever the browser time zone is', () => {
    expect(istLocalToIso('2026-12-14T10:00')).toBe('2026-12-14T10:00:00+05:30')
    expect(new Date(istLocalToIso('2026-12-14T10:00')!).toISOString()).toBe('2026-12-14T04:30:00.000Z')
    expect(istLocalToIso('')).toBeNull()
    expect(istLocalToIso('garbage')).toBeNull()
  })

  it('knows whether a picked time is ahead', () => {
    const now = new Date('2026-12-14T04:30:00Z') // 10:00 in India
    expect(isFuture('2026-12-14T10:01', now)).toBe(true)
    expect(isFuture('2026-12-14T10:00', now)).toBe(false)
    expect(isFuture('2026-12-13T23:59', now)).toBe(false)
  })

  it('defaults to 10:00 on the due date when that is ahead', () => {
    const d = defaultFollowUp('2026-12-20', new Date('2026-12-14T04:30:00Z'))
    expect(d.at.toISOString()).toBe('2026-12-20T04:30:00.000Z')
    expect(d.text).toBe('10:00 on the due date, 20-12-2026')
  })

  it('defaults to 24 hours from now when the due date has passed or is missing', () => {
    const now = new Date('2026-12-14T04:30:00Z')
    for (const due of ['2026-12-14', '2026-12-01', null]) {
      const d = defaultFollowUp(due, now)
      expect(d.at.toISOString()).toBe('2026-12-15T04:30:00.000Z')
      expect(d.text).toBe('in 24 hours, 15-12-2026 10:00')
    }
  })
})
