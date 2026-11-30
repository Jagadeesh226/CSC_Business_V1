import { useLocation, useSearchParams } from 'react-router-dom'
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

/**
 * Sensitive values fetched on request. They live only in this component's state,
 * never in the query cache, so leaving the page (or Hide) drops them. They also
 * hide by themselves when the browser tab is hidden (owner decision): the person
 * clicks Reveal again, which asks the server again (and is audited again).
 * `onAutoHide` runs then, so a caller can drop anything typed next to the value.
 */
export function useReveal<T>(fetcher: () => Promise<T>, onAutoHide?: () => void) {
  const [state, setState] = useState<{ data: T | null; pending: boolean; error: unknown }>({
    data: null,
    pending: false,
    error: null,
  })
  const ticket = useRef(0)
  // True from the moment a reveal is asked for until it is hidden: only then is there anything to drop.
  const live = useRef(false)
  useEffect(
    () => () => {
      ticket.current += 1 // an answer arriving after unmount is dropped
    },
    [],
  )
  const reveal = useCallback(async () => {
    const mine = ++ticket.current
    live.current = true
    setState({ data: null, pending: true, error: null })
    try {
      const data = await fetcher()
      if (ticket.current === mine) setState({ data, pending: false, error: null })
    } catch (error) {
      if (ticket.current === mine) setState({ data: null, pending: false, error })
    }
  }, [fetcher])
  const hide = useCallback(() => {
    ticket.current += 1
    live.current = false
    setState({ data: null, pending: false, error: null })
  }, [])
  const autoHide = useRef(onAutoHide)
  useEffect(() => {
    autoHide.current = onAutoHide
  })
  useEffect(() => {
    const onChange = () => {
      if (document.visibilityState !== 'hidden') return
      ticket.current += 1 // a request still in flight must not show its answer afterwards
      setState((prev) => (prev.data === null && !prev.pending ? prev : { data: null, pending: false, error: null }))
      // Only what a reveal showed is dropped; values the person typed themselves stay.
      if (live.current) {
        live.current = false
        autoHide.current?.()
      }
    }
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])
  return { ...state, reveal, hide }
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
