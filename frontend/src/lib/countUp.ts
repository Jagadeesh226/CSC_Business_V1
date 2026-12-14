import { useEffect, useState } from 'react'

const DURATION_MS = 700

/** Animate only when the browser can tell us motion is welcome (never under "reduce motion"). */
export function motionAllowed(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function' || typeof window.requestAnimationFrame !== 'function') return false
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Counts up from 0 to `value` once, when the number first appears. Later
 * changes show at once. Returns the number to draw and whether it is still
 * counting (so the real value can be given to screen readers meanwhile).
 */
export function useCountUp(value: number): { shown: number; counting: boolean } {
  const [animate] = useState(motionAllowed)
  const [progress, setProgress] = useState(animate ? 0 : 1)
  useEffect(() => {
    if (!animate) return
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
