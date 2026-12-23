import { useRef, useState } from 'react'
import { insert, matching } from '../lib/suggestions'
import { useIsPhone } from '../lib/useMediaQuery'

/**
 * Tap-to-fill phrases under a notes box. They narrow as the person types, and choosing one
 * finishes the sentence being typed. Nothing is filled in until one is chosen.
 */
export function Suggestions({
  inputId,
  options,
  value,
  onPick,
  maxLength,
  whole = false,
}: {
  /** The box these belong to; it gets the focus back after a choice. */
  inputId: string
  options: string[]
  value: string
  onPick: (next: string) => void
  maxLength: number
  /** A one-line box: the phrase replaces what is there. */
  whole?: boolean
}) {
  const phone = useIsPhone()
  const [all, setAll] = useState(false)
  const group = useRef<HTMLDivElement>(null)
  const found = matching(options, value, whole).filter((o) => insert(value, o, whole).length <= maxLength)
  if (options.length === 0) return null
  const few = phone ? 3 : 4
  const shown = all ? found : found.slice(0, few)
  return (
    <div ref={group} className="suggestions" tabIndex={-1} role={found.length ? 'group' : undefined} aria-label={found.length ? 'Suggestions' : undefined}>
      {shown.map((o) => (
        <button
          key={o}
          type="button"
          className="suggestion"
          onClick={(e) => {
            // The next phrase moves into this place, so the second half of a double click is not a choice.
            if (e.detail > 1) return
            onPick(insert(value, o, whole))
            // A phone's keyboard would cover the other phrases, so there the focus stays with them.
            if (phone) group.current?.focus({ preventScroll: true })
            else document.getElementById(inputId)?.focus()
          }}
        >
          {o}
        </button>
      ))}
      {found.length > few && (
        <button type="button" className="suggestion suggestion-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Fewer' : 'More'}
        </button>
      )}
    </div>
  )
}
