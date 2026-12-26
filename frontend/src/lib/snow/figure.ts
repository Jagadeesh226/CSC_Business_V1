/** The rules of building a snowman: sizes and places. Pure numbers, so they can be tested without a browser. */

/** A finished snowman's lower ball is at least this big, however little it was rolled. */
export const BASE_MIN = 21

/** The two balls of a finished snowman: the one on top is always the smaller one. */
export function finishedSizes(lower: number, upper: number): { base: number; head: number } {
  const base = Math.max(lower, BASE_MIN)
  return { base, head: Math.min(base * 0.78, Math.max(base * 0.66, upper)) }
}

/** The place nearest to x between two ends that lies in none of the taken stretches; x itself (kept inside) when all is taken. */
export function nearestFree(x: number, from: number, to: number, taken: [number, number][]): number {
  const at = Math.min(to, Math.max(from, x))
  const free = (p: number) => p >= from && p <= to && !taken.some(([a, b]) => p > a && p < b)
  // Only the ends of a taken stretch can be nearest, besides x itself.
  const options = [at, ...taken.flat()].filter(free)
  return options.reduce((best, p) => (Math.abs(p - at) < Math.abs(best - at) ? p : best), options[0] ?? at)
}

/** Whether a ball let go at a point is meant for the top of the ball that lies there. */
export function goesOnTop(ball: { x: number; y: number; r: number }, lower: { x: number; y: number; r: number }): boolean {
  return Math.abs(ball.x - lower.x) < lower.r + ball.r * 0.7 && ball.y < lower.y + lower.r * 0.5 && lower.y - ball.y < lower.r + ball.r + 40
}
