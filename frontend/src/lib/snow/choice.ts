import { useSyncExternalStore } from 'react'

/** localStorage key: 'on' or 'off' once someone has used the switch. */
export const SNOW_KEY = 'csc-snow'

/** December, January and February. */
export function isWinter(date: Date): boolean {
  return [11, 0, 1].includes(date.getMonth())
}

function stored(): 'on' | 'off' | null {
  try {
    const v = window.localStorage.getItem(SNOW_KEY)
    return v === 'on' || v === 'off' ? v : null
  } catch {
    return null
  }
}

function wantsLessMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

const listeners = new Set<() => void>()
let picked: boolean | null = null

/** The person's own choice if there is one; otherwise snow in winter, unless the device asks for less motion. */
export function snowIsOn(now = new Date()): boolean {
  if (picked !== null) return picked
  const saved = stored()
  return saved ? saved === 'on' : isWinter(now) && !wantsLessMotion()
}

export function setSnow(on: boolean) {
  picked = on
  try {
    window.localStorage.setItem(SNOW_KEY, on ? 'on' : 'off')
  } catch {
    // Storage blocked: the choice lasts for this visit.
  }
  for (const l of listeners) l()
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

export function useSnow(): { on: boolean; setOn: (on: boolean) => void } {
  const on = useSyncExternalStore(subscribe, () => snowIsOn(), () => false)
  return { on, setOn: setSnow }
}

/** For tests: forget the choice made in this visit. */
export function resetSnowForTests() {
  picked = null
}
