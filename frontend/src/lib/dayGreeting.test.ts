import { describe, expect, it } from 'vitest'
import { dayGreeting, greetingFor, longDateInIndia } from './dayGreeting'

// Times are given in UTC; India is UTC+05:30.
const at = (utc: string) => new Date(utc)

describe('home greeting', () => {
  it('uses the time in India, not the computer clock', () => {
    expect(dayGreeting(at('2026-12-14T00:30:00Z'))).toBe('Good morning') // 06:00 IST
    expect(dayGreeting(at('2026-12-14T06:29:00Z'))).toBe('Good morning') // 11:59 IST
    expect(dayGreeting(at('2026-12-14T06:30:00Z'))).toBe('Good afternoon') // 12:00 IST
    expect(dayGreeting(at('2026-12-14T11:29:00Z'))).toBe('Good afternoon') // 16:59 IST
    expect(dayGreeting(at('2026-12-14T11:30:00Z'))).toBe('Good evening') // 17:00 IST
    expect(dayGreeting(at('2026-12-13T20:00:00Z'))).toBe('Good evening') // 01:30 IST
  })

  it('greets by first name, or without a name', () => {
    expect(greetingFor('Asha Admin', at('2026-12-14T03:00:00Z'))).toBe('Good morning, Asha')
    expect(greetingFor('', at('2026-12-14T03:00:00Z'))).toBe('Good morning')
  })

  it('writes the date in India, which can be a day ahead of UTC', () => {
    expect(longDateInIndia(at('2026-12-13T20:00:00Z'))).toBe('Monday, 14 December 2026')
  })
})
