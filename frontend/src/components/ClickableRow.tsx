import type { MouseEvent, ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'

/** Things inside a row that handle their own clicks. */
const INTERACTIVE = 'a, button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="checkbox"], [role="menuitem"], [contenteditable], details, [tabindex]:not([tabindex="-1"])'

/**
 * A table row that opens `to` when clicked anywhere. The row must still hold a
 * real <Link> to the same place: that is what keyboard, screen-reader and
 * middle-click users use. Clicks on inner links, buttons and fields are left
 * alone, and so is a click that ends a text selection.
 */
export function ClickableRow({ to, children }: { to?: string; children: ReactNode }) {
  const navigate = useNavigate()
  const onClick = (e: MouseEvent<HTMLTableRowElement>) => {
    if (!to || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    // Clicks in a portal (dialog, popover) bubble here through the React tree: ignore them.
    const target = e.target
    if (!(target instanceof Element) || !e.currentTarget.contains(target)) return
    if (target.closest(INTERACTIVE)) return
    // The second click of a double-click is for selecting a word or number.
    if (e.detail > 1) return
    if (window.getSelection()?.toString()) return
    navigate(to)
  }
  return (
    <tr className={to ? 'row-link' : undefined} onClick={onClick}>
      {children}
    </tr>
  )
}
