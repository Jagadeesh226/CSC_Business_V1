import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * A modal dialog. Mount it only while open. The page behind is inert, Tab stays
 * inside, Escape closes, and focus goes back to whatever opened it.
 */
export function Dialog({
  title,
  onClose,
  children,
  alert = false,
  describedBy,
  className,
  dismissOnBackdrop = false,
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
  /** Close when the dimmed area around the dialog is tapped. */
  dismissOnBackdrop?: boolean
  /** Asked on close: false leaves focus alone (for example when a link in the dialog went to a new page). */
  shouldRestoreFocus?: () => boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const restoreRef = useRef(shouldRestoreFocus)
  useLayoutEffect(() => {
    restoreRef.current = shouldRestoreFocus
  })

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

  // Only sheets close on a tap outside; other dialogs may hold typed work.
  const onBackdrop = (e: MouseEvent<HTMLDivElement>) => {
    if (dismissOnBackdrop && e.target === e.currentTarget) onClose()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== 'Tab') return
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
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

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onBackdrop}>
      <div
        ref={ref}
        role={alert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-label={title}
        aria-describedby={describedBy}
        className={className ? `dialog card ${className}` : 'dialog card'}
        onKeyDown={onKeyDown}
      >
        <h2>{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  )
}
