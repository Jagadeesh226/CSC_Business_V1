import { useId, useLayoutEffect, useState, type ReactNode } from 'react'
import { labelTableCells } from '../lib/tableCards'
import { CARDS_QUERY, useMediaQuery } from '../lib/useMediaQuery'
import { useOverflowHint } from '../lib/useOverflowHint'

/**
 * The card around a table.
 *
 * - `cards` (record lists): on phones and portrait tablets each row becomes a
 *   card with every value labelled by its column name; on wider screens it is
 *   a normal table.
 * - `scroll` (tables that only make sense as a grid, such as fees or the audit
 *   log): always a table, scrolling sideways inside its card on narrow screens.
 *
 * Either way, when the table is wider than its card a fade on the edge shows
 * that it scrolls.
 */
export function TableWrap({ children, layout = 'cards' }: { children: ReactNode; layout?: 'cards' | 'scroll' }) {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const hint = useOverflowHint(el)
  const scrolls = hint.left || hint.right
  const narrow = useMediaQuery(CARDS_QUERY)
  const cards = layout === 'cards' && narrow
  const fallbackId = useId()

  // Labels and table roles are only needed while the cards are shown.
  useLayoutEffect(() => {
    if (!el || !cards) return
    // Only this wrapper's own tables: a nested TableWrap labels its own.
    const label = () =>
      el.querySelectorAll('table').forEach((t) => {
        if (t.closest('.table-wrap') === el) labelTableCells(t)
      })
    label()
    // Rows arrive later (loading, paging, filters): label those too.
    if (typeof MutationObserver !== 'function') return
    const observer = new MutationObserver(label)
    observer.observe(el, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [el, cards])

  // A table that scrolls is a focusable region named after its caption (set here, not by
  // React, because the caption is the page's own markup).
  useLayoutEffect(() => {
    if (!el) return
    el.removeAttribute('aria-labelledby')
    el.removeAttribute('aria-label')
    if (!scrolls) return
    const caption = el.querySelector('caption')
    if (caption) {
      if (!caption.id) caption.id = `${fallbackId}-caption`
      el.setAttribute('aria-labelledby', caption.id)
    } else {
      el.setAttribute('aria-label', 'Table (scrolls sideways)')
    }
  }, [el, scrolls, fallbackId])

  return (
    <div className="table-frame" data-more-left={hint.left || undefined} data-more-right={hint.right || undefined}>
      {/* When it scrolls sideways, keyboard users can focus it and use the arrow keys. */}
      <div
        ref={setEl}
        className="table-wrap"
        data-layout={layout}
        tabIndex={scrolls ? 0 : undefined}
        role={scrolls ? 'region' : undefined}
      >
        {children}
      </div>
    </div>
  )
}
