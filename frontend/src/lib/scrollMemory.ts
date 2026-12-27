import { useLayoutEffect, useRef } from 'react'
import { NavigationType, useLocation, useNavigationType } from 'react-router-dom'

/** How long to wait for a page to be long enough again (its lists may still be loading). */
const WAIT_MS = 1500
const box = () => document.scrollingElement ?? document.documentElement

/**
 * A new page opens at its top; going back returns to the place on the page the
 * person left. A person who scrolls meanwhile is left alone.
 */
export function useScrollMemory() {
  const { key, pathname, hash } = useLocation()
  const how = useNavigationType()
  const places = useRef(new Map<string, number>())
  const lastPath = useRef<string | null>(null)

  useLayoutEffect(() => {
    const from = lastPath.current
    lastPath.current = pathname
    if (from === null || from === pathname) return
    if (how !== NavigationType.Pop) {
      if (!hash) box().scrollTop = 0
      return
    }
    const want = places.current.get(key) ?? 0
    const until = performance.now() + WAIT_MS
    let frame = 0
    const stop = () => cancelAnimationFrame(frame)
    const settle = () => {
      const el = box()
      el.scrollTop = want
      if (Math.abs(el.scrollTop - want) > 2 && performance.now() < until) frame = requestAnimationFrame(settle)
    }
    settle()
    const byHand = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const
    byHand.forEach((e) => window.addEventListener(e, stop, { passive: true }))
    return () => {
      stop()
      byHand.forEach((e) => window.removeEventListener(e, stop))
    }
  }, [key, pathname, hash, how])

  // Swapped in the same step as the page itself, so a page's own shrinking is never noted as the last one's place.
  useLayoutEffect(() => {
    const map = places.current
    const note = () => map.set(key, box().scrollTop)
    window.addEventListener('scroll', note, { passive: true })
    return () => window.removeEventListener('scroll', note)
  }, [key])
}
