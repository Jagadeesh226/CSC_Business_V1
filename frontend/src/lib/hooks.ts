import { useLocation } from 'react-router-dom'
import { useCallback, useEffect, useRef, useState } from 'react'

/** Value that follows `value` after `ms` of quiet (for search-as-you-type). */
export function useDebounced<T>(value: T, ms = 300): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return debounced
}

export const debounceConfig = { ms: 300 }

/**
 * Runs one action at a time. A second call while the first is still running
 * is ignored, even when it arrives in the same tick (a double click).
 */
export function useOnce() {
  const running = useRef(false)
  return useCallback(async (action: () => Promise<unknown>): Promise<void> => {
    if (running.current) return
    running.current = true
    try {
      await action()
    } catch {
      // The failure is shown from the mutation's own error state.
    } finally {
      running.current = false
    }
  }, [])
}

/** Router state marking a change that keeps what the person typed (paging, filters). */
export const KEEP_INPUT = { keep: true } as const

/**
 * Free text (names, phone numbers) lives in component state, never in the URL.
 * It is cleared when the person opens the page again, for example from the menu.
 */
export function useTypedText(): [string, (v: string) => void] {
  const location = useLocation()
  const [text, setText] = useState('')
  const [seenKey, setSeenKey] = useState(location.key)
  if (seenKey !== location.key) {
    setSeenKey(location.key)
    if (!(location.state as { keep?: boolean } | null)?.keep) setText('')
  }
  return [text, setText]
}
