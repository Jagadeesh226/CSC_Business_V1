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
  /** Where this heap's drifts lie. */
  phase: [number, number, number]
}

/** Steepest slope snow keeps before it slides (height per pixel of width). */
const REPOSE = 0.34

/** Snow above its natural drift melts away with this time constant, in seconds. */
const MELT = 14
/** A bare patch gains at least this much height a second; a deep bank gains a share of its depth. */
const REGROW = 0.16
const REGROW_SHARE = 0.013

/** One round of melting down and being snowed on again, in seconds. */
const ROUND = 80
/** This share of a round it melts; the rest of it fresh snow gathers. */
const MELTING = 0.68

/**
 * How much of its snow a bank keeps at this moment: it melts from all of it down to `low`,
 * and falling snow builds it up again. `offset` (0 to 1) lets every card be at another point.
 */
export function thaw(clock: number, offset: number, low: number): number {
  const at = (((clock / ROUND + offset) % 1) + 1) % 1
  const k = at < MELTING ? at / MELTING : 1 - (at - MELTING) / (1 - MELTING)
  return 1 - (1 - low) * k * k * (3 - 2 * k)
}

/**
 * The natural height at x, as a share of the most a column can hold: three waves of
 * different lengths that wander slowly, so the drifts change shape over a few minutes.
 */
function natural(x: number, phase: Heap['phase'], clock: number): number {
  return 0.52 + 0.2 * Math.sin(x / 61 + phase[0] + clock * 0.011) + 0.12 * Math.sin(x / 23 + phase[1] - clock * 0.017) + 0.05 * Math.sin(x / 9 + phase[2])
}

export function makeHeap(width: number, max: number, taper: number, fill = 0, step = 4, random: () => number = Math.random): Heap {
  const n = Math.max(2, Math.ceil(width / step) + 1)
  const heap: Heap = { step, h: new Float32Array(n), max: new Float32Array(n), phase: [random() * 6.28, random() * 6.28, random() * 6.28] }
  for (let i = 0; i < n; i++) {
    const x = i * step
    const edge = taper > 0 ? Math.min(1, Math.min(x, (n - 1) * step - x) / taper) : 1
    heap.max[i] = max * Math.sqrt(Math.max(0, edge))
    heap.h[i] = heap.max[i] * fill * natural(x, heap.phase, 0)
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

/**
 * Lets time pass: snow above the natural drift melts and bare patches fill in. Without it
 * hours of snowfall would level every heap into a flat slab at its limit. `level` is what the
 * thaw leaves of the drift.
 */
export function age(heap: Heap, seconds: number, clock: number, level = 1) {
  const { h, max, step, phase } = heap
  const melt = 1 - Math.exp(-seconds / MELT)
  for (let i = 0; i < h.length; i++) {
    const rest = max[i] * natural(i * step, phase, clock) * level
    if (h[i] > rest) h[i] -= (h[i] - rest) * melt
    else h[i] = Math.min(rest, h[i] + Math.max(REGROW, max[i] * REGROW_SHARE) * seconds)
  }
}

/** The same drift stretched to a new width, when a card or the window is resized. */
export function resized(old: Heap, width: number, max: number, taper: number): Heap {
  const next = makeHeap(width, max, taper, 0, old.step)
  next.phase = old.phase
  const last = old.h.length - 1
  for (let i = 0; i < next.h.length; i++) {
    next.h[i] = Math.min(next.max[i], old.h[Math.round((i / (next.h.length - 1)) * last)])
  }
  return next
}
