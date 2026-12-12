import { describe, expect, it } from 'vitest'
import { ageOn, isRealDate } from './people'
import { whatsAppUrlFor } from './whatsapp'
import { greetingPreview, greetingProblem } from './greeting'

describe('ageOn', () => {
  it('counts whole years and the birthday itself', () => {
    expect(ageOn('1990-05-17', '2026-05-16')).toBe(35)
    expect(ageOn('1990-05-17', '2026-05-17')).toBe(36)
    // 29 February is counted on 28 February in years without one
    expect(ageOn('2000-02-29', '2026-02-27')).toBe(25)
    expect(ageOn('2000-02-29', '2026-02-28')).toBe(26)
    expect(ageOn('2000-02-29', '2028-02-28')).toBe(27)
    expect(ageOn('2000-02-29', '2028-02-29')).toBe(28)
  })
  it('is null for nothing, nonsense or a future date', () => {
    expect(ageOn(null, '2026-05-17')).toBeNull()
    expect(ageOn('1990-13-40', '2026-05-17')).toBeNull()
    expect(ageOn('2030-01-01', '2026-05-17')).toBeNull()
  })
  it('knows real calendar dates', () => {
    expect(isRealDate('2026-02-29')).toBe(false)
    expect(isRealDate('2024-02-29')).toBe(true)
  })
})

describe('whatsAppUrlFor', () => {
  it('builds a link for a valid Indian mobile in any common spelling', () => {
    for (const p of ['9876543210', '98765 43210', '+91 98765 43210', '919876543210', '09876543210']) {
      expect(whatsAppUrlFor(p)).toBe('https://wa.me/919876543210')
    }
  })
  it('gives nothing for a missing or invalid number', () => {
    for (const p of [null, undefined, '', '12345', '5876543210', '98765432100']) expect(whatsAppUrlFor(p)).toBeNull()
  })
})

describe('birthday greeting rules', () => {
  it('needs {name}, some text and at most 500 characters', () => {
    expect(greetingProblem('')).toBeTruthy()
    expect(greetingProblem('Hello')).toMatch(/\{name\}/)
    expect(greetingProblem('Hi {name}')).toBeNull()
    expect(greetingProblem(`{name}${'x'.repeat(494)}`)).toBeNull()
    expect(greetingProblem(`{name}${'x'.repeat(495)}`)).toMatch(/500/)
  })
  it('counts characters like the server (an emoji is one)', () => {
    expect(greetingProblem(`{name}${'\u{1F382}'.repeat(494)}`)).toBeNull()
    expect(greetingProblem(`{name}${'\u{1F382}'.repeat(495)}`)).toMatch(/500/)
  })
  it('puts the name in every place', () => {
    expect(greetingPreview('{name} and {name}', 'Asha')).toBe('Asha and Asha')
  })
})
