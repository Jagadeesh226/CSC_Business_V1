import { describe, expect, it } from 'vitest'
import { daysIn, periodFrom, periodOf, periodProblems, periodText } from './period'

describe('the period of a report', () => {
  it('knows the usual periods, which end today', () => {
    expect(periodOf('today', '2026-12-28')).toEqual({ from: '2026-12-28', to: '2026-12-28' })
    // 28 December 2026 is a Monday, the 27th a Sunday.
    expect(periodOf('week', '2026-12-28')).toEqual({ from: '2026-12-28', to: '2026-12-28' })
    expect(periodOf('week', '2026-12-27')).toEqual({ from: '2026-12-21', to: '2026-12-27' })
    expect(periodOf('month', '2026-12-28')).toEqual({ from: '2026-12-01', to: '2026-12-28' })
    expect(periodOf('last_month', '2027-01-31')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(periodOf('last_month', '2028-03-31')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
  })

  it('reads the address, and falls back to this month when it is wrong', () => {
    const read = (query: string) => periodFrom(new URLSearchParams(query), '2026-12-28')
    const month = { key: 'month', period: { from: '2026-12-01', to: '2026-12-28' } }
    expect(read('')).toEqual(month)
    expect(read('period=today').key).toBe('today')
    expect(read('period=dates&from=2026-11-05&to=2026-12-01')).toEqual({ key: 'dates', period: { from: '2026-11-05', to: '2026-12-01' } })
    for (const wrong of ['period=ever', 'period=dates', 'period=dates&from=2026-12-05&to=2026-12-01', 'period=dates&from=2026-02-31&to=x']) expect(read(wrong)).toEqual(month)
  })

  it('allows 366 days and no more', () => {
    expect(daysIn({ from: '2025-01-01', to: '2026-01-01' })).toBe(366)
    expect(periodProblems({ from: '2025-01-01', to: '2026-01-01' })).toEqual({})
    expect(periodProblems({ from: '2025-01-01', to: '2026-01-02' }).to).toMatch(/at most 366 days/)
  })

  it('says it in words', () => {
    expect(periodText({ from: '2026-12-28', to: '2026-12-28' })).toBe('28 December 2026')
    expect(periodText({ from: '2026-12-01', to: '2026-12-28' })).toBe('1 to 28 December 2026')
    expect(periodText({ from: '2026-11-30', to: '2026-12-02' })).toBe('30 November to 2 December 2026')
    expect(periodText({ from: '2026-12-30', to: '2027-01-02' })).toBe('30 December 2026 to 2 January 2027')
  })
})
