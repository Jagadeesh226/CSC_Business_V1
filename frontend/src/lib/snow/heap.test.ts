import { describe, expect, it } from 'vitest'
import { age, deposit, heightAt, makeHeap, resized, scoop, settle, thaw, type Heap } from './heap'

const area = (heap: Heap) => heap.h.reduce((a, b) => a + b, 0) * heap.step
const half = () => 0.5

describe('settled snow', () => {
  it('starts as a drift that tapers to nothing at both ends and never passes its limit', () => {
    const heap = makeHeap(400, 10, 20, 1, 4, half)
    expect(heap.h[0]).toBe(0)
    expect(heap.h[heap.h.length - 1]).toBe(0)
    expect(heightAt(heap, 200)).toBeGreaterThan(2)
    heap.h.forEach((h, i) => expect(h).toBeLessThanOrEqual(heap.max[i]))
  })

  it('adds a mound where a flake lands and hands back what does not fit', () => {
    const heap = makeHeap(400, 10, 0, 0)
    expect(deposit(heap, 200, 60)).toBeCloseTo(0, 1)
    expect(area(heap)).toBeCloseTo(60, 0)
    expect(heightAt(heap, 200)).toBeGreaterThan(heightAt(heap, 180))
    const left = deposit(heap, 200, 100_000)
    expect(left).toBeGreaterThan(90_000)
    heap.h.forEach((h, i) => expect(h).toBeLessThanOrEqual(heap.max[i]))
  })

  it('scoops snow away only near the pointer and says how much', () => {
    const heap = makeHeap(400, 10, 0, 1, 4, half)
    const before = area(heap)
    const far = heightAt(heap, 40)
    const got = scoop(heap, 200, 20)
    expect(got).toBeGreaterThan(0)
    expect(area(heap)).toBeCloseTo(before - got, 1)
    expect(heightAt(heap, 200)).toBeCloseTo(0)
    expect(heightAt(heap, 40)).toBe(far)
  })

  it('slides steep sides until they are gentle, without losing snow, and then rests', () => {
    const heap = makeHeap(200, 40, 0, 0)
    heap.h[25] = 40
    const before = area(heap)
    let rounds = 0
    while (settle(heap) && rounds < 5000) rounds++
    expect(rounds).toBeLessThan(5000)
    expect(area(heap)).toBeCloseTo(before, 0)
    for (let i = 1; i < heap.h.length; i++) expect(Math.abs(heap.h[i] - heap.h[i - 1])).toBeLessThan(2)
  })

  it('melts old snow, so a day of snowfall never levels it into a flat strip at its limit', () => {
    const max = 40
    const heap = makeHeap(1440, max, 0, 1, 4, half)
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const shape = () => {
      const mean = heap.h.reduce((a, b) => a + b, 0) / heap.h.length
      return { mean, spread: Math.sqrt(heap.h.reduce((a, b) => a + (b - mean) ** 2, 0) / heap.h.length), top: Math.max(...heap.h) }
    }
    // One hour, a flake every tenth of a second: a heavy snowfall.
    let early: number[] = []
    for (let tick = 0; tick < 36_000; tick++) {
      deposit(heap, random() * 1440, 36)
      if (tick % 3 === 0) {
        settle(heap)
        age(heap, 0.3, tick / 10)
      }
      if (tick === 6000) early = [...heap.h]
      if (tick > 3000 && tick % 3000 === 0) {
        const { mean, spread, top } = shape()
        expect(mean / max).toBeGreaterThan(0.4)
        expect(mean / max).toBeLessThan(0.8)
        expect(spread).toBeGreaterThan(2)
        expect(top).toBeLessThan(max)
      }
    }
    // The drifts have moved in the meantime.
    expect(Math.max(...heap.h.map((h, i) => Math.abs(h - early[i])))).toBeGreaterThan(4)
  })

  it('fills a swept patch in again', () => {
    const heap = makeHeap(400, 10, 0, 1, 4, half)
    scoop(heap, 200, 30)
    expect(heightAt(heap, 200)).toBeCloseTo(0)
    age(heap, 60, 0)
    expect(heightAt(heap, 200)).toBeGreaterThan(2)
  })

  it('thaws from all of it down to the least, slowly, and builds up faster, round after round', () => {
    const level = Array.from({ length: 160 }, (_, s) => thaw(s, 0, 0.2))
    expect(level[0]).toBe(1)
    expect(Math.min(...level)).toBeCloseTo(0.2, 1)
    expect(Math.max(...level)).toBe(1)
    expect(level.slice(0, 80).filter((l, i, all) => i > 0 && l < all[i - 1]).length).toBeGreaterThan(48)
    expect(level[90]).toBeCloseTo(level[10])
    // Another card is at another point of its round.
    expect(thaw(10, 0.4, 0.2)).toBeLessThan(thaw(10, 0, 0.2))
  })

  it('melts to what the thaw leaves', () => {
    const heap = makeHeap(400, 20, 0, 1, 4, half)
    const before = heightAt(heap, 200)
    age(heap, 200, 0, 0.3)
    expect(heightAt(heap, 200)).toBeCloseTo(before * 0.3, 1)
  })

  it('keeps the drift when its card is resized', () => {
    const heap = makeHeap(400, 10, 0, 0)
    deposit(heap, 200, 200)
    const wide = resized(heap, 800, 10, 0)
    expect(heightAt(wide, 400)).toBeCloseTo(heightAt(heap, 200), 1)
    expect(heightAt(wide, 40)).toBe(0)
  })

  it('has nothing outside its ends', () => {
    const heap = makeHeap(100, 10, 0, 1)
    expect(heightAt(heap, -20)).toBe(0)
    expect(heightAt(heap, 500)).toBe(0)
  })
})
