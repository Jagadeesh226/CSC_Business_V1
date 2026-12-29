import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startSnow, type SnowHandle } from './engine'
import { SNOW_PLAY } from './handle'

/*
 * The real snow on a page of 1000 by 700 with one deep bank (a card at y 300, from x 100 to 900),
 * words over its left half and Santa over its right end. Only the drawing is left out.
 */
const BANK = 300
const rect = (x: number, y: number, w: number, h: number) => () => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => ({}) })
const nothingDrawn = new Proxy({} as Record<string, unknown>, {
  get: (kept, key) => (key in kept ? kept[key as string] : key === 'createLinearGradient' || key === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
  set: (kept, key, value) => ((kept[key as string] = value), true),
})

let snow: SnowHandle
let played: string[]
let pretend: { mockRestore: () => void }[]
const onPlay = (e: Event) => played.push((e as CustomEvent<string>).detail)

function block(attribute: string, x: number, y: number, w: number, h: number) {
  const el = document.createElement('div')
  el.setAttribute(attribute, '')
  el.getBoundingClientRect = rect(x, y, w, h)
  document.body.append(el)
  return el
}
function pointer(type: string, x: number, y: number, how: PointerEventInit = {}, target: Element = document.body) {
  target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', ...how }))
}
const wait = (ms: number) => vi.advanceTimersByTime(ms)
/** Picks snow up at one place, carries it to another and lets it go there after holding still. */
function carry(from: [number, number], to: [number, number], { fast = false } = {}) {
  pointer('pointermove', ...from)
  wait(300)
  pointer('pointermove', ...from)
  pointer('pointerdown', ...from)
  for (let i = 1; i <= 10; i++) {
    wait(fast ? 16 : 40)
    pointer('pointermove', from[0] + ((to[0] - from[0]) * i) / 10, from[1] + ((to[1] - from[1]) * i) / 10)
  }
  if (!fast) wait(200)
  pointer('pointerup', ...to)
  wait(900)
}
const tap = (x: number, y: number) => {
  pointer('pointerdown', x, y, { pointerType: 'touch' })
  document.body.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }))
  wait(900)
}

/** The same drifts and flakes in every run. */
function sameSnow(seed: number) {
  let s = seed
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'Date'] })
  pretend = [
    vi.spyOn(Math, 'random').mockImplementation(sameSnow(26)),
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(nothingDrawn as never),
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1000),
  ]
  vi.stubGlobal('innerHeight', 700)
  const bank = block('data-snow-yard', 100, BANK, 800, 200)
  bank.className = 'card'
  bank.style.backgroundColor = 'rgb(255, 255, 255)'
  block('data-snow-clear', 100, 240, 300, 50)
  block('data-snow-clear', 700, 200, 190, 100)
  played = []
  document.documentElement.addEventListener(SNOW_PLAY, onPlay)
  snow = startSnow({ sky: document.createElement('canvas'), air: document.createElement('canvas'), land: document.createElement('canvas') })
  wait(2500) // the first snow has gathered
})
afterEach(() => {
  snow.stop()
  document.documentElement.removeEventListener(SNOW_PLAY, onPlay)
  document.body.replaceChildren()
  vi.useRealTimers()
  pretend.forEach((p) => p.mockRestore())
  vi.unstubAllGlobals()
})

/** Low enough that the ball rests on the snow, and high enough to fall. */
const DOWN = BANK - 12
const UP = BANK - 100
const ON_TOP = BANK - 55
const snowman = () => {
  carry([600, BANK - 8], [550, DOWN])
  carry([650, BANK - 8], [550, ON_TOP])
  expect(played).toEqual(['ball', 'snowman'])
}

describe('building a snowman', () => {
  it('keeps a ball that is set down on the snow, and makes a snowman of a second one put on top', () => {
    snowman()
    // Pressing the snowman nudges it; it does not pick up new snow.
    pointer('pointerdown', 550, BANK - 40)
    expect(played).toEqual(['ball', 'snowman', 'poke'])
  })

  it('bursts a ball that is dropped from above the snow, and one that is thrown', () => {
    carry([600, BANK - 8], [500, UP])
    expect(played).toEqual(['burst'])
    carry([600, BANK - 8], [450, BANK - 140], { fast: true })
    expect(played).toEqual(['burst', 'burst'])
  })

  it('breaks the snowman when a third ball is put on it, or falls on it', () => {
    snowman()
    carry([650, BANK - 8], [550, UP])
    expect(played).toEqual(['ball', 'snowman', 'break'])
    // Nothing is left of it: the next ball is a first one again.
    played.length = 0
    snowman()
    carry([650, BANK - 8], [550, BANK - 190])
    expect(played).toEqual(['ball', 'snowman', 'break'])
  })

  it('rolls a ball that is set down beside the words to where it hides nothing', () => {
    carry([600, BANK - 8], [380, DOWN])
    wait(3000)
    // It lies to the right of the words now: there the second ball finishes it.
    carry([650, BANK - 8], [430, ON_TOP])
    expect(played).toEqual(['ball', 'snowman'])
  })

  it('needs two taps where there is no mouse, and a tap on the snowman breaks it', () => {
    tap(550, BANK - 30)
    expect(played).toEqual(['ball'])
    tap(500, BANK - 30)
    expect(played).toEqual(['ball', 'snowman'])
    tap(550, BANK - 40)
    expect(played).toEqual(['ball', 'snowman', 'break'])
  })

  it('leaves taps on buttons and links alone', () => {
    const button = document.createElement('button')
    document.body.append(button)
    pointer('pointerdown', 550, BANK - 30, { pointerType: 'touch' }, button)
    button.dispatchEvent(new MouseEvent('click', { clientX: 550, clientY: BANK - 30, bubbles: true }))
    pointer('pointerdown', 550, BANK - 8, {}, button)
    pointer('pointerup', 550, BANK - 60, {}, button)
    wait(900)
    expect(played).toEqual([])
  })

  it('waits on Home while another page is open', () => {
    carry([600, BANK - 8], [550, DOWN])
    const old = document.querySelector('[data-snow-yard]') as HTMLElement
    old.remove()
    wait(1000)
    // Home again: a new card at the same place.
    const again = block('data-snow-yard', 100, BANK, 800, 200)
    again.className = 'card'
    again.style.backgroundColor = 'rgb(255, 255, 255)'
    wait(2500)
    carry([650, BANK - 8], [550, ON_TOP])
    expect(played).toEqual(['ball', 'snowman'])
  })

  it('takes the snow of a card away with the card, before the next page has any', () => {
    // The lying snow is drawn on the taller canvas, always after wiping it.
    let lying = false
    let shapes = 0
    const watched = nothingDrawn as { clearRect?: unknown; fill?: unknown }
    watched.clearRect = (_x: number, _y: number, _w: number, h: number) => {
      lying = h > 700
      if (lying) shapes = 0
    }
    watched.fill = () => lying && shapes++
    try {
      wait(400)
      expect(shapes).toBeGreaterThan(0)
      document.querySelector('[data-snow-yard]')?.remove()
      wait(220)
      expect(shapes).toBe(0)
    } finally {
      delete watched.clearRect
      delete watched.fill
    }
  })

  it('moves with a card at once when the page changes, so it never lies over the card’s words', async () => {
    const bank = document.querySelector('[data-snow-yard]') as HTMLElement
    let wiped = 0
    const watched = nothingDrawn as { clearRect?: unknown }
    watched.clearRect = (_x: number, _y: number, _w: number, h: number) => h > 700 && wiped++
    try {
      // Whenever it happens between two looks at the page.
      for (const [i, moment] of [0, 45, 90, 135].entries()) {
        wait(500 + moment)
        bank.getBoundingClientRect = rect(100, BANK - 40 * (i + 1), 800, 200)
        bank.append(document.createElement('p'))
        await Promise.resolve()
        wiped = 0
        wait(50)
        expect(wiped, `a change after ${moment} ms`).toBeGreaterThan(0)
      }
    } finally {
      delete watched.clearRect
    }
  })

  it('stops for good: nothing answers the pointer afterwards', () => {
    snow.stop()
    carry([600, BANK - 8], [550, DOWN])
    tap(550, BANK - 30)
    expect(played).toEqual([])
    expect(document.documentElement.hasAttribute('data-snow-grab')).toBe(false)
  })
})

describe('falling snow', () => {
  it('is never drawn over a card, nor over words that stand on the page itself', () => {
    snow.stop()
    const main = document.createElement('main')
    main.textContent = 'Reports & Exports'
    document.body.append(main)
    // Only the drawing is left out, so the places it would draw at can be read.
    const kept = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
    Range.prototype.getBoundingClientRect = rect(400, 100, 250, 40)
    const watched = nothingDrawn as { setTransform?: unknown; drawImage?: unknown }
    let at = [0, 0]
    const drawn: { x: number; y: number }[] = []
    watched.setTransform = (_a: number, _b: number, _c: number, _d: number, x: number, y: number) => (at = [x, y])
    watched.drawImage = (_img: unknown, x: number, y: number, w: number, h: number) => w === h && w < 40 && drawn.push({ x: at[0] + x + w / 2, y: at[1] + y + h / 2 })
    try {
      snow = startSnow({ sky: document.createElement('canvas'), air: document.createElement('canvas'), land: document.createElement('canvas') })
      wait(14_000)
      const inside = (l: number, t: number, r: number, b: number) => drawn.filter((f) => f.x > l && f.x < r && f.y > t && f.y < b).length
      expect(inside(0, 0, 1000, 700)).toBeGreaterThan(5000)
      expect(inside(400, 100, 650, 140)).toBe(0)
      // Up to half a flake may still show at the edge of the card, where the card hides the rest.
      expect(inside(112, BANK + 12, 888, BANK + 188)).toBe(0)
      // Beside and under the card it does fall.
      expect(inside(0, BANK, 100, 700)).toBeGreaterThan(50)
      expect(inside(400, 0, 650, 80)).toBeGreaterThan(50)
    } finally {
      delete watched.setTransform
      delete watched.drawImage
      if (kept) Object.defineProperty(Range.prototype, 'getBoundingClientRect', kept)
      else delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect
    }
  })
})

describe('melting', () => {
  it('melts the snow on a card down and lets it gather again, but never leaves Santa’s bank bare', () => {
    const bank = document.querySelector('[data-snow-yard]') as Element
    const seen: number[] = []
    for (let i = 0; i < 25; i++) {
      wait(4000)
      seen.push(snow.depth(bank, 420, 680))
    }
    const most = Math.max(...seen)
    const least = Math.min(...seen)
    expect(least).toBeLessThan(most * 0.65)
    expect(least).toBeGreaterThan(2)
    // It has come back after the lowest point.
    expect(Math.max(...seen.slice(seen.indexOf(least)))).toBeGreaterThan(least * 1.3)
    expect(snow.depth(document.createElement('div'), 0, 10)).toBe(0)
  })

  it('melts a ball that is left alone within a minute, and not at once', () => {
    carry([600, BANK - 8], [550, DOWN])
    wait(20_000)
    expect(played).toEqual(['ball'])
    wait(28_000)
    expect(played).toEqual(['ball', 'melted'])
  })

  it('melts a snowman in about two minutes', () => {
    snowman()
    wait(80_000)
    expect(played).toEqual(['ball', 'snowman'])
    wait(45_000)
    expect(played).toEqual(['ball', 'snowman', 'melted'])
  })

  it('still finishes a snowman on a ball that has begun to melt', () => {
    carry([600, BANK - 8], [550, DOWN])
    wait(30_000)
    carry([650, BANK - 8], [550, ON_TOP + 10])
    expect(played).toEqual(['ball', 'snowman'])
    wait(60_000)
    expect(played).toEqual(['ball', 'snowman'])
  })
})
