import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './Icon'

/** Space kept between the note and the window edge, in pixels. */
const EDGE = 16

/**
 * Longer help folded behind a small "?" button, so pages stay short to read.
 * The text stays in the page (screen readers and search find it); it opens on click.
 * Escape or a click elsewhere closes it, and focus goes back to the "?".
 * The note never leaves the screen: CSS opens it to the right and caps its width
 * at the window less 2rem (a sheet on phones); here it is nudged left if it would
 * still pass the right edge.
 */
export function Help({ label = 'More about this', children }: { label?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDetailsElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const summaryRef = useRef<HTMLElement>(null)

  const close = (refocus: boolean) => {
    setOpen(false)
    if (ref.current) ref.current.open = false
    if (refocus) summaryRef.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close(true)
      }
    }
    const onDown = (e: PointerEvent | MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('mousedown', onDown)
    }
  }, [open])

  // Keep the note inside the window (not needed for the phone sheet, which is fixed).
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!open || !body) return
    body.style.setProperty('--help-shift', '0px')
    if (getComputedStyle(body).position === 'fixed') return
    const rect = body.getBoundingClientRect()
    const over = rect.right - (document.documentElement.clientWidth - EDGE)
    if (over > 0) body.style.setProperty('--help-shift', `${-Math.min(over, Math.max(0, rect.left - EDGE))}px`)
  }, [open])

  return (
    <details className="help" ref={ref} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary title={label} ref={summaryRef}>
        <Icon name="help" />
        <span className="visually-hidden">{label}</span>
      </summary>
      <div className="help-body" ref={bodyRef} data-help-body="">
        {children}
      </div>
    </details>
  )
}
