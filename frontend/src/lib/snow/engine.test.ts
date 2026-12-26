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
  snow = startSnow({ air: document.createElement('canvas'), land: document.createElement('canvas') })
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

describe('building a snowman', () => {
  it('has a bank deep enough on the card, for snowmen and for Santa', () => {
    const bank = document.querySelector('[data-snow-yard]') as Element
    expect(snow.depth(bank, 450, 650)).toBeGreaterThan(4)
    expect(snow.depth(document.createElement('div'), 0, 10)).toBe(0)
  })

  it('keeps a ball that is let go gently, and makes a snowman of a second one put on top', () => {
    carry([600, BANK - 8], [550, BANK - 60])
    expect(played).toEqual(['ball'])
    carry([650, BANK - 8], [550, BANK - 75])
    expect(played).toEqual(['ball', 'snowman'])
    // Pressing the snowman nudges it; it does not pick up new snow.
    pointer('pointerdown', 550, BANK - 40)
    expect(played).toEqual(['ball', 'snowman', 'poke'])
  })

  it('breaks a ball that is thrown', () => {
    carry([600, BANK - 8], [450, BANK - 140], { fast: true })
    expect(played).toEqual([])
  })

  it('rolls a ball that lands under the words to where it hides nothing', () => {
    carry([600, BANK - 8], [360, BANK - 60])
    wait(3000)
    expect(played).toEqual(['ball'])
    // It is not under the words any more, but beside them: there the second ball finishes it.
    carry([650, BANK - 8], [430, BANK - 75])
    expect(played).toEqual(['ball', 'snowman'])
  })

  it('needs two taps where there is no mouse', () => {
    tap(550, BANK - 30)
    expect(played).toEqual(['ball'])
    tap(500, BANK - 30)
    expect(played).toEqual(['ball', 'snowman'])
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
    carry([600, BANK - 8], [550, BANK - 60])
    const old = document.querySelector('[data-snow-yard]') as HTMLElement
    old.remove()
    wait(1000)
    // Home again: a new card at the same place.
    const again = block('data-snow-yard', 100, BANK, 800, 200)
    again.className = 'card'
    again.style.backgroundColor = 'rgb(255, 255, 255)'
    wait(2500)
    carry([650, BANK - 8], [550, BANK - 75])
    expect(played).toEqual(['ball', 'snowman'])
  })

  it('melts a lone ball after two minutes, so the next one starts again', () => {
    carry([600, BANK - 8], [550, BANK - 60])
    wait(140_000)
    carry([650, BANK - 8], [550, BANK - 75])
    expect(played).toEqual(['ball', 'ball'])
  })

  it('stops for good: nothing answers the pointer afterwards', () => {
    snow.stop()
    carry([600, BANK - 8], [550, BANK - 60])
    tap(550, BANK - 30)
    expect(played).toEqual([])
    expect(document.documentElement.hasAttribute('data-snow-grab')).toBe(false)
  })
})
