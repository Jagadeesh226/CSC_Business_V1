import { useState } from 'react'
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
  const found = matching(options, value, whole).filter((o) => insert(value, o, whole).length <= maxLength)
  if (found.length === 0) return null
  const few = phone ? 3 : 4
  const shown = all ? found : found.slice(0, few)
  return (
    <div className="suggestions" role="group" aria-label="Suggestions">
      {shown.map((o) => (
        <button
          key={o}
          type="button"
          className="suggestion"
          onClick={() => {
            onPick(insert(value, o, whole))
            const box = document.getElementById(inputId)
            // A phone's keyboard would cover the other phrases, so only a computer goes back to the box.
            if (!phone) box?.focus()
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
