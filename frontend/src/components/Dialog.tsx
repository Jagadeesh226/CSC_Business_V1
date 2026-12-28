import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** What a field holds now, or null for anything that is not a field. */
function valueOf(el: EventTarget | null): string | null {
  if (el instanceof HTMLInputElement) return el.type === 'checkbox' || el.type === 'radio' ? String(el.checked) : el.value
  return el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ? el.value : null
}

/**
 * Knows whether something was typed or chosen in a dialog and is not saved. It looks only at the
 * fields themselves, so every form has it without saying anything: a field that is back at what it
 * was, or that is gone because its form was saved, does not count.
 */
function useTypedIn() {
  const before = useRef(new Map<Element, string | null>())
  const fileChosen = useRef(false)
  return {
    watch: {
      onFocusCapture: (e: FocusEvent) => {
        const value = valueOf(e.target)
        if (value !== null && !before.current.has(e.target)) before.current.set(e.target, value)
      },
      onChangeCapture: (e: FormEvent) => {
        const el = e.target as Element
        if (el instanceof HTMLInputElement && el.type === 'file') fileChosen.current = true
        // Changed without being focused first (Safari does not focus a radio button): what it held is not known.
        else if (valueOf(el) !== null && !before.current.has(el)) before.current.set(el, null)
      },
    },
    anything: () => fileChosen.current || [...before.current].some(([el, value]) => el.isConnected && valueOf(el) !== value),
  }
}

/**
 * A modal dialog. Mount it only while open. The page behind is inert, Tab stays inside, Escape
 * closes, and focus goes back to whatever opened it. A click outside closes it too; if something
 * was typed, it asks first, because such a click is easily made by mistake.
 */
export function Dialog({
  title,
  onClose,
  children,
  alert = false,
  describedBy,
  className,
  busy = false,
  running,
  nothingToLose = false,
  shouldRestoreFocus,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  /** An interruption that needs an answer (confirmations). */
  alert?: boolean
  /** Id of the text that explains the dialog (read when it opens). */
  describedBy?: string
  /** Extra classes for the dialog box (for example a bottom sheet). */
  className?: string
  /** Something is being saved: it stays open until that is done. */
  busy?: boolean
  /** Work that a click outside would stop, in a sentence: it asks first, also when nothing was typed. */
  running?: string
  /** Its fields only search or choose: a click outside never asks. */
  nothingToLose?: boolean
  /** Asked on close: false leaves focus alone (for example when a link in the dialog went to a new page). */
  shouldRestoreFocus?: () => boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const restoreRef = useRef(shouldRestoreFocus)
  useLayoutEffect(() => {
    restoreRef.current = shouldRestoreFocus
  })
  const typed = useTypedIn()
  const [asking, setAsking] = useState(false)
  // Where the press began: letting go outside after selecting text in a field is not a click outside.
  const pressedOutside = useRef(false)
  const lastFocused = useRef<HTMLElement | null>(null)
  // "Keep editing": back to the field that was being filled in.
  useEffect(() => {
    if (!asking) lastFocused.current?.focus()
  }, [asking])

  useEffect(() => {
    const active = document.activeElement
    const opener = active instanceof HTMLElement && active !== document.body ? active : null
    const shell = document.querySelector<HTMLElement>('.shell')
    shell?.setAttribute('inert', '')
    const first = ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus()
    return () => {
      shell?.removeAttribute('inert')
      if (opener?.isConnected && restoreRef.current?.() !== false) opener.focus()
    }
  }, [])

  const onClickOutside = (e: MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || !pressedOutside.current || busy) return
    if (running || (!nothingToLose && typed.anything())) setAsking(true)
    else onClose()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (!busy) onClose()
      return
    }
    keepTabInside(e, ref.current)
  }

  return createPortal(
    <>
      <div
        className="dialog-backdrop"
        onMouseDown={(e) => {
          pressedOutside.current = e.target === e.currentTarget
          // Otherwise the field loses the focus, and Escape and Tab stop working.
          if (pressedOutside.current) e.preventDefault()
        }}
        onClick={onClickOutside}
      >
        <div
          ref={ref}
          role={alert ? 'alertdialog' : 'dialog'}
          aria-modal="true"
          aria-label={title}
          aria-describedby={describedBy}
          className={className ? `dialog card ${className}` : 'dialog card'}
          inert={asking}
          onKeyDown={onKeyDown}
          onFocus={(e) => {
            lastFocused.current = e.target
          }}
          {...typed.watch}
        >
          <h2>{title}</h2>
          {children}
        </div>
      </div>
      {asking && (
        <CloseQuestion
          text={running ?? 'What you typed is not saved yet.'}
          leave={running ? 'Close' : 'Close without saving'}
          stay={running ? 'Keep it open' : 'Keep editing'}
          onStay={() => setAsking(false)}
          onLeave={onClose}
        />
      )}
    </>,
    document.body,
  )
}

/** Tab goes round inside the box and never to the page behind it. */
function keepTabInside(e: KeyboardEvent, box: HTMLElement | null) {
  if (e.key !== 'Tab') return
  const items = Array.from(box?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
  if (items.length === 0) return
  const first = items[0]
  const last = items[items.length - 1]
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}

/** Over the dialog, after a click outside it. */
function CloseQuestion({ text, stay, leave, onStay, onLeave }: { text: string; stay: string; leave: string; onStay: () => void; onLeave: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => ref.current?.querySelector('button')?.focus(), [])
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onStay()
      return
    }
    keepTabInside(e, ref.current)
  }
  return (
    <div className="dialog-backdrop close-question">
      <div ref={ref} role="alertdialog" aria-modal="true" aria-label="Close this?" aria-describedby="close-question-text" className="dialog card" onKeyDown={onKeyDown}>
        <h2>Close this?</h2>
        <p id="close-question-text">{text}</p>
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={onStay}>
            {stay}
          </button>
          <button type="button" className="btn" onClick={onLeave}>
            {leave}
          </button>
        </div>
      </div>
    </div>
  )
}
