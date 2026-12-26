import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMe } from '../auth/useAuth'
import { motionAllowed } from '../lib/countUp'
import { greetingFor, longDateInIndia } from '../lib/dayGreeting'
import { todayInIndia } from '../lib/format'
import { MOTTO_MS, mottoAt, mottoStep, nextMottoStep } from '../lib/motto'
import { startRide, type Ride } from '../lib/sleighRide'
import { useSnow } from '../lib/snow/choice'
import { SNOW_PLAY, type SnowPlay } from '../lib/snow/handle'
import { useMediaQuery } from '../lib/useMediaQuery'
import { SantaSleigh } from './SantaSleigh'

/** Set once Santa has flown in, so he does not do it on every return to Home (this browser session). */
const ARRIVED_KEY = 'csc-santa-arrived'
/** Set once someone has built a snowman: they know how, so the hint is gone (this device). */
const SNOWMAN_KEY = 'csc-snowman-made'
/** While one of these is open the line stays as it is. */
const COVERS = '.dialog-backdrop, .palette-backdrop'

function read(storage: 'localStorage' | 'sessionStorage', key: string): boolean {
  try {
    return window[storage].getItem(key) !== null
  } catch {
    return false
  }
}
function remember(storage: 'localStorage' | 'sessionStorage', key: string) {
  try {
    window[storage].setItem(key, '1')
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
    if (motionAllowed() && !read('sessionStorage', ARRIVED_KEY)) {
      remember('sessionStorage', ARRIVED_KEY)
      void santa.fly()
    }
    return () => {
      ride.current = null
      santa.stop()
    }
  }, [winter])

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
          <SnowHint scene={scene} slot={slot} onSnowman={() => ride.current?.wave()} />
          <div className="sleigh-slot" data-snow-clear="" ref={slot} />
          <button type="button" className="sleigh" title="Next message" aria-label="Next message" ref={sleigh} onClick={() => void ride.current?.fly(next)}>
            <SantaSleigh />
          </button>
        </>
      )}
    </div>
  )
}

const HINTS = {
  mouse: { roll: 'Drag the snow to roll a ball', set: 'Set it down on the snow to keep it', top: 'Now put another one on top' },
  touch: { roll: 'Tap here for a snowball', set: 'Tap here for a snowball', top: 'Tap again to finish it' },
}

/** A few words that show how a snowman begins. Gone after the first one on this device. */
function SnowHint({ scene, slot, onSnowman }: { scene: React.RefObject<HTMLDivElement | null>; slot: React.RefObject<HTMLDivElement | null>; onSnowman: () => void }) {
  const [done, setDone] = useState(() => read('localStorage', SNOWMAN_KEY))
  /** What comes next: a ball, setting it down (the last one was dropped), or the ball on top. */
  const [step, setStep] = useState<'roll' | 'set' | 'top'>('roll')
  const touch = useMediaQuery('(pointer: coarse)')
  const words = useRef<HTMLParagraphElement>(null)
  const told = useRef(onSnowman)
  useEffect(() => {
    told.current = onSnowman
  })

  useEffect(() => {
    const onPlay = (e: Event) => {
      const what = (e as CustomEvent<SnowPlay>).detail
      if (what === 'ball') setStep('top')
      if (what === 'burst') setStep((now) => (now === 'top' ? now : 'set'))
      if (what === 'melted') setStep('roll')
      if (what !== 'snowman') return
      setDone(true)
      remember('localStorage', SNOWMAN_KEY)
      told.current()
    }
    const root = document.documentElement
    root.addEventListener(SNOW_PLAY, onPlay)
    return () => root.removeEventListener(SNOW_PLAY, onPlay)
  }, [])

  // In the middle of the free bank, between the line and the reindeer.
  useEffect(() => {
    if (done) return
    const place = () => {
      const box = scene.current?.getBoundingClientRect()
      const line = scene.current?.querySelector('.motto > span')?.getBoundingClientRect()
      const santa = slot.current?.getBoundingClientRect()
      if (!box || !line || !santa || !words.current) return
      // The hint is up to 80 above the card: a line that ends higher leaves it the whole width.
      const from = line.bottom > box.bottom - 80 ? line.right - box.left : 0
      const to = santa.left - box.left
      words.current.style.visibility = to - from < 120 ? 'hidden' : ''
      words.current.style.left = `${(from + to) / 2}px`
      words.current.style.maxWidth = `${Math.max(0, to - from - 24)}px`
    }
    place()
    const timer = window.setInterval(place, 500)
    return () => window.clearInterval(timer)
  }, [done, scene, slot])

  if (done) return null
  return (
    <p className="snow-hint" aria-hidden="true" ref={words}>
      {HINTS[touch ? 'touch' : 'mouse'][step]}
    </p>
  )
}
