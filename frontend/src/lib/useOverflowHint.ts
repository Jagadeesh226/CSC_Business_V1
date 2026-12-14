import { useEffect, useState } from 'react'

export interface OverflowHint {
  /** There is more content off the left edge. */
  left: boolean
  /** There is more content off the right edge. */
  right: boolean
}

/** Which sides of a horizontally scrolling element hide content (pure, for tests). */
export function overflowSides(el: Pick<HTMLElement, 'scrollLeft' | 'scrollWidth' | 'clientWidth'>): OverflowHint {
  const max = el.scrollWidth - el.clientWidth
  // One pixel of slack: zoomed pages report fractional widths.
  return { left: el.scrollLeft > 1, right: max - el.scrollLeft > 1 }
}

/**
 * Tracks whether a scrolling element (a wide table, the tab row) has more to
 * see on either side, so a fade can hint that it scrolls. Pass the element
 * itself (kept in state through a callback ref), so the hint starts working
 * whenever the element appears.
 */
export function useOverflowHint(el: HTMLElement | null): OverflowHint {
  const [hint, setHint] = useState<OverflowHint>({ left: false, right: false })
  useEffect(() => {
    if (!el) return
    const update = () => {
      const next = overflowSides(el)
      setHint((prev) => (prev.left === next.left && prev.right === next.right ? prev : next))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    resize?.observe(el)
    if (el.firstElementChild) resize?.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      resize?.disconnect()
    }
  }, [el])
  return hint
}
