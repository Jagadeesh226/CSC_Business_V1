import { useCallback, useSyncExternalStore } from 'react'

/** Phones (portrait and small landscape): bottom navigation, folded filters. */
export const PHONE_QUERY = '(max-width: 767.98px)'
/** Phones and portrait tablets: record tables shown as cards (matches responsive.css). */
export const CARDS_QUERY = '(max-width: 1023.98px)'

/**
 * Phones and tablets: a small screen, or one that is only touched (a tablet
 * held sideways). They have their own Back, so the app's frame shows none.
 */
export const HANDHELD_QUERY = '(max-width: 1023.98px), (hover: none) and (pointer: coarse)'

// One MediaQueryList per query (per matchMedia function, so a test's stub never sees another's lists).
const lists = new WeakMap<typeof window.matchMedia, Map<string, MediaQueryList>>()

function mediaList(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  const match = window.matchMedia
  let byQuery = lists.get(match)
  if (!byQuery) {
    byQuery = new Map()
    lists.set(match, byQuery)
  }
  let list = byQuery.get(query)
  if (!list) {
    list = window.matchMedia(query)
    byQuery.set(query, list)
  }
  return list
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

/** True on phones and tablets. */
export function useIsHandheld(): boolean {
  return useMediaQuery(HANDHELD_QUERY)
}

/** True on phone-sized screens. */
export function useIsPhone(): boolean {
  return useMediaQuery(PHONE_QUERY)
}
