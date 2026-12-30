import { describe, expect, it } from 'vitest'
import { MOTTOS, MOTTO_LENGTH, mottoAt } from './motto'

describe('the motivational lines', () => {
  const lines = (n: number, day: string) => Array.from({ length: n }, (_, i) => mottoAt(i, day))

  it('are the owner’s 24, each written once, and none counts jobs', () => {
    expect(MOTTOS).toHaveLength(24)
    expect(new Set(MOTTOS).size).toBe(24)
    for (const line of MOTTOS) expect(line).not.toMatch(/\d|jobs|target/)
  })

  it('shows every line before one comes back', () => {
    expect(new Set(lines(MOTTOS.length, '2026-12-26')).size).toBe(MOTTOS.length)
    const seen = lines(60, '2026-12-26')
    expect(seen.every((l, i) => l !== seen[i + 1])).toBe(true)
  })

  it('keeps every line short enough for one line on a phone', () => {
    for (const line of MOTTOS) expect(line.length, line).toBeLessThanOrEqual(MOTTO_LENGTH)
  })

  it('begins each day with another line', () => {
    expect(mottoAt(0, '2026-12-27')).not.toBe(mottoAt(0, '2026-12-26'))
    expect(mottoAt(0, '2026-12-27')).toBe(mottoAt(1, '2026-12-26'))
  })
})
