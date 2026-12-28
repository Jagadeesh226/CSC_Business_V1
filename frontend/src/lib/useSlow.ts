import { useEffect, useState } from 'react'

/** After this long the grey bars alone look broken: say what is happening. */
export const SLOW_AFTER_MS = 6000

/** True once something has been loading for longer than usual. */
export function useSlow(waiting = true): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [waiting])
  return slow
}
