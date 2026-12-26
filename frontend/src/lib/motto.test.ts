import { describe, expect, it } from 'vitest'
import { MOTTOS, MOTTO_LENGTH, mottoAt, targetMotto, teamMotto } from './motto'

describe('the line about your own day', () => {
  it('tells an employee what is left of today’s target', () => {
    expect(targetMotto(17, 20)).toBe('3 more jobs and today’s target is done.')
    expect(targetMotto(19, 20)).toBe('One more job and today’s target is done.')
    expect(targetMotto(0, 20)).toBe('The first job of the day is waiting.')
    expect(targetMotto(20, 20)).toBe('Today’s target is done. Wonderful work.')
    expect(targetMotto(26, 20)).toBe('Today’s target is done. Wonderful work.')
  })

  it('tells an admin what the team finished, and nothing before the first job', () => {
    expect(teamMotto(0)).toBeNull()
    expect(teamMotto(1)).toBe('The team finished the first job today.')
    expect(teamMotto(14)).toBe('The team finished 14 jobs today.')
  })
})

describe('which line comes when', () => {
  const lines = (n: number, day: string, own: string | null) => Array.from({ length: n }, (_, i) => mottoAt(i, day, own))

  it('puts the own line second, and then every third time', () => {
    expect(lines(8, '2026-12-26', 'mine').flatMap((l, i) => (l === 'mine' ? [i] : []))).toEqual([1, 4, 7])
    expect(lines(8, '2026-12-26', null)).not.toContain('mine')
  })

  it('shows every general line before one comes back', () => {
    expect(new Set(lines(MOTTOS.length, '2026-12-26', null)).size).toBe(MOTTOS.length)
    expect(new Set(lines(MOTTOS.length * 3, '2026-12-26', 'mine')).size).toBe(MOTTOS.length + 1)
    for (const seen of [lines(30, '2026-12-26', null), lines(30, '2026-12-26', 'mine')]) expect(seen.every((l, i) => l !== seen[i + 1])).toBe(true)
  })

  it('keeps every line short enough for one line on a phone', () => {
    const own = [targetMotto(0, 500), targetMotto(1, 500), targetMotto(499, 500), targetMotto(500, 500), teamMotto(1), teamMotto(1250)]
    for (const line of [...MOTTOS, ...own]) expect((line ?? '').length, line ?? '').toBeLessThanOrEqual(MOTTO_LENGTH)
  })

  it('begins each day with another line', () => {
    expect(mottoAt(0, '2026-12-27', null)).not.toBe(mottoAt(0, '2026-12-26', null))
    expect(mottoAt(0, '2026-12-27', null)).toBe(mottoAt(1, '2026-12-26', null))
  })
})
