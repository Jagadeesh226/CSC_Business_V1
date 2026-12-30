import { createContext, useContext, useEffect, useState } from 'react'
import { NavigationType, useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { BOTTOM_TABS, MORE_ITEMS, PRIMARY_TABS } from '../nav'

/**
 * Where the person came from, page by page, for the ways back inside a page (BackButton.tsx).
 * The app's frame has no Back of its own (owner, 30 Dec 2026): the browser and the phone have one.
 *
 * Only page addresses are remembered (never the text after "?", which can hold a
 * search), and only for this browser tab. Going back uses the browser's own
 * history, so the page before opens as it was: its tab, filters and place.
 */
export interface Stop {
  key: string
  path: string
  /** The router's position in this tab's history (null where there is none, as in tests). */
  at: number | null
}

const STORE = 'csc-back-trail'
const MAX_STOPS = 50

/** The trail after arriving at `stop`. Arriving twice (a re-render) changes nothing. */
export function arrive(trail: Stop[], stop: Stop, how: NavigationType): Stop[] {
  const { at } = stop
  if (at !== null) {
    // Everything before this place in the tab's history is still behind it, however it was reached.
    return [...trail.filter((s) => s.at !== null && s.at < at), stop].slice(-MAX_STOPS)
  }
  const seen = trail.findIndex((s) => s.key === stop.key && s.path === stop.path)
  if (seen >= 0) return trail.slice(0, seen + 1)
  if (how === NavigationType.Pop) return [stop]
  return [...(how === NavigationType.Replace ? trail.slice(0, -1) : trail), stop].slice(-MAX_STOPS)
}

/** The page before the current one (the last stop) and how many steps back it is; null when there is none. */
export function pageBefore(trail: Stop[]): { path: string; steps: number } | null {
  const now = trail.at(-1)
  if (!now) return null
  for (let i = trail.length - 2; i >= 0; i--) {
    const s = trail[i]
    // The same page with another tab or filter is not a page before.
    if (s.path === now.path) continue
    return { path: s.path, steps: s.at !== null && now.at !== null ? now.at - s.at : trail.length - 1 - i }
  }
  return null
}

/** Where a page belongs, for one opened directly (a link, a bookmark): /jobs/12 is under /jobs. Null for Home. */
export function parentOf(path: string): string | null {
  const parts = path.split('/').filter(Boolean)
  if (parts.length === 0) return null
  const service = /^(\/departments\/\d+)\/services\/\d+$/.exec(path)
  if (service) return service[1]
  // Opened from its service in a department.
  if (path === '/electricity-bills') return '/departments'
  return parts.length === 1 ? '/' : `/${parts.slice(0, -1).join('/')}`
}

const ONE_OF: Record<string, string> = {
  customers: 'the customer',
  jobs: 'the job',
  documents: 'the document',
  vehicles: 'the vehicle',
  receipts: 'the receipt',
  departments: 'the department',
  services: 'the service',
  employees: 'the employee',
  'electricity-bills': 'the bill',
}

/** "Back to the job", "Back to Customers". */
export function backLabel(path: string | null): string {
  if (path === null) return 'Back'
  if (path === '/jobs/new') return 'Back to the job'
  if (path === '/electricity-bills') return 'Back to Electricity Bill'
  const item = [...PRIMARY_TABS, ...BOTTOM_TABS, ...MORE_ITEMS].find((i) => i.to === path)
  if (item) return `Back to ${item.label}`
  const parts = path.split('/').filter(Boolean)
  const kind = /^\d+$/.test(parts.at(-1) ?? '') ? ONE_OF[parts.at(-2) ?? ''] : undefined
  return kind ? `Back to ${kind}` : 'Back'
}

function load(): Stop[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(STORE) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved.filter(
      (s): s is Stop => typeof s?.key === 'string' && typeof s.path === 'string' && (s.at === null || typeof s.at === 'number'),
    )
  } catch {
    return []
  }
}

/** Signing out: the next person at this computer starts afresh. */
export function forgetTrail() {
  try {
    sessionStorage.removeItem(STORE)
  } catch {
    // Nothing was kept.
  }
}

/** This tab's position in its history, as the router numbers it. */
export function historyIndex(): number | null {
  const at = (window.history.state as { idx?: unknown } | null)?.idx
  return typeof at === 'number' ? at : null
}

export interface Back {
  /** The page Back goes to; null on Home when nothing came before. */
  to: string | null
  label: string
  go: () => void
}

export const BackContext = createContext<Back>({ to: null, label: 'Back', go: () => {} })
/** Where Back goes from this page. */
export const useBack = () => useContext(BackContext)

/** Keeps the trail (once, in the app's frame) and answers where Back goes. */
export function useBackTrail(): Back {
  const { key, pathname } = useLocation()
  const how = useNavigationType()
  const navigate = useNavigate()
  const here = (): Stop => ({ key, path: pathname, at: historyIndex() })
  const [trail, setTrail] = useState(() => arrive(load(), here(), how))
  const [seen, setSeen] = useState(`${key} ${pathname}`)
  if (seen !== `${key} ${pathname}`) {
    setSeen(`${key} ${pathname}`)
    setTrail(arrive(trail, here(), how))
  }
  useEffect(() => {
    try {
      sessionStorage.setItem(STORE, JSON.stringify(trail))
    } catch {
      // No storage: the trail still works until the page is reloaded.
    }
  }, [trail])

  const before = pageBefore(trail)
  const parent = parentOf(pathname)
  const to = before?.path ?? parent
  return {
    to,
    label: backLabel(to),
    go: () => {
      if (before) navigate(-before.steps)
      // In its place, so Back from there does not come round to this page again.
      else if (parent !== null) navigate(parent, { replace: true })
    },
  }
}
