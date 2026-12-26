import { describe, expect, it } from 'vitest'
import { BASE_MIN, finishedSizes, goesOnTop, isSetDown, nearestFree } from './figure'

describe('building a snowman', () => {
  it('always has the smaller ball on top', () => {
    for (const [lower, upper] of [
      [14, 27],
      [27, 14],
      [21, 21],
    ]) {
      const { base, head } = finishedSizes(lower, upper)
      expect(base).toBeGreaterThanOrEqual(BASE_MIN)
      expect(head).toBeLessThan(base * 0.8)
      expect(head).toBeGreaterThan(base * 0.6)
    }
  })

  it('tells a ball set down on the snow from one that is dropped', () => {
    const surface = 100
    expect(isSetDown(86, 14, surface)).toBe(true)
    expect(isSetDown(70, 14, surface)).toBe(true)
    expect(isSetDown(110, 14, surface)).toBe(true) // pressed into it
    expect(isSetDown(60, 14, surface)).toBe(false)
    expect(isSetDown(140, 14, surface)).toBe(false) // in front of the card
  })

  it('takes a ball let go above or against the lower one, not beside it or far above', () => {
    const lower = { x: 200, y: 100, r: 20 }
    expect(goesOnTop({ x: 205, y: 60, r: 15 }, lower)).toBe(true)
    expect(goesOnTop({ x: 200, y: 98, r: 15 }, lower)).toBe(true)
    expect(goesOnTop({ x: 260, y: 90, r: 15 }, lower)).toBe(false)
    expect(goesOnTop({ x: 200, y: -40, r: 15 }, lower)).toBe(false)
  })
})

describe('where a snowman may stand', () => {
  it('stays where it is when nothing is there', () => {
    expect(nearestFree(300, 0, 900, [[0, 200]])).toBe(300)
    expect(nearestFree(-50, 20, 900, [])).toBe(20)
  })

  it('steps to the nearer side of the words', () => {
    expect(nearestFree(250, 0, 900, [[100, 300]])).toBe(300)
    expect(nearestFree(120, 0, 900, [[100, 300]])).toBe(100)
    // The left side is off the card.
    expect(nearestFree(30, 20, 900, [[0, 300]])).toBe(300)
  })

  it('does not step from the words into Santa', () => {
    expect(nearestFree(290, 0, 900, [[100, 300], [280, 500]])).toBe(100)
    expect(nearestFree(290, 0, 900, [[0, 300], [280, 900]])).toBe(0)
    expect(nearestFree(290, 10, 890, [[0, 300], [280, 900]])).toBe(290)
  })
})
