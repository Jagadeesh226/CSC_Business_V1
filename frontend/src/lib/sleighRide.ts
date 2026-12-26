/**
 * Santa's ride on Home. He stands in the corner on the snow; when it is time for the next line he
 * flies out to the left, wiping the old line away, and comes back writing the new one behind him.
 */
import { motionAllowed } from './countUp'
import { snowNow } from './snow/handle'

export interface RideParts {
  /** The block he flies in; its bottom edge is the desk's top edge. */
  scene: HTMLElement
  sleigh: HTMLElement
  /** Where he stands. */
  slot: HTMLElement
  desk: HTMLElement
  /** The line he wipes and writes. */
  motto: HTMLElement
}

export interface Ride {
  /** Flies out and back; `next` is called while he is out of sight. Without `next` he only arrives. */
  fly: (next?: () => void) => Promise<void>
  /** Raises his arm for a moment. */
  wave: () => void
  stop: () => void
}

/** The drawing is 112 high with the snow line at 104. */
const BELOW_SNOW = 8 / 112
const SINK = 3
/** The least height of his flight above the card. */
const SKIM = 22

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (t: number) => t * t * (3 - 2 * t)

export function startRide({ scene, sleigh, slot, desk, motto }: RideParts): Ride {
  let flying = false
  let stopped = false
  let frame = 0
  let waving = 0
  /** Left edge and height above the desk in pixels; face 1 looks right, -1 left. */
  const at = { x: 0, up: 0, tilt: 0, face: -1 }

  const draw = () => {
    sleigh.style.transform = `translate(${at.x.toFixed(1)}px, ${(-at.up).toFixed(1)}px) rotate(${at.tilt.toFixed(2)}deg) scaleX(${at.face.toFixed(3)})`
  }

  function standing() {
    const s = scene.getBoundingClientRect()
    const p = slot.getBoundingClientRect()
    const snow = snowNow()
    const deep = snow ? snow.depth(desk, p.left + p.width * 0.15, p.right - p.width * 0.15) - SINK : 0
    return { x: p.left - s.left, up: deep - sleigh.offsetHeight * BELOW_SNOW }
  }

  function park(now = false) {
    const to = standing()
    // The snow under him moves a little all the time; he follows only what can be seen.
    if (!now && Math.abs(to.x - at.x) < 0.6 && Math.abs(to.up - at.up) < 0.6) return
    Object.assign(at, to, { tilt: 0, face: -1 })
    draw()
  }

  /** Only the words to the left of the sleigh are shown. */
  function wipe() {
    const m = motto.getBoundingClientRect()
    const middle = scene.getBoundingClientRect().left + at.x + sleigh.offsetWidth / 2
    motto.style.clipPath = `inset(-20% ${clamp(m.right - middle, 0, m.width).toFixed(0)}px -20% -10%)`
  }

  function trail() {
    if (Math.random() > 0.55) return
    const b = sleigh.getBoundingClientRect()
    snowNow()?.dust(at.face > 0 ? b.left + 10 : b.right - 10, b.bottom - b.height * 0.2, at.face * -30)
  }

  function puff(...places: number[]) {
    const b = sleigh.getBoundingClientRect()
    for (const p of places) snowNow()?.burst(b.left + b.width * p, b.bottom - 9, 11, 140)
  }

  const nextFrame = () =>
    new Promise<number>((done) => {
      frame = requestAnimationFrame(done)
    })

  async function animate(ms: number, step: (k: number) => void) {
    const from = await nextFrame()
    for (let k = 0; k < 1 && !stopped; ) {
      k = clamp(((await nextFrame()) - from) / ms, 0, 1)
      step(k)
      draw()
    }
  }

  async function fly(next?: () => void) {
    if (flying || stopped) return
    if (!motionAllowed()) {
      next?.()
      requestAnimationFrame(() => snowNow()?.makeRoom())
      return
    }
    flying = true
    sleigh.dataset.flying = ''
    delete sleigh.dataset.wave
    const s = scene.getBoundingClientRect()
    const line = motto.getBoundingClientRect()
    const w = sleigh.offsetWidth
    // In front of the line, but never so low that he drives through the snowmen's bank.
    const high = Math.max(SKIM, s.bottom - (line.top + line.height / 2) - sleigh.offsetHeight * 0.52)
    const outside = -s.left - w - 30
    if (!next) {
      Object.assign(at, { x: outside, up: high, face: 1 })
      draw()
      wipe()
    } else {
      const start = { ...at }
      puff(0.5)
      await animate(clamp(s.width * 1.7, 1300, 2300), (k) => {
        const lift = 1 - (1 - clamp(k * 1.9, 0, 1)) ** 2
        at.x = lerp(start.x, outside, k * k * (1.6 - 0.6 * k))
        at.up = lerp(start.up, high, lift) + Math.sin(k * 7) * 5 * k
        at.tilt = (1 - clamp(k * 2.1, 0, 1)) * 13 * Math.min(1, k * 9)
        at.face = -1
        wipe()
        trail()
      })
      if (stopped) return
      next()
      // The new line is on the page (still hidden): snowmen roll out of its way while it is written.
      await nextFrame()
      snowNow()?.makeRoom()
    }
    const place = standing()
    const turnAt = place.x - Math.min(24, w * 0.12)
    await animate(clamp(s.width * 1.9, 1500, 2600), (k) => {
      at.x = lerp(outside, turnAt, 1 - (1 - k) ** 1.7)
      at.up = high + Math.sin(k * 8) * 5 * (1 - k)
      at.tilt = Math.cos(k * 8) * 2.2 * (1 - k)
      at.face = 1
      wipe()
      trail()
    })
    motto.style.clipPath = ''
    await animate(900, (k) => {
      const turn = clamp(k / 0.42, 0, 1)
      const fall = clamp((k - 0.18) / 0.82, 0, 1)
      at.x = lerp(turnAt, place.x, smooth(k)) + Math.sin(k * Math.PI) * 10
      at.up = lerp(high, place.up, smooth(fall)) + Math.sin(turn * Math.PI) * 8
      at.tilt = Math.sin(fall * Math.PI) * -7
      at.face = Math.cos(turn * Math.PI) || 0.02
    })
    if (stopped) return
    puff(0.3, 0.75)
    // Two pictures later, so a slow screen shows him landed before small moves become gliding ones.
    await nextFrame()
    await nextFrame()
    delete sleigh.dataset.flying
    flying = false
    wave()
  }

  function wave() {
    sleigh.dataset.wave = ''
    window.clearTimeout(waving)
    waving = window.setTimeout(() => delete sleigh.dataset.wave, 2400)
  }

  const onResize = () => {
    if (!flying) park()
  }
  window.addEventListener('resize', onResize)
  const following = window.setInterval(onResize, 400)
  park(true)

  return {
    fly,
    wave,
    stop() {
      stopped = true
      cancelAnimationFrame(frame)
      window.clearTimeout(waving)
      window.clearInterval(following)
      window.removeEventListener('resize', onResize)
      motto.style.clipPath = ''
    },
  }
}
