import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { insert, matching, rest } from '../lib/suggestions'
import { useIsPhone, useMediaQuery } from '../lib/useMediaQuery'

/** How long each phrase stays before the next one takes its place. */
export const SHOW_MS = 4000

/**
 * Wraps a notes box and shows suggested phrases inside it in grey, one after another, where the
 * next words go. Tab fills in the one showing; the owner wants no button for it on a computer.
 * Phones and touch tablets have no Tab key, so they get a small Use button.
 * Grey text is only an offer: nothing is in the box until it is taken.
 */
export function SuggestBox({
  inputId,
  options,
  value,
  onPick,
  maxLength,
  whole = false,
  children,
}: {
  inputId: string
  options: string[]
  value: string
  onPick: (next: string) => void
  maxLength: number
  /** A one-line box holding a single phrase. */
  whole?: boolean
  /** The text box itself. */
  children: ReactNode
}) {
  const phone = useIsPhone()
  const touch = useMediaQuery('(pointer: coarse)') || phone
  const [active, setActive] = useState(false)
  const [turn, setTurn] = useState({ value, n: 0 })
  // Text that gets no offer: just filled in, or Escape was pressed. So the next Tab leaves the box.
  const [quiet, setQuiet] = useState<string | null>(null)
  // The phrase must not change while someone is about to press the button.
  const [held, setHeld] = useState(false)
  // Typing starts again from the best phrase.
  const n = turn.value === value ? turn.n : 0

  // A box that already has text shows nothing until someone works in it.
  const found =
    value !== quiet && (value === '' || active)
      ? matching(options, value, whole).filter((o) => insert(value, o, whole).length <= maxLength)
      : []
  const phrase = found.length ? found[n % found.length] : null
  const button = phrase !== null && touch
  const rotating = found.length > 1 && !held

  useEffect(() => {
    if (!rotating) return
    const timer = setTimeout(() => setTurn({ value, n: n + 1 }), SHOW_MS)
    return () => clearTimeout(timer)
  }, [rotating, value, n])

  const take = () => {
    if (phrase === null) return
    const next = insert(value, phrase, whole)
    setQuiet(next)
    setHeld(false)
    onPick(next)
    // On a touch screen this would open the keyboard over the page.
    if (!touch) document.getElementById(inputId)?.focus()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const box = e.target
    if (phrase === null || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
    if (!(box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement)) return
    if (e.key === 'Tab') take()
    else if (e.key === 'Escape') {
      setQuiet(value)
      // Escape first hides the offer; it does not also close the dialog around it.
      e.stopPropagation()
    } else return
    e.preventDefault()
  }

  return (
    <div
      className={`suggest-box${whole ? ' suggest-line' : ''}${touch ? ' suggest-touch' : ''}${button ? ' suggest-on' : ''}`}
      onKeyDown={onKeyDown}
      onFocus={() => setActive(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setActive(false)
      }}
    >
      {children}
      {/* Same size and place as the box: the typed part is invisible, so the grey words follow it. */}
      <div className="suggest-ghost" aria-hidden="true">
        <span className="suggest-typed">{value}</span>
        {phrase === null ? '\u200b' : <span key={phrase} className="suggest-rest">{rest(value, phrase, whole)}</span>}
      </div>
      {button && (
        <button
          type="button"
          className="suggest-use"
          aria-label={`Use suggestion: ${phrase}`}
          // Pressing it must not take the cursor out of the box.
          onMouseDown={(e) => e.preventDefault()}
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
          onClick={take}
        >
          Use
        </button>
      )}
    </div>
  )
}
