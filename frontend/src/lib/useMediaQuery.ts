import { useCallback, useSyncExternalStore } from 'react'

/** Phones (portrait and small landscape): bottom navigation, cards instead of tables. */
export const PHONE_QUERY = '(max-width: 767.98px)'

function mediaList(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  return window.matchMedia(query)
}

/**
 * True while the media query matches, updating when the window is resized or
 * rotated. Without matchMedia (older browsers, tests) it is false, so the
 * desktop layout is the fallback.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = mediaList(query)
      if (!list) return () => {}
      // Safari before 14 only has addListener.
      if (typeof list.addEventListener === 'function') {
        list.addEventListener('change', onChange)
        return () => list.removeEventListener('change', onChange)
      }
      list.addListener(onChange)
      return () => list.removeListener(onChange)
    },
    [query],
  )
  return useSyncExternalStore(
    subscribe,
    () => mediaList(query)?.matches ?? false,
    () => false,
  )
}

/** True on phone-sized screens. */
export function useIsPhone(): boolean {
  return useMediaQuery(PHONE_QUERY)
}
