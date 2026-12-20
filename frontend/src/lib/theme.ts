import { useSyncExternalStore } from 'react'

/** Light, dark, or whatever the device is set to (the default until someone picks). */
export type ThemeChoice = 'light' | 'dark' | 'system'
export type Theme = 'light' | 'dark'

/** localStorage key. public/theme-init.js reads the same key before the app loads. */
export const THEME_KEY = 'csc-theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'
/** The browser bar colour per theme: the top bar's forest. */
const BAR_COLOUR: Record<Theme, string> = { light: '#1d3c34', dark: '#0c1f19' }

export function storedChoice(): ThemeChoice {
  try {
    const v = window.localStorage.getItem(THEME_KEY)
    return v === 'light' || v === 'dark' ? v : 'system'
  } catch {
    return 'system' // storage blocked (private mode): follow the device
  }
}

function darkList(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null
}

export function systemTheme(): Theme {
  return darkList()?.matches ? 'dark' : 'light'
}

export function resolveTheme(choice: ThemeChoice): Theme {
  return choice === 'system' ? systemTheme() : choice
}

/** Puts the theme on <html> (data-theme and color-scheme) and the browser bar. */
export function applyTheme(choice: ThemeChoice): Theme {
  const theme = resolveTheme(choice)
  const root = document.documentElement
  root.dataset.theme = theme
  root.style.colorScheme = theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR_COLOUR[theme])
  return theme
}

// One small store, so every switch on screen shows the same choice.
const listeners = new Set<() => void>()
let current: ThemeChoice | null = null
let snapshot = ''

function read(): ThemeChoice {
  if (current === null) current = storedChoice()
  return current
}

function emit() {
  for (const l of listeners) l()
}

export function setThemeChoice(choice: ThemeChoice) {
  current = choice
  try {
    if (choice === 'system') window.localStorage.removeItem(THEME_KEY)
    else window.localStorage.setItem(THEME_KEY, choice)
  } catch {
    // Not remembered when storage is blocked; still applied for this visit.
  }
  applyTheme(choice)
  emit()
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  const list = darkList()
  // While following the device, a change of the device setting re-applies the theme.
  const onSystem = () => {
    if (read() === 'system') {
      applyTheme('system')
      emit()
    }
  }
  if (list && listeners.size === 1) {
    if (typeof list.addEventListener === 'function') list.addEventListener('change', onSystem)
    else list.addListener?.(onSystem)
  }
  return () => {
    listeners.delete(onChange)
    if (list && listeners.size === 0) {
      if (typeof list.removeEventListener === 'function') list.removeEventListener('change', onSystem)
      else list.removeListener?.(onSystem)
    }
  }
}

function getSnapshot(): string {
  const next = `${read()}|${resolveTheme(read())}`
  if (next !== snapshot) snapshot = next
  return snapshot
}

/** The saved choice, the theme in use, and a setter that remembers the choice. */
export function useTheme(): { choice: ThemeChoice; theme: Theme; setChoice: (c: ThemeChoice) => void } {
  const [choice, theme] = useSyncExternalStore(subscribe, getSnapshot, () => 'system|light').split('|') as [ThemeChoice, Theme]
  return { choice, theme, setChoice: setThemeChoice }
}

/** For tests: forget the cached choice so the next read goes to storage again. */
export function resetThemeForTests() {
  current = null
  snapshot = ''
}
