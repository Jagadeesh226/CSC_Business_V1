import { useEffect } from 'react'
import { Icon } from './Icon'

export const TOAST_MS = 2500

/** A short confirmation with a green tick. The live region is always present so screen readers announce the text. */
export function Toast({ message, onHide }: { message: string; onHide: () => void }) {
  useEffect(() => {
    if (!message) return
    const t = setTimeout(onHide, TOAST_MS)
    return () => clearTimeout(t)
  }, [message, onHide])
  return (
    <div role="status" className="toast-region">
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
