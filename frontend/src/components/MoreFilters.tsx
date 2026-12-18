import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useIsPhone } from '../lib/useMediaQuery'

/**
 * The filters of a list page beyond its search box.
 *
 * On tablets and computers they are shown as they always were, followed by
 * "Clear filters" when something is filtered. On phones they are folded away
 * behind a "Filters" button that shows how many are in use, so the list is on
 * the first screen; opening it shows them in place with Done (fold away) and
 * Clear. Filters apply as soon as they change. While one of them has a problem
 * (`error`) the panel stays open and the problem is also shown by the button.
 */
export function MoreFilters({
  children,
  activeCount = 0,
  onClear,
  label = 'Filters',
  clearOnWideScreens = true,
  error,
}: {
  children: ReactNode
  /** How many of these filters are in use. */
  activeCount?: number
  /** Clears the filters; the button shows only when given. */
  onClear?: () => void
  /** The phone button's words. */
  label?: string
  /** False where the page has never had a Clear button on wider screens (phones still get one). */
  clearOnWideScreens?: boolean
  /** A problem with one of the filters (shown by its field too): keeps the panel open on phones. */
  error?: string
}) {
  const isPhone = useIsPhone()
  const id = useId()
  const [open, setOpen] = useState(false)
  const shown = open || !!error
  const toggleRef = useRef<HTMLButtonElement>(null)

  const clearButton = onClear && (
    <button type="button" className="btn" onClick={onClear}>
      Clear filters
    </button>
  )

  if (!isPhone) {
    return (
      <>
        {children}
        {clearOnWideScreens && clearButton && <div className="field">{clearButton}</div>}
      </>
    )
  }

  const close = () => {
    setOpen(false)
    toggleRef.current?.focus()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  }

  return (
    <>
      <div className="field filter-toggle">
        <button
          type="button"
          className="btn"
          ref={toggleRef}
          aria-expanded={shown}
          aria-controls={`${id}-more`}
          aria-label={activeCount > 0 ? `${label}, ${activeCount} in use` : label}
          onClick={() => setOpen((v) => !v)}
        >
          <span aria-hidden="true">{label}</span>
          {activeCount > 0 && (
            <span className="filter-count" aria-hidden="true">
              {activeCount}
            </span>
          )}
        </button>
        {error && (
          <span className="field-error" data-testid="filter-error">
            {error}
          </span>
        )}
      </div>
      <div id={`${id}-more`} className="filter-more" hidden={!shown} onKeyDown={onKeyDown}>
        {children}
        <div className="field filter-actions">
          <button type="button" className="btn btn-primary" onClick={close}>
            Done
          </button>
          {clearButton}
        </div>
      </div>
    </>
  )
}
