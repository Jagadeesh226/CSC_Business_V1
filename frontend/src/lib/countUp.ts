import { useEffect, useState } from 'react'

const DURATION_MS = 700
/** When the first count-up of this browser session started (sessionStorage, so it is per tab session). */
export const COUNT_UP_KEY = 'csc-count-up-started'
/** Tiles that appear within this long after the first count-up started (a second list loading) still count up. */
const WINDOW_MS = 3000

function sessionStart(): number | null {
  try {
    const v = window.sessionStorage.getItem(COUNT_UP_KEY)
    return v === null ? null : Number(v)
  } catch {
    return null
  }
}

function markSessionStart(): void {
  try {
    if (window.sessionStorage.getItem(COUNT_UP_KEY) === null) window.sessionStorage.setItem(COUNT_UP_KEY, String(Date.now()))
  } catch {
    // Storage blocked: the count-up then simply runs each time Home is opened.
  }
}

/** Count up only on the first visit to Home in this browser session, not on every return to it. */
function firstTimeThisSession(): boolean {
  const started = sessionStart()
  return started === null || Date.now() - started < WINDOW_MS
}

/** Animate only when the browser can tell us motion is welcome (never under "reduce motion"). */
export function motionAllowed(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function' || typeof window.requestAnimationFrame !== 'function') return false
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Counts up from 0 to `value` when the number first appears, on the first
 * visit to Home in this browser session only. Later changes show at once. Returns the number to draw and whether it is still
 * counting (so the real value can be given to screen readers meanwhile).
 */
export function useCountUp(value: number): { shown: number; counting: boolean } {
  const [animate] = useState(() => motionAllowed() && firstTimeThisSession())
  const [progress, setProgress] = useState(animate ? 0 : 1)
  useEffect(() => {
    if (!animate) return
    markSessionStart()
    let frame = 0
    const start = performance.now()
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / DURATION_MS)
      setProgress(p)
      if (p < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [animate])
  if (progress >= 1) return { shown: value, counting: false }
  const eased = 1 - (1 - progress) ** 3
  return { shown: Math.round(value * eased), counting: true }
}
