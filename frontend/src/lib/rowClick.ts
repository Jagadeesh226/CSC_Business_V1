import type { MouseEvent } from 'react'

/** Things inside a row that handle their own clicks. */
const INTERACTIVE = 'a, button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="checkbox"], [role="menuitem"], [contenteditable], details, [tabindex]:not([tabindex="-1"])'

/**
 * True when a click on a row (or list item) should open its record: a plain
 * left click, inside the element itself (not a portal), not on an inner link,
 * button or field, not the second click of a double-click, and not the end of
 * a text selection.
 */
export function isPlainRowClick(e: MouseEvent<HTMLElement>): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false
  // Clicks in a portal (dialog, popover) bubble here through the React tree: ignore them.
  const target = e.target
  if (!(target instanceof Element) || !e.currentTarget.contains(target)) return false
  if (target.closest(INTERACTIVE)) return false
  // The second click of a double-click is for selecting a word or number.
  if (e.detail > 1) return false
  if (window.getSelection()?.toString()) return false
  return true
}
