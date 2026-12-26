import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMe } from '../auth/useAuth'
import { motionAllowed } from '../lib/countUp'
import { greetingFor, longDateInIndia } from '../lib/dayGreeting'
import { todayInIndia } from '../lib/format'
import { MOTTO_MS, mottoAt, mottoStep, nextMottoStep } from '../lib/motto'
import { startRide, type Ride } from '../lib/sleighRide'
import { useSnow } from '../lib/snow/choice'
import { SNOW_PLAY, type SnowPlay } from '../lib/snow/handle'
import { SantaSleigh } from './SantaSleigh'

/** Set once Santa has flown in, so he does not do it on every return to Home (this browser session). */
const ARRIVED_KEY = 'csc-santa-arrived'
/** While one of these is open the line stays as it is. */
const COVERS = '.dialog-backdrop, .palette-backdrop'

function hasArrived(): boolean {
  try {
    return sessionStorage.getItem(ARRIVED_KEY) !== null
  } catch {
    return false
  }
}
function rememberArrival() {
  try {
    sessionStorage.setItem(ARRIVED_KEY, '1')
  } catch {
    // Storage blocked: it is remembered until the page is closed.
  }
}

/** The message is always one single line: when it is too long for its place it gets smaller letters. */
function fitOnOneLine(row: HTMLElement) {
  const words = row.firstElementChild
  if (!(words instanceof HTMLElement)) return
  words.style.fontSize = ''
  const needs = words.getBoundingClientRect().width
  if (needs > row.clientWidth) words.style.fontSize = `${((row.clientWidth / needs) * 0.995).toFixed(4)}em`
}

/**
 * The top of Home: the greeting, and a motivational line that changes every minute. In winter
 * (with the snow) Santa stands in the corner and brings the next line; otherwise it just changes.
 * `own` is the line about this person's day, if there is one.
 */
export function HomeScene({ own }: { own: string | null }) {
  const name = useMe().data?.name
  const { on: winter } = useSnow()
  const now = new Date()
  const today = todayInIndia(now)
  const [at, setAt] = useState(mottoStep)
  const scene = useRef<HTMLDivElement>(null)
  const motto = useRef<HTMLParagraphElement>(null)
  const sleigh = useRef<HTMLButtonElement>(null)
  const slot = useRef<HTMLDivElement>(null)
  const ride = useRef<Ride | null>(null)
  const next = () => setAt(nextMottoStep())
  const line = mottoAt(at, today, own)

  // Before the first picture, so an arriving sleigh never shows the line it is about to write.
  useLayoutEffect(() => {
    if (!winter || !scene.current || !motto.current || !sleigh.current || !slot.current) return
    const desk = scene.current.nextElementSibling
    if (!(desk instanceof HTMLElement)) return
    const santa = startRide({ scene: scene.current, sleigh: sleigh.current, slot: slot.current, motto: motto.current, desk })
    ride.current = santa
    if (motionAllowed() && !hasArrived()) {
      rememberArrival()
      void santa.fly()
    }
    return () => {
      ride.current = null
      santa.stop()
    }
  }, [winter])

  // Santa waves at every snowman somebody finishes.
  useEffect(() => {
    const onPlay = (e: Event) => {
      if ((e as CustomEvent<SnowPlay>).detail === 'snowman') ride.current?.wave()
    }
    const root = document.documentElement
    root.addEventListener(SNOW_PLAY, onPlay)
    return () => root.removeEventListener(SNOW_PLAY, onPlay)
  }, [])

  useLayoutEffect(() => {
    const row = motto.current
    if (!row) return
    fitOnOneLine(row)
    if (typeof ResizeObserver !== 'function') return
    const watch = new ResizeObserver(() => fitOnOneLine(row))
    watch.observe(row)
    return () => watch.disconnect()
  }, [line, winter])

  useEffect(() => {
    const timer = window.setInterval(() => {
      const root = document.documentElement
      const box = scene.current?.getBoundingClientRect()
      const seen = !document.hidden && box !== undefined && box.bottom >= 0
      if (!seen || document.querySelector(COVERS) || root.hasAttribute('data-snow-grab')) return
      if (ride.current) void ride.current.fly(next)
      else next()
    }, MOTTO_MS)
    return () => window.clearInterval(timer)
  }, [])

  return (
    <div className="home-scene" data-winter={winter || undefined} ref={scene}>
      <h1 className="visually-hidden">Dashboard</h1>
      <div className="home-hello">
        <p className="greeting">{greetingFor(name, now)}</p>
        <p className="today">
          <time dateTime={today}>{longDateInIndia(now)}</time>
        </p>
      </div>
      <p className="motto" ref={motto}>
        {/* The key makes a new line fade in where no sleigh writes it. */}
        <span key={winter ? 'santa' : at} data-snow-clear="">
          {line}
        </span>
      </p>
      {winter && (
        <>
          <div className="sleigh-slot" data-snow-clear="" ref={slot} />
          <button type="button" className="sleigh" title="Next message" aria-label="Next message" ref={sleigh} onClick={() => void ride.current?.fly(next)}>
            <SantaSleigh />
          </button>
        </>
      )}
    </div>
  )
}
