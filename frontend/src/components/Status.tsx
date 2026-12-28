import type { ReactNode } from 'react'
import { ApiError } from '../lib/api'
import { useSlow } from '../lib/useSlow'

/**
 * A shimmering placeholder while something loads. By default the label is
 * only for screen readers (and tests): the grey bars say "loading" to the eye.
 * Pass `visible` when the label is a progress message staff need to read,
 * such as "Reading the document. This updates by itself."
 * Spans only, so it fits anywhere text can go.
 */
export function Loading({ label = 'Loading...', visible = false }: { label?: string; visible?: boolean }) {
  const slow = useSlow()
  return (
    <span role="status" className="skeleton">
      <span className={visible ? 'hint skeleton-label' : 'visually-hidden'}>{label}</span>
      {slow && !visible && <span className="hint skeleton-label">Slow internet. Still trying...</span>}
      <span className="skeleton-line" aria-hidden="true" />
      <span className="skeleton-line" aria-hidden="true" />
      <span className="skeleton-line skeleton-line-short" aria-hidden="true" />
    </span>
  )
}

export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message =
    error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'
  return (
    <div role="alert" className="notice notice-error">
      <p style={{ margin: 0 }}>{message}</p>
      {onRetry && (
        <button type="button" className="btn" onClick={onRetry} style={{ marginTop: 8 }}>
          Try again
        </button>
      )}
    </div>
  )
}

/** Nothing to show: a small drawing (an empty tray) and the helpful text. */
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="empty">
      <svg className="empty-art" width="56" height="56" viewBox="0 0 56 56" fill="none" aria-hidden="true" focusable="false">
        <circle cx="28" cy="28" r="27" className="empty-art-bg" />
        <path d="M14 31l5-12h18l5 12v8a2 2 0 0 1-2 2H16a2 2 0 0 1-2-2z" className="empty-art-tray" strokeWidth="2" strokeLinejoin="round" />
        <path d="M14 31h9l2 4h6l2-4h9" className="empty-art-line" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M24 14l4 3 4-3" className="empty-art-line" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <p className="hint">{children}</p>
    </div>
  )
}
