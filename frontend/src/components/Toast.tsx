import { useEffect } from 'react'
import { Icon } from './Icon'

export const TOAST_MS = 2500

/** A visual confirmation with a green tick. Hidden from screen readers: the page announces the same news in its own status message. */
export function Toast({ message, onHide }: { message: string; onHide: () => void }) {
  useEffect(() => {
    if (!message) return
    const t = setTimeout(onHide, TOAST_MS)
    return () => clearTimeout(t)
  }, [message, onHide])
  return (
    <div className="toast-region" aria-hidden="true">
      {message && (
        <div className="toast">
          <span className="tick-green">
            <Icon name="check" />
          </span>
          {message}
        </div>
      )}
    </div>
  )
}

/** A green tick shown beside a verified document. Decorative: the word "Verified" is always next to it. */
export function VerifiedTick() {
  return (
    <span className="tick-green" data-testid="verified-tick">
      <Icon name="check" />
    </span>
  )
}
