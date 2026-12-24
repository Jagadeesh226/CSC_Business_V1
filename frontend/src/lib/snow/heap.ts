/**
 * Settled snow along one edge: a row of column heights, in CSS pixels.
 * Pure numbers, no drawing, so it can be tested without a browser.
 */
export interface Heap {
  /** Width of one column. */
  step: number
  /** Snow height per column. */
  h: Float32Array
  /** The most snow each column can hold; it tapers to nothing at both ends. */
  max: Float32Array
}

/** Steepest slope snow keeps before it slides (height per pixel of width). */
const REPOSE = 0.34

export function makeHeap(width: number, max: number, taper: number, fill = 0, step = 4, random: () => number = Math.random): Heap {
  const n = Math.max(2, Math.ceil(width / step) + 1)
  const heap: Heap = { step, h: new Float32Array(n), max: new Float32Array(n) }
  // Three slow waves with random phases: drifts, not a ruler-straight slab.
  const phase = [random() * 6.28, random() * 6.28, random() * 6.28]
  for (let i = 0; i < n; i++) {
    const x = i * step
    const edge = taper > 0 ? Math.min(1, Math.min(x, (n - 1) * step - x) / taper) : 1
    heap.max[i] = max * Math.sqrt(Math.max(0, edge))
    const wave = 0.6 + 0.22 * Math.sin(x / 61 + phase[0]) + 0.13 * Math.sin(x / 23 + phase[1]) + 0.05 * Math.sin(x / 9 + phase[2])
    heap.h[i] = heap.max[i] * fill * wave
  }
  return heap
}

const column = (heap: Heap, x: number) => Math.round(x / heap.step)

export function heightAt(heap: Heap, x: number): number {
  const i = column(heap, x)
  return i < 0 || i >= heap.h.length ? 0 : heap.h[i]
}

/** Adds snow (an area in square pixels) as a small mound at x. Returns what did not fit. */
export function deposit(heap: Heap, x: number, area: number, spread = 13): number {
  const from = Math.max(0, column(heap, x - spread * 2))
  const to = Math.min(heap.h.length - 1, column(heap, x + spread * 2))
  let total = 0
  for (let i = from; i <= to; i++) total += Math.exp(-(((i * heap.step - x) / spread) ** 2))
  if (total === 0) return area
  let left = area
  for (let i = from; i <= to; i++) {
    const share = (area * Math.exp(-(((i * heap.step - x) / spread) ** 2))) / total
    const add = Math.min(share / heap.step, Math.max(0, heap.max[i] - heap.h[i]))
    heap.h[i] += add
    left -= add * heap.step
  }
  return Math.max(0, left)
}

/** Takes snow away within a radius of x, most in the middle. Returns the area removed. */
export function scoop(heap: Heap, x: number, radius: number, strength = 1): number {
  const from = Math.max(0, column(heap, x - radius))
  const to = Math.min(heap.h.length - 1, column(heap, x + radius))
  let removed = 0
  for (let i = from; i <= to; i++) {
    const d = Math.abs(i * heap.step - x) / radius
    if (d >= 1) continue
    const take = heap.h[i] * strength * (1 - d * d)
    heap.h[i] -= take
    removed += take * heap.step
  }
  return removed
}

/** Lets steep sides slide until they are gentle. Returns true while something still moved. */
export function settle(heap: Heap): boolean {
  const { h, max } = heap
  const limit = heap.step * REPOSE
  let moved = false
  for (let i = 0; i < h.length - 1; i++) {
    const diff = h[i] - h[i + 1]
    if (Math.abs(diff) <= limit) continue
    const down = diff > 0 ? i + 1 : i
    const up = diff > 0 ? i : i + 1
    const slide = Math.min((Math.abs(diff) - limit) * 0.3, max[down] - h[down])
    if (slide <= 0.01) continue
    h[up] -= slide
    h[down] += slide
    moved = true
  }
  return moved
}

/** The same drift stretched to a new width, when a card or the window is resized. */
export function resized(old: Heap, width: number, max: number, taper: number): Heap {
  const next = makeHeap(width, max, taper, 0, old.step)
  const last = old.h.length - 1
  for (let i = 0; i < next.h.length; i++) {
    next.h[i] = Math.min(next.max[i], old.h[Math.round((i / (next.h.length - 1)) * last)])
  }
  return next
}
