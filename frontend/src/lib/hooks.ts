import { useLocation, useSearchParams } from 'react-router-dom'
import { useCallback, useEffect, useRef, useState } from 'react'

/** Value that follows `value` after `ms` of quiet (for search-as-you-type). */
/** False once the component is gone: work that finishes later (a picture being got ready) must then do nothing. */
export function useAlive() {
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  return alive
}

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

/** Filters that live in the address bar. A change resets paging unless it sets `page`. */
export function useUrlFilters() {
  const [params, setParams] = useSearchParams()
  const update = useCallback(
    (changes: Record<string, string>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          for (const [k, v] of Object.entries(changes)) {
            if (v) next.set(k, v)
            else next.delete(k)
          }
          if (!('page' in changes)) next.delete('page')
          return next
        },
        { replace: true, state: KEEP_INPUT },
      ),
    [setParams],
  )
  return { params, update, setParams }
}

/**
 * Calls `tick` every `ms` while the browser tab is visible. Nothing runs while it
 * is hidden; coming back runs `tick` once at once. Stops when the component goes away.
 */
export function useVisiblePolling(tick: () => void, ms: number) {
  const latest = useRef(tick)
  useEffect(() => {
    latest.current = tick
  })
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    }
    const start = () => {
      stop()
      timer = setInterval(() => latest.current(), ms)
    }
    const onChange = () => {
      if (document.visibilityState === 'hidden') stop()
      else {
        latest.current()
        start()
      }
    }
    if (document.visibilityState !== 'hidden') start()
    document.addEventListener('visibilitychange', onChange)
    return () => {
      document.removeEventListener('visibilitychange', onChange)
      stop()
    }
  }, [ms])
}
