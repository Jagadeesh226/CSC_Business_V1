/**
 * The winter snow: flakes fall, settle on the cards and the bottom of the window,
 * and answer the pointer. Nothing of it takes a click:
 *  - sky:  a canvas fixed to the window, behind the whole page; flakes, loose snow, drops and the bottom drift.
 *          Every box hides them, and they keep clear of words that stand outside a box.
 *  - caps: the snow lying on a card or on New Job, a small canvas for each. It is fastened to the page beside
 *          its block (or in the holder of a block that stays put while the page scrolls), so the browser moves
 *          the two together and scrolling never has to move or redraw any snow.
 *  - air:  a canvas fixed to the window, in front; only the snowball in someone's hand.
 * A ball set down on a deep bank stays there, and a second one on top makes a snowman; a dropped ball
 * bursts, and a third one breaks the snowman. All of it melts: drops run down beside the cards.
 */
import { finishedSizes, goesOnTop, isSetDown, nearestFree, tallOf } from './figure'
import { SNOW_PLAY, type SnowPlay } from './handle'
import { age, deposit, heightAt, makeHeap, resized, scoop, settle, thaw, type Heap } from './heap'
import { paintBall, paintDrop, paintFigure } from './paint'

export interface SnowCanvases {
  sky: HTMLCanvasElement
  air: HTMLCanvasElement
  /** As large as the page; the caps of the cards are put into it. */
  land: HTMLElement
}

/** Blocks with a visible top edge that snow can lie on. */
const LEDGES =
  '.card, .tile, .today-strip, .table-wrap, .facts, .dept-card, .notification-list > li, .apply-box, .preview-frame, .receipt-frame, .pick-row, .empty, tbody tr'
const NEW_JOB = '.nav-new-job-link'
/** An empty holder inside a block that does not scroll with the page: the snow on what is in there goes into it. */
const HOLD = ':scope > .snow-hold'
/** Where to look for words that stand on the page itself, outside every box. */
const PAGE = '#main, main'
/** Looking through a very long page stops here; it is repeated a few times a second. */
const MAX_LOOKS = 500
/** Flakes are gone this close to a word, and whole again this far from it. */
const WORD_GONE = 3
const WORD_CLEAR = 20
/** Snow under these stays put: they are used for work, not play. */
const CONTROLS =
  'a, button, input, select, textarea, label, summary, option, tr, video, iframe, [role="button"], [role="tab"], [role="option"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])'
/** Open menus and lists: no snow is drawn over them. */
const MENUS = '.menu-list, .nav-more-list, [role="listbox"], details[open] > .help-body'
/** Santa and his like may have snow behind them. */
const DECORATION = '[aria-hidden="true"]'
/** While one of these is open the snow holds still behind it. */
const COVERS = '.dialog-backdrop, .palette-backdrop'

const GRAVITY = 1150
/** Blocks this far outside the window have their snow already, so it is there when they scroll in. */
const AHEAD = 480
/** Room round the snow for its soft edge, and above a bank for snowmen, one that is just falling into place included. */
const CAP_EDGE = 6
const CAP_YARD = { side: 44, up: 200 }
const MAX_LOOSE = 320
const BALL_MIN = 9
const BALL_MAX = 27
/** A ball made where a snowman can stand starts bigger, so it never has to be rolled far. */
const BALL_START = 14
/** Blocks whose top edge is a deep bank. */
const YARD = '[data-snow-yard]'
/** Words and the sleigh: a snowman does not stand in front of these. */
const KEEP_CLEAR = '[data-snow-clear]'
const YARD_DEPTH = 22
const MAX_FIGURES = 6
/** Seconds until a lone ball and a snowman begin to melt, and how long that takes. */
const BALL_LASTS = 25
const BALL_MELTS = 20
const SNOWMAN_LASTS = 75
const SNOWMAN_MELTS = 45
/** Melted this far, a ball can still get a head or be picked up again. */
const TOO_SOFT = 0.6
/** What the thaw leaves on a card, and on the bank Santa stands on. */
const THAW_CARD = 0.15
const THAW_YARD = 0.35
const MAX_DROPS = 60
/** Drops a second from the two ends of a card. */
const DROPS = 0.5

interface Flake {
  x: number
  y: number
  vx: number
  vy: number
  /** 0 far away and small, 1 close and large. */
  near: number
  size: number
  sway: number
  swaySpeed: number
  turn: number
  spin: number
  crystal: boolean
}

interface Loose {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  life: number
}

interface Ball {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  turn: number
  held: boolean
  /** Made by a tap: it stays whole where it lands. */
  soft: boolean
}

/** A snowball that was put down, and the smaller one on top of it: together they are a snowman. */
interface Figure {
  l: Ledge
  /** From the ledge's left end. */
  x: number
  /** Where it rolls to, clear of the words and of the sleigh. */
  goX: number
  /** How deep the snow under it is, followed smoothly. */
  sit: number
  r: number
  turn: number
  /** The head's size; 0 while it is only a ball. */
  head: number
  /** How far the head still has to fall into place. */
  drop: { x: number; y: number }
  /** When it became a snowman. */
  made: number
  born: number
  lean: number
  leanSpeed: number
  /** 0 to 1 while it melts away. */
  melted: number
}

/** Meltwater: it hangs from the edge while it grows, then falls. */
interface Drop {
  x: number
  y: number
  vy: number
  size: number
  hang: number
  /** Seconds since it let go. */
  life: number
}

/** The picture of the snow on one block. */
interface Cap {
  el: HTMLCanvasElement
  c: CanvasRenderingContext2D
  /** Where it is put, in its holder. */
  left: number
  top: number
  /** From its own corner to the left end of the block's top edge. */
  dx: number
  dy: number
  dirty: boolean
  drawnAt: number
}

interface Ledge {
  /** A bank deep enough to build a snowman on. */
  yard: boolean
  el: Element | null
  /** What its cap is fastened to, and the cap while the block is on or near the screen. */
  home: Element | null
  cap: Cap | null
  /** Page ledges are in page coordinates; the others are in window coordinates. */
  onPage: boolean
  x: number
  y: number
  w: number
  /** Height of the block under the edge: it hides the snow behind it. */
  tall: number
  radius: number
  max: number
  heap: Heap
  /** 0 to 1 while a new ledge gathers its first snow. */
  grow: number
  /** Where in its round of melting it is. */
  round: number
}

interface Box {
  x: number
  y: number
  r: number
  b: number
}

interface Ink {
  flake: HTMLCanvasElement
  crystal: HTMLCanvasElement
  loose: string
  /** A larger piece of a broken ball. */
  piece: HTMLCanvasElement
  water: string
  top: string
  bottom: string
  shade: string
}

const rand = (a: number, b: number) => a + Math.random() * (b - a)
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

function sprite(px: number, draw: (c: CanvasRenderingContext2D, half: number) => void): HTMLCanvasElement {
  const el = document.createElement('canvas')
  el.width = el.height = px
  const c = el.getContext('2d')
  if (c) {
    c.translate(px / 2, px / 2)
    draw(c, px / 2)
  }
  return el
}

/** A soft round flake. */
const softFlake = (rgb: string) =>
  sprite(48, (c, r) => {
    const g = c.createRadialGradient(0, 0, 0, 0, 0, r)
    g.addColorStop(0, `rgba(${rgb}, 1)`)
    g.addColorStop(0.45, `rgba(${rgb}, 0.85)`)
    g.addColorStop(1, `rgba(${rgb}, 0)`)
    c.fillStyle = g
    c.fillRect(-r, -r, r * 2, r * 2)
  })

/** A six-armed crystal with two pairs of branches on each arm. */
const crystalFlake = (rgb: string) =>
  sprite(96, (c, r) => {
    c.strokeStyle = `rgba(${rgb}, 0.95)`
    c.lineCap = 'round'
    c.lineWidth = 6
    for (let arm = 0; arm < 6; arm++) {
      c.beginPath()
      c.moveTo(0, 0)
      c.lineTo(0, -r * 0.86)
      for (const [at, len] of [
        [0.42, 0.26],
        [0.66, 0.18],
      ]) {
        c.moveTo(-r * len, -r * (at + len * 0.75))
        c.lineTo(0, -r * at)
        c.lineTo(r * len, -r * (at + len * 0.75))
      }
      c.stroke()
      c.rotate(Math.PI / 3)
    }
  })

const piece = () =>
  sprite(40, (c, r) => {
    const g = c.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.1, 0, 0, r * 0.95)
    g.addColorStop(0, '#ffffff')
    g.addColorStop(0.55, '#eaf2f7')
    g.addColorStop(1, '#a9c3d6')
    c.fillStyle = g
    c.beginPath()
    c.arc(0, 0, r * 0.95, 0, 6.29)
    c.fill()
  })

/** White on the dark theme; an icy blue on the light page, where white would vanish. */
function makeInk(dark: boolean): Ink {
  const colour = dark ? '255, 255, 255' : '139, 172, 199'
  return {
    flake: softFlake(colour),
    crystal: crystalFlake(colour),
    loose: dark ? '#eaf2f6' : '#a9c3d8',
    piece: piece(),
    water: dark ? '#b9dcf0' : '#5f97bf',
    top: dark ? '#f3f8fa' : '#ffffff',
    bottom: dark ? '#a9bfcb' : '#d0dfea',
    shade: dark ? 'rgba(0, 0, 0, 0.35)' : 'rgba(84, 122, 156, 0.5)',
  }
}

/** Nothing behind this can be seen. */
const isSolid = (style: CSSStyleDeclaration) => {
  const c = style.backgroundColor
  return c !== '' && c !== 'transparent' && !/^rgba\(.*,\s*0?(\.\d+)?\)$/.test(c) && !/\/\s*0?(\.\d+)?\)$/.test(c)
}

/** The words, icons and pictures under an element that stand outside every box, in page coordinates. */
function wordsIn(top: Element): Box[] {
  const found: Box[] = []
  const range = document.createRange()
  let looks = 0
  const add = (b: DOMRect) => {
    if (b.width > 1 && b.height > 1) found.push({ x: b.left, r: b.right, y: b.top + window.scrollY, b: b.bottom + window.scrollY })
  }
  const look = (el: Element) => {
    for (const node of el.childNodes) {
      if (++looks > MAX_LOOKS) return
      if (node instanceof Text) {
        if (!node.data.trim()) continue
        range.selectNodeContents(node)
        // The words themselves: their block is often as wide as the page.
        add(range.getBoundingClientRect())
      } else if (node instanceof HTMLElement) {
        if (!node.matches(DECORATION) && !isSolid(getComputedStyle(node))) look(node)
      } else if (node instanceof Element) add(node.getBoundingClientRect())
    }
  }
  look(top)
  return found
}

/** Free space above a block, so snow never lies over the words before it. */
function headroom(el: Element, top: number): number {
  let node: Element | null = el
  while (node && node.id !== 'main' && node !== document.body) {
    let before = node.previousElementSibling
    while (before) {
      const b = before.getBoundingClientRect()
      if (b.height > 1 && b.width > 1 && b.bottom <= top + 2) return top - b.bottom
      before = before.previousElementSibling
    }
    node = node.parentElement
  }
  return 24
}

export interface SnowHandle {
  stop: () => void
  /** Depth of the snow on a block's top edge, averaged between two window positions. */
  depth: (el: Element, from: number, to: number) => number
  burst: (x: number, y: number, count: number, force: number) => void
  dust: (x: number, y: number, vx: number) => void
  /** Asks the snowmen to stand clear of the words again, after these have changed. */
  makeRoom: () => void
}

export function startSnow({ sky, air, land }: SnowCanvases): SnowHandle {
  const skyCtx = sky.getContext('2d')
  const airCtx = air.getContext('2d')
  if (!skyCtx || !airCtx) return { stop: () => {}, depth: () => 0, burst: () => {}, dust: () => {}, makeRoom: () => {} }
  const root = document.documentElement

  let dark = root.dataset.theme === 'dark'
  let ink = makeInk(dark)
  let W = 0
  let H = 0
  let scale = 1
  let quality = 1
  // The bottom drift is kept as a picture and only redrawn when it changes.
  const pile = document.createElement('canvas')
  const pileCtx = pile.getContext('2d')
  let pileDirty = true
  let pileDrawnAt = 0
  let airUsed = false
  /** While someone plays, lying snow is redrawn often; otherwise a few times a second is enough. */
  let livelyUntil = 0
  let barBottom = 0

  const flakes: Flake[] = []
  const loose: Loose[] = []
  const drops: Drop[] = []
  let ball: Ball | null = null
  const figures: Figure[] = []
  let ledges: Ledge[] = []
  const known = new WeakMap<Element, Ledge>()
  let floor: Ledge | null = null
  let words: Box[] = []

  const pointer = { x: -999, y: -999, vx: 0, vy: 0, at: 0, inside: false }
  let scrollY = window.scrollY
  let scannedY = scrollY
  let time = 0
  let agedAt = 0

  // ---- sizes ----------------------------------------------------------------

  const fallSpeed = (near: number) => 40 + near * 62

  function newFlake(anywhere: boolean): Flake {
    const near = Math.random() ** 1.6
    const crystal = near > 0.42 && Math.random() < 0.3
    return {
      x: rand(-40, W + 40),
      // The first flakes start above and in the upper part of the window, so the snow comes down from the top.
      y: anywhere ? rand(-H * 0.6, H * 0.6) : rand(-60, -8),
      vx: 0,
      vy: fallSpeed(near),
      near,
      size: crystal ? rand(9, 13) + near * near * 9 : 3 + near * 6,
      sway: rand(0, 6.28),
      swaySpeed: rand(0.5, 1.3),
      turn: rand(0, 6.28),
      spin: rand(-0.7, 0.7),
      crystal,
    }
  }

  function fillFlakes() {
    const want = Math.round(clamp((W * H) / 5400, 46, 270) * quality)
    while (flakes.length < want) flakes.push(newFlake(true))
    flakes.length = want
  }

  function resize() {
    W = root.clientWidth
    H = window.innerHeight
    scale = Math.min(window.devicePixelRatio || 1, quality < 1 ? 1 : 2)
    for (const el of [sky, air]) {
      el.width = Math.round(W * scale)
      el.height = Math.round(H * scale)
      el.style.width = `${W}px`
      el.style.height = `${H}px`
    }
    fillFlakes()
    pileDirty = true
    pileDrawnAt = 0
    scan()
    makeRoom()
  }

  // ---- ledges ---------------------------------------------------------------

  /** The holder of a block that stays put (or moves by itself) while the page scrolls; otherwise the page. */
  function homeOf(el: Element): Element {
    for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
      const hold = up.querySelector(HOLD)
      if (hold) return hold
    }
    return land
  }

  /** Puts the cap of a block where the block is. Only a block that moved within the page, or changed its size, needs anything. */
  function fasten(l: Ledge, block: DOMRect, rectOf: (el: Element) => DOMRect) {
    if (!l.home) return
    if (!l.cap) {
      const el = document.createElement('canvas')
      const c = el.getContext('2d')
      if (!c) return
      el.className = 'snow-cap'
      l.cap = { el, c, left: NaN, top: NaN, dx: 0, dy: 0, dirty: true, drawnAt: 0 }
      l.home.append(el)
    }
    const { cap } = l
    const home = rectOf(l.home)
    const side = l.yard ? CAP_YARD.side : CAP_EDGE
    const up = l.yard ? CAP_YARD.up : Math.ceil(l.max) + CAP_EDGE + 2
    const x = block.left - home.left
    const y = block.top - home.top
    const left = Math.floor(x) - side
    const top = Math.floor(y) - up
    if (cap.left !== left) cap.el.style.left = `${(cap.left = left)}px`
    if (cap.top !== top) cap.el.style.top = `${(cap.top = top)}px`
    const w = Math.ceil(l.w) + side * 2 + 1
    const h = up + Math.ceil(l.radius) + CAP_EDGE + 1
    const px = Math.round(w * scale)
    const py = Math.round(h * scale)
    const same = cap.el.width === px && cap.el.height === py && Math.abs(cap.dx - (x - left)) < 0.05 && Math.abs(cap.dy - (y - top)) < 0.05
    if (same) return
    cap.dx = x - left
    cap.dy = y - top
    if (cap.el.width !== px || cap.el.height !== py) {
      cap.el.width = px
      cap.el.height = py
      cap.el.style.width = `${w}px`
      cap.el.style.height = `${h}px`
    }
    cap.dirty = true
    cap.drawnAt = 0 // in this same frame: a new size has wiped it
  }

  function dropCap(l: Ledge) {
    l.cap?.el.remove()
    l.cap = null
  }

  function place(el: Element | null, onPage: boolean, x: number, y: number, w: number, tall: number, radius: number, max: () => number, fill: number): Ledge {
    let l = el ? known.get(el) : floor
    const taper = el ? radius + 6 : 0
    if (!l) {
      const m = max()
      l = { yard: !!el?.matches(YARD), el, home: null, cap: null, onPage, x, y, w, tall, radius, max: m, heap: makeHeap(w, m, taper, fill), grow: 0, round: Math.random() * 0.4 }
      if (el) known.set(el, l)
      return l
    }
    if (Math.abs(l.w - w) > 1) {
      l.max = max()
      l.heap = resized(l.heap, w, l.max, taper)
      for (const f of figures) if (f.l === l) f.x = f.goX = f.x * (w / l.w)
      touched(l)
    }
    l.x = x
    l.y = y
    l.w = w
    l.tall = tall
    l.radius = radius
    return l
  }

  /** Finds the edges on screen now. Cheap enough to repeat a few times a second. */
  function scan() {
    const next: Ledge[] = []
    const phoneBar = document.querySelector('.bottom-nav:not([hidden])')?.getBoundingClientRect()
    const header = document.querySelector('.header')?.getBoundingClientRect()
    barBottom = header ? header.bottom : 0
    const cardsForRows = W < 1024
    scannedY = window.scrollY
    const blocks: [Ledge, DOMRect][] = []
    const add = (l: Ledge, b: DOMRect) => {
      blocks.push([l, b])
      next.push(l)
    }
    for (const el of document.querySelectorAll(LEDGES)) {
      const row = el.tagName === 'TR'
      if (row && !cardsForRows) continue
      const b = el.getBoundingClientRect()
      if (b.width < 56 || b.height < 24 || b.bottom < -AHEAD || b.top > H + AHEAD) continue
      // Only the outer block of a nest, and nothing inside a dialog.
      const outer = el.parentElement?.closest(row ? '.card, .dialog' : `.card, .dialog, .facts, .table-wrap, .today-strip, .dept-card`)
      if (outer) continue
      const style = getComputedStyle(el)
      if (row && style.display === 'table-row') continue
      if (style.backgroundColor === 'rgba(0, 0, 0, 0)' || style.visibility === 'hidden') continue
      const radius = Math.min(parseFloat(style.borderTopLeftRadius) || 0, b.height / 2)
      const yard = el.matches(YARD)
      add(
        place(el, true, b.left + window.scrollX, b.top + window.scrollY, b.width, b.height, radius, () => (yard ? (W < 768 ? 16 : YARD_DEPTH) : clamp(headroom(el, b.top) * 0.7, 3, 11)), yard ? 0.9 : 0.62),
        b,
      )
    }
    const pill = document.querySelector(NEW_JOB)
    const p = pill?.getBoundingClientRect()
    if (pill && p && p.width > 40 && p.bottom > 0) {
      const radius = Math.min(parseFloat(getComputedStyle(pill).borderTopLeftRadius) || 0, p.height / 2)
      add(place(pill, false, p.left, p.top, p.width, p.height, radius, () => 5, 0.8), p)
    }

    const base = phoneBar && phoneBar.height > 0 ? phoneBar.top : H
    const deep = W < 768 ? 15 : clamp(H * 0.036, 20, 32)
    floor = place(null, false, 0, base, W, 0, 0, () => deep, 0.5)
    next.push(floor)
    const page = document.querySelector(PAGE)
    words = page ? wordsIn(page).filter((w) => w.b > scannedY - AHEAD && w.y < scannedY + H + AHEAD) : []
    // Everything has been measured: from here on the page is only written to.
    const homes = new Map<Element, DOMRect>()
    const rectOf = (home: Element) => {
      let at = homes.get(home)
      if (!at) homes.set(home, (at = home.getBoundingClientRect()))
      return at
    }
    for (const [l] of blocks) {
      if (l.el && !l.home?.isConnected) {
        dropCap(l)
        l.home = homeOf(l.el)
      }
      if (l.home) rectOf(l.home)
    }
    for (const l of ledges) if (!next.includes(l)) dropCap(l)
    ledges = next
    for (const [l, b] of blocks) fasten(l, b, rectOf)
  }

  /** The window position of a ledge's top edge at x, following its rounded corners. */
  function edgeY(l: Ledge, x: number): number {
    const y = l.onPage ? l.y - scrollY : l.y
    const d = Math.min(x - l.x, l.x + l.w - x)
    if (d >= l.radius || l.radius === 0) return y
    const k = l.radius - Math.max(0, d)
    return y + l.radius - Math.sqrt(l.radius * l.radius - k * k)
  }
  const depthAt = (l: Ledge, x: number) => heightAt(l.heap, x - l.x) * l.grow
  /** Cards slide under the tab row; their snow must not be reachable there. */
  const hidden = (l: Ledge, y: number) => l.onPage && y < stickyBottom()
  let stickyAt = 0
  let stickyY = 0
  function stickyBottom(): number {
    if (time !== stickyAt) {
      stickyAt = time
      stickyY = document.querySelector('.nav')?.getBoundingClientRect().bottom ?? barBottom
    }
    return stickyY
  }

  function touched(l: Ledge) {
    if (l === floor) pileDirty = true
    else if (l.cap) l.cap.dirty = true
  }

  // ---- loose snow and the snowball ------------------------------------------

  function throwLoose(x: number, y: number, vx: number, vy: number, size: number) {
    if (loose.length >= MAX_LOOSE) return
    loose.push({ x, y, vx, vy, size, life: 0 })
  }

  function burst(x: number, y: number, count: number, force: number, vx = 0, vy = 0) {
    livelyUntil = performance.now() + 1500
    for (let i = 0; i < count; i++) {
      const a = rand(0, 6.28)
      const f = force * Math.sqrt(Math.random())
      throwLoose(x, y, Math.cos(a) * f + vx, Math.sin(a) * f - force * 0.35 + vy, rand(1.6, 4.4))
    }
  }

  /** The larger pieces of a ball that breaks. */
  function pieces(x: number, y: number, r: number, count: number, vx: number) {
    for (let i = 0; i < count; i++) throwLoose(x + rand(-r, r) * 0.6, y + rand(-r, r) * 0.6, rand(-230, 230) + vx, rand(-330, -60), rand(r * 0.35, r * 0.7))
  }

  /** Snow melts all the time: drops grow at the ends of the snowy edges and fall. */
  function moveDrops(dt: number, scrolled: number) {
    for (const l of ledges) {
      if (!l.onPage || drops.length >= MAX_DROPS || Math.random() > DROPS * dt) continue
      // Down the side of the card, never over it.
      const left = Math.random() < 0.5
      const x = left ? l.x - 3 : l.x + l.w + 3
      const y = l.y - scrollY + l.radius * 0.7
      const snow = depthAt(l, left ? l.x + l.radius + 12 : l.x + l.w - l.radius - 12)
      if (snow > 1.5 && x > 3 && x < W - 3 && y < H && !hidden(l, y)) drops.push({ x, y, vy: 0, size: rand(3.4, 5.4), hang: rand(0.8, 1.7), life: 0 })
    }
    for (const f of figures) {
      if (!f.melted || !isShown(f) || drops.length >= MAX_DROPS || Math.random() > 7 * dt) continue
      const side = Math.random() < 0.5 ? -1 : 1
      drops.push({ x: figureX(f) + side * f.r * rand(0.5, 0.95), y: figureY(f) - rand(0, f.r * 0.5) * sizeOf(f), vy: 0, size: rand(2.4, 3.8), hang: 0.25, life: 0 })
    }
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i]
      d.y -= scrolled
      if (d.hang > 0) d.hang -= dt
      else {
        d.life += dt
        d.vy += 420 * dt
        d.y += d.vy * dt
      }
      if (d.life > 0.62) {
        drops[i] = drops[drops.length - 1]
        drops.pop()
      }
    }
  }

  /** Knocks snow off a ledge where the pointer passes, and lets it fly on. */
  function sweep(x: number, y: number, radius: number, force: number): number {
    let got = 0
    for (const l of ledges) {
      if (x < l.x - radius || x > l.x + l.w + radius) continue
      const edge = edgeY(l, clamp(x, l.x, l.x + l.w))
      if (hidden(l, edge) || (l === floor && boxed(x, y))) continue
      const snow = depthAt(l, x)
      const below = l === floor ? 200 : 9
      if (y < edge - snow - radius * 0.7 || y > edge + below) continue
      // Deeper passes take more; brushing the surface only skims it.
      const bite = clamp((y - (edge - snow - radius * 0.7)) / (radius * 1.4), 0.15, 1) * force
      const area = scoop(l.heap, x - l.x, radius, bite)
      if (area < 0.5) continue
      got += area
      touched(l)
      if (ball?.held) continue
      const n = Math.min(5, Math.ceil(area / 26))
      for (let i = 0; i < n; i++) {
        throwLoose(x + rand(-radius, radius) * 0.6, edge - snow * Math.random(), pointer.vx * rand(0.12, 0.45) + rand(-40, 40), pointer.vy * 0.2 - rand(40, 190), rand(1.6, 4))
      }
    }
    return got
  }

  /** A pressed card or button drops the snow lying on it. */
  function shake(l: Ledge) {
    for (let x = 0; x <= l.w; x += 14) {
      const area = scoop(l.heap, x, 16, 0.75)
      if (area > 2) throwLoose(l.x + x, edgeY(l, l.x + x), rand(-60, 60), rand(-90, -10), rand(1.8, 4))
    }
    touched(l)
  }

  // ---- snowmen ---------------------------------------------------------------

  const tell = (what: SnowPlay) => root.dispatchEvent(new CustomEvent<SnowPlay>(SNOW_PLAY, { detail: what }))
  /** Its bank is on the page now: snowmen on Home wait there while another page is open. */
  const isShown = (f: Figure) => ledges.includes(f.l)
  const sizeOf = (f: Figure) => 1 - f.melted
  const figureX = (f: Figure) => f.l.x + f.x
  /** Window position of the lower ball's middle. */
  const figureY = (f: Figure) => f.l.y - (f.l.onPage ? scrollY : 0) - f.sit - f.r * sizeOf(f) * 0.8
  const headY = (f: Figure) => figureY(f) - (f.r * 0.82 + f.head * 0.72) * sizeOf(f)

  /** The nearest place along a bank where a snowman hides no words, not the sleigh and no other snowman. */
  function clearSpot(l: Ledge, x: number, r: number, me?: Figure): number {
    const room = r * 1.5 + 6
    const top = l.y - (l.onPage ? scrollY : 0)
    const taken: [number, number][] = []
    for (const el of document.querySelectorAll(KEEP_CLEAR)) {
      const b = el.getBoundingClientRect()
      if (b.width > 1 && b.bottom > top - tallOf(r) && b.top < top) taken.push([b.left - room, b.right + room])
    }
    for (const f of figures) if (f !== me && f.l === l && f.made) taken.push([figureX(f) - f.r * 1.4 - room, figureX(f) + f.r * 1.4 + room])
    return nearestFree(x, l.x + room, l.x + l.w - room, taken)
  }

  /** Snowmen step aside when the words or the width change. */
  function makeRoom() {
    for (const f of figures) if (f.l.yard && isShown(f)) f.goX = clearSpot(f.l, figureX(f), f.r, f) - f.l.x
  }

  const canStand = (l: Ledge) => l.yard || l === floor

  function putDown(b: Ball, l: Ledge) {
    const x = b.x - l.x
    const f: Figure = { l, x, goX: clearSpot(l, b.x, b.r) - l.x, sit: depthAt(l, b.x), r: b.r, turn: b.turn, head: 0, drop: { x: 0, y: 0 }, made: 0, born: time, lean: 0, leanSpeed: 0, melted: 0 }
    figures.push(f)
    if (figures.length > MAX_FIGURES) figures.shift()
    burst(b.x, edgeY(l, b.x) - f.sit, 8, 120)
    ball = null
    tell('ball')
  }

  /** The second ball goes on top, a little smaller than the one below, and the snowman is finished. */
  function putOnTop(f: Figure, b: Ball) {
    const from = { x: b.x, y: b.y }
    const { base, head } = finishedSizes(f.r, b.r)
    f.r = base
    f.head = head
    f.drop = { x: from.x - figureX(f), y: from.y - headY(f) }
    f.made = time
    f.melted = 0
    f.goX = f.x
    f.leanSpeed = clamp((from.x - figureX(f)) * 0.05, -1.4, 1.4)
    burst(from.x, from.y + b.r * 0.6, 16, 170)
    ball = null
    tell('snowman')
  }

  /** A lone ball that this one would land on. */
  function lowerBall(b: Ball): Figure | undefined {
    return figures.find((f) => !f.head && f.melted < TOO_SOFT && isShown(f) && goesOnTop(b, { x: figureX(f), y: figureY(f), r: f.r }))
  }

  /** A snowman this ball is let go on. */
  function snowmanUnder(b: Ball): Figure | undefined {
    return figures.find((f) => f.head > 0 && isShown(f) && goesOnTop(b, { x: figureX(f), y: headY(f), r: f.head }))
  }

  /** The deep bank this ball is set down on. */
  function bankUnder(b: Ball): Ledge | undefined {
    if (b.r < 12) return undefined
    return ledges.find((l) => canStand(l) && !(l === floor && boxed(b.x, b.y)) && b.x > l.x && b.x < l.x + l.w && !hidden(l, edgeY(l, b.x)) && isSetDown(b.y, b.r, edgeY(l, b.x) - depthAt(l, b.x)))
  }

  function figureAt(x: number, y: number): Figure | undefined {
    return figures.find((f) => f.melted < TOO_SOFT && isShown(f) && (Math.hypot(x - figureX(f), y - figureY(f)) < f.r + 5 || (f.head > 0 && Math.hypot(x - figureX(f), y - headY(f)) < f.head + 12)))
  }

  function knockDown(f: Figure, b: Ball) {
    figures.splice(figures.indexOf(f), 1)
    burst(figureX(f), figureY(f), 40, 380, b.vx * 0.2, -60)
    pieces(figureX(f), figureY(f), f.r, 7, b.vx * 0.2)
    if (f.head) {
      burst(figureX(f), headY(f), 34, 360, b.vx * 0.3, -90)
      pieces(figureX(f), headY(f), f.head, 5, b.vx * 0.3)
    }
    burst(b.x, b.y, 18, 260)
    deposit(f.l.heap, f.x, f.r * f.r * 2, f.r * 1.3)
    touched(f.l)
    ball = null
    tell(f.head ? 'break' : 'burst')
  }

  /** Where there is no mouse, a tap on the bank makes the ball, and the next tap puts one on top. */
  function tapSnow(x: number, y: number) {
    const l = ledges.find((k) => k.yard && x > k.x && x < k.x + k.w && y < k.y - scrollY + 10 && y > k.y - scrollY - tallOf(0))
    if (!l) return
    const waiting = figures.find((f) => f.l === l && !f.head && f.melted < TOO_SOFT)
    const at = waiting ? figureX(waiting) : clearSpot(l, x, 21)
    ball = { x: at, y: l.y - scrollY - (waiting ? 88 : 60), vx: 0, vy: 0, r: waiting ? 15 : 21, turn: 0, held: false, soft: true }
  }

  /** Without a mouse, a tap on a snowman drops a ball on its head. */
  function tapSnowman(f: Figure) {
    ball = { x: figureX(f), y: headY(f) - f.head * 1.7 - 46, vx: 0, vy: 0, r: 15, turn: 0, held: false, soft: false }
  }

  function moveFigures(dt: number) {
    for (let i = figures.length - 1; i >= 0; i--) {
      const f = figures[i]
      if (!isShown(f)) {
        // Home was opened again: its bank is a new one, and the snowman stands where it stood.
        const again = f.l.yard && !f.l.el?.isConnected ? ledges.find((l) => l.yard) : undefined
        if (!again) continue
        f.x *= again.w / f.l.w
        f.l = again
        f.goX = clearSpot(again, figureX(f), f.r, f) - again.x
      }
      const roll = (f.goX - f.x) * Math.min(1, dt * 3.4)
      f.x += roll
      f.turn += roll / f.r
      const depth = (depthAt(f.l, figureX(f) - f.r * 0.5) + depthAt(f.l, figureX(f) + f.r * 0.5)) / 2
      const sink = (depth - f.sit) * Math.min(1, dt * 3)
      f.sit += sink
      const fall = Math.exp(-dt * 11)
      f.drop.x *= fall
      f.drop.y *= fall
      f.leanSpeed += (-f.lean * 60 - f.leanSpeed * 4.2) * dt
      f.lean += f.leanSpeed * dt
      const age = time - (f.made || f.born)
      if (age > (f.made ? SNOWMAN_LASTS : BALL_LASTS)) f.melted += dt / (f.made ? SNOWMAN_MELTS : BALL_MELTS)
      if (f.melted >= 1) {
        figures.splice(i, 1)
        deposit(f.l.heap, f.x, f.r * f.r * 0.6, f.r * 1.4)
        touched(f.l)
        tell('melted')
      }
      if (f.l.onPage && (Math.abs(roll) > 0.02 || Math.abs(sink) > 0.02 || Math.abs(f.leanSpeed) > 0.02 || Math.abs(f.drop.y) > 0.2 || f.melted > 0 || (f.made > 0 && age < 4))) {
        touched(f.l)
        livelyUntil = Math.max(livelyUntil, last + 120)
      }
    }
  }

  function splat(b: Ball, l: Ledge | null) {
    if (l) {
      deposit(l.heap, b.x - l.x, b.r * b.r * 1.5, b.r * 1.1)
      touched(l)
    }
    burst(b.x, b.y, Math.round(20 + b.r * 1.6), 210 + b.r * 7, b.vx * 0.18, -Math.abs(b.vy) * 0.12)
    pieces(b.x, b.y, b.r, Math.round(b.r / 3), b.vx * 0.2)
    ball = null
    tell('burst')
  }

  // ---- one step of time -----------------------------------------------------

  function step(dt: number) {
    time += dt
    const wind = Math.sin(time * 0.17) * 13 + Math.sin(time * 0.41 + 2) * 7
    const calm = Math.exp(-dt * 7)
    pointer.vx *= calm
    pointer.vy *= calm

    // Scrolling moves near flakes more than far ones.
    const nowY = window.scrollY
    const scrolled = nowY - scrollY
    scrollY = nowY
    // These do not scroll with the page: flakes and the pointer must know where they are now.
    for (const l of ledges) {
      if (!l.el || !l.home || l.home === land) continue
      const b = l.el.getBoundingClientRect()
      l.x = b.left + (l.onPage ? window.scrollX : 0)
      l.y = b.top + (l.onPage ? scrollY : 0)
    }

    for (const f of flakes) {
      f.sway += f.swaySpeed * dt
      const goX = (wind + Math.sin(f.sway) * 15) * (0.5 + f.near * 0.7)
      const goY = fallSpeed(f.near)
      const ease = Math.min(1, dt * 1.7)
      f.vx += (goX - f.vx) * ease
      f.vy += (goY - f.vy) * ease
      if (pointer.inside) {
        const dx = f.x - pointer.x
        const dy = f.y - pointer.y
        const d2 = dx * dx + dy * dy
        if (d2 < 19600) {
          const k = (1 - Math.sqrt(d2) / 140) ** 2
          const d = Math.sqrt(d2) + 8
          const speed = Math.min(1, Math.hypot(pointer.vx, pointer.vy) / 500)
          f.vx += (pointer.vx * 2.6 + (dx / d) * 520 * speed) * k * dt
          f.vy += (pointer.vy * 2.6 + (dy / d) * 520 * speed) * k * dt
        }
      }
      const beforeY = f.y
      f.x += f.vx * dt
      f.y += f.vy * dt - scrolled * (0.12 + f.near * 0.35)
      f.turn += f.spin * dt
      if (f.x < -50) f.x = W + 40
      else if (f.x > W + 50) f.x = -40
      // Scrolling down must not empty the lower half: flakes pushed out at the top come back below.
      if (scrolled > 0 && f.y < -60) f.y += H + 60
      if (f.vy > 0 && land1(f, beforeY)) Object.assign(f, newFlake(false))
      else if (f.y > H + 20) Object.assign(f, newFlake(false))
    }

    for (let i = loose.length - 1; i >= 0; i--) {
      const p = loose[i]
      const beforeY = p.y
      p.life += dt
      p.vy += GRAVITY * 0.62 * dt
      p.vx *= Math.exp(-dt * 1.5)
      p.vy *= Math.exp(-dt * 1.1)
      p.x += p.vx * dt
      p.y += p.vy * dt - scrolled
      let gone = p.y > H + 20 || p.life > 6
      if (!gone && p.vy > 0 && p.life > 0.12) {
        const l = hit(p.x, beforeY, p.y)
        if (l) {
          deposit(l.heap, p.x - l.x, p.size * p.size * 1.7)
          touched(l)
          gone = true
        }
      }
      if (gone) {
        loose[i] = loose[loose.length - 1]
        loose.pop()
      }
    }

    if (ball?.held) {
      ball.vx = pointer.vx
      ball.vy = pointer.vy
      ball.turn += ((pointer.x - ball.x) / ball.r) * 0.9
      ball.x = pointer.x
      ball.y = pointer.y
      // Rolling it through snow makes it bigger.
      const got = sweep(ball.x, ball.y + ball.r * 0.4, ball.r * 0.9, 0.8)
      ball.r = Math.min(BALL_MAX, Math.sqrt(ball.r * ball.r + got * 0.16))
    } else if (ball) {
      const beforeY = ball.y
      ball.vy += GRAVITY * dt
      ball.x += ball.vx * dt
      ball.y += ball.vy * dt
      ball.turn += (ball.vx / ball.r) * dt
      const b = ball
      const met = figures.find((f) => f.melted < TOO_SOFT && isShown(f) && (Math.hypot(b.x - figureX(f), b.y - figureY(f)) < f.r + b.r * 0.8 || (f.head > 0 && Math.hypot(b.x - figureX(f), b.y - headY(f)) < f.head + b.r * 0.8)))
      if (met && ball.soft && !met.head) putOnTop(met, ball)
      else if (met && (met.head > 0 || Math.hypot(ball.vx, ball.vy) > 620)) knockDown(met, ball)
      else if (met) {
        met.leanSpeed += clamp(ball.vx * 0.006, -4, 4) || 1.5
        splat(ball, null)
      } else if (ball.x < ball.r || ball.x > W - ball.r) {
        ball.x = clamp(ball.x, ball.r, W - ball.r)
        splat(ball, null)
      } else if (ball.vy > 0) {
        const l = hit(ball.x, beforeY, ball.y + ball.r * 0.6)
        if (l && ball.soft && canStand(l) && ball.r >= 12) putDown(ball, l)
        else if (l) splat(ball, l)
        else if (ball.y > H + 60) ball = null
      }
    }

    moveFigures(dt)
    moveDrops(dt, scrolled)

    for (const l of ledges) {
      if (l.grow < 1) {
        l.grow = Math.min(1, l.grow + dt / 1.1)
        livelyUntil = Math.max(livelyUntil, last + 100)
        touched(l)
      }
      if (settle(l.heap)) touched(l)
    }
    // Old snow melts and swept patches turn white again, a few times a second.
    const passed = time - agedAt
    if (passed > 0.25) {
      agedAt = time
      for (const l of ledges) {
        age(l.heap, passed, time, thaw(time, l.round, l.yard ? THAW_YARD : THAW_CARD))
        touched(l)
      }
    }
  }

  /** The first ledge whose snow surface lies between two heights at x. */
  function hit(x: number, fromY: number, toY: number): Ledge | null {
    for (const l of ledges) {
      if (x < l.x || x > l.x + l.w) continue
      const surface = edgeY(l, x) - depthAt(l, x)
      if (fromY <= surface + 1 && toY >= surface && !hidden(l, surface)) return l
    }
    return null
  }

  /** Far flakes settle on the cards they reach; most near ones drift past behind, down to the bottom. */
  function land1(f: Flake, fromY: number): boolean {
    const l = hit(f.x, fromY, f.y)
    if (!l) return false
    if (l !== floor && Math.random() < 0.35 + f.near * 0.5) return false
    deposit(l.heap, f.x - l.x, f.size * f.size * 0.55)
    touched(l)
    return true
  }

  // ---- drawing --------------------------------------------------------------

  function drift(c: CanvasRenderingContext2D, l: Ledge, topY: number) {
    const { h, step: s } = l.heap
    const n = h.length
    const at = (i: number) => Math.min(l.w, i * s)
    const corner = (i: number) => {
      const d = Math.min(at(i), l.w - at(i))
      if (d >= l.radius) return 0
      const k = l.radius - d
      return l.radius - Math.sqrt(Math.max(0, l.radius * l.radius - k * k))
    }
    c.beginPath()
    let px = l.x
    let py = topY + corner(0)
    c.moveTo(px, py)
    for (let i = 0; i < n; i++) {
      const x = l.x + at(i)
      const snow = h[i] * l.grow
      const y = topY + corner(i) - snow
      c.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2)
      px = x
      py = y
    }
    c.lineTo(px, topY + corner(n - 1))
    for (let i = n - 1; i >= 0; i--) {
      // The underside hugs the edge and hangs over it a little where the snow is deep.
      c.lineTo(l.x + at(i), topY + corner(i) + Math.min(2.2, h[i] * l.grow * 0.28))
    }
    c.closePath()
  }

  function drawLedge(c: CanvasRenderingContext2D, l: Ledge, topY: number, down = 0) {
    drift(c, l, topY)
    const g = c.createLinearGradient(0, topY - l.max * 0.8, 0, topY + 2 + down)
    g.addColorStop(0, ink.top)
    g.addColorStop(0.35, ink.top)
    g.addColorStop(1, ink.bottom)
    c.fillStyle = g
    // A soft cool edge instead of an outline: it is what makes white snow show on a white page.
    c.shadowColor = ink.shade
    c.shadowBlur = 3.2 * scale
    c.shadowOffsetY = 0.6 * scale
    c.fill()
    c.shadowColor = 'transparent'
  }

  /** Lying snow changes slowly: a few times a second is enough, unless someone plays with it. */
  function drawLying(now: number) {
    const due = (at: number) => now - at >= (now < livelyUntil ? 30 : 170)
    if (pileDirty && due(pileDrawnAt)) {
      pileDrawnAt = now
      drawPile()
    }
    for (const l of ledges) {
      const { cap } = l
      if (!cap?.dirty || !due(cap.drawnAt)) continue
      const y = l.y - (l.onPage ? scrollY : 0)
      if (cap.drawnAt && (y < -AHEAD / 2 || y > H + AHEAD / 2)) continue // when it comes near the window
      cap.dirty = false
      cap.drawnAt = now
      const { c } = cap
      c.setTransform(scale, 0, 0, scale, 0, 0)
      c.clearRect(0, 0, cap.el.width / scale, cap.el.height / scale)
      // From here on in the block's own coordinates.
      c.setTransform(scale, 0, 0, scale, (cap.dx - l.x) * scale, (cap.dy - l.y) * scale)
      for (const f of figures) if (f.l === l) drawFigure(c, f, l.onPage ? scrollY : 0)
      drawLedge(c, l, l.y)
    }
  }

  const pileH = () => Math.ceil((floor?.max ?? 0) + 14)
  function drawPile() {
    pileDirty = false
    if (!pileCtx || !floor) return
    const w = Math.round(W * scale)
    const h = Math.round(pileH() * scale)
    if (pile.width !== w || pile.height !== h) {
      pile.width = w
      pile.height = h
    }
    pileCtx.setTransform(scale, 0, 0, scale, 0, 0)
    pileCtx.clearRect(0, 0, W, pileH())
    drawLedge(pileCtx, floor, pileH(), 6)
  }

  /** Everything that falls, and what lies at the bottom of the window: behind the page. */
  function drawSky() {
    const c = skyCtx
    if (!c) return
    c.setTransform(scale, 0, 0, scale, 0, 0)
    c.clearRect(0, 0, W, H)
    c.imageSmoothingQuality = 'high'
    const arriving = Math.min(1, time / 0.9)
    const from = stickyBottom()
    for (const f of flakes) {
      const half = f.size / 2
      if (f.y < from - half || f.y > H + 20 || boxed(f.x, f.y, half)) continue
      const clear = clearOfWords(f.x, f.y, half)
      if (clear === 0) continue
      c.globalAlpha = (0.5 + f.near * 0.45) * clear * arriving
      if (f.crystal) {
        c.setTransform(scale, 0, 0, scale, f.x * scale, f.y * scale)
        c.rotate(f.turn)
        c.drawImage(ink.crystal, -half, -half, f.size, f.size)
        c.setTransform(scale, 0, 0, scale, 0, 0)
      } else c.drawImage(ink.flake, f.x - half, f.y - half, f.size, f.size)
    }
    c.globalAlpha = 1
    for (const f of figures) if (!f.l.onPage) drawFigure(c, f, 0)
    if (floor && pile.width > 1 && pile.height > 1) {
      c.drawImage(pile, 0, floor.y - pileH(), W, pileH())
      meltRoundWords(c, floor.y - pileH(), floor.y)
    }
    c.fillStyle = ink.loose
    c.beginPath()
    for (const p of loose) {
      if (p.size > 6 || clearOfWords(p.x, p.y, p.size / 2) === 0) continue
      c.moveTo(p.x + p.size / 2, p.y)
      c.arc(p.x, p.y, p.size / 2, 0, 6.29)
    }
    c.fill()
    for (const p of loose) if (p.size > 6) c.drawImage(ink.piece, p.x - p.size / 2, p.y - p.size / 2, p.size, p.size)
    c.fillStyle = ink.water
    for (const d of drops) {
      const clear = clearOfWords(d.x, d.y, d.size / 2)
      if (clear === 0) continue
      c.globalAlpha = 0.75 * clear * clamp(1.35 - d.life / 0.46, 0, 1)
      paintDrop(c, d.x, d.y, d.size * clamp(1.15 - d.hang * 0.6, 0.35, 1))
    }
    c.globalAlpha = 1
  }

  /** The bottom drift is white: words standing in front of it get a clear patch, or nobody could read them in the dark. */
  function meltRoundWords(c: CanvasRenderingContext2D, top: number, bottom: number) {
    const near = words.filter((w) => w.b - scrollY > top && w.y - scrollY < bottom)
    if (near.length === 0) return
    c.save()
    c.globalCompositeOperation = 'destination-out'
    c.shadowColor = '#000'
    c.shadowBlur = 10 * scale
    c.fillStyle = '#000'
    for (const w of near) c.fillRect(w.x - 8, w.y - scrollY - 4, w.r - w.x + 16, w.b - w.y + 8)
    c.restore()
  }

  /** In front of the page: the ball someone plays with. */
  function drawAir() {
    const c = airCtx
    if (!c || (!ball && !airUsed)) return
    airUsed = !!ball
    c.setTransform(scale, 0, 0, scale, 0, 0)
    c.clearRect(0, 0, W, H)
    if (!ball) return
    paintBall(c, ball, scale)
    for (const menu of document.querySelectorAll(MENUS)) {
      const b = menu.getBoundingClientRect()
      c.clearRect(b.left, b.top, b.width, b.height)
    }
  }

  function drawFigure(c: CanvasRenderingContext2D, f: Figure, down: number) {
    if (f.melted >= 0.99) return
    // Seen from where it stands, so it sinks to the snow as it melts.
    const stands = figureY(f) + f.r * sizeOf(f) * 0.8
    const { r, turn, head, lean, melted } = f
    paintFigure(c, { x: figureX(f), y: stands - r * 0.8 + down, r, turn, head, headX: f.drop.x, headY: -(r * 0.82 + head * 0.72) + f.drop.y, since: f.made ? time - f.made : 0, lean, melted }, scale, dark)
  }

  /** Behind a card or the New Job button, with all of its size. */
  function boxed(x: number, y: number, half = 0): boolean {
    return ledges.some((l) => {
      if (l === floor || x - half < l.x || x + half > l.x + l.w) return false
      const top = l.onPage ? l.y - scrollY : l.y
      return y - half > top && y + half < top + l.tall
    })
  }

  /** 0 at the words that stand on the page itself, 1 well away from them. */
  function clearOfWords(x: number, y: number, half: number): number {
    const py = y + scrollY
    let clear = 1
    for (const w of words) {
      const away = Math.max(w.x - x, x - w.r, w.y - py, py - w.b) - half
      if (away <= WORD_GONE) return 0
      clear = Math.min(clear, (away - WORD_GONE) / (WORD_CLEAR - WORD_GONE))
    }
    return clear
  }

  // ---- pointer --------------------------------------------------------------

  const control = (t: EventTarget | null) => (t instanceof Element ? t.closest(CONTROLS) : null)
  const covered = (t: EventTarget | null) => t instanceof Element && !!t.closest(`.dialog, .palette, ${MENUS}`)

  /** The ledge whose snow is under the pointer, if it is deep enough to pick up. */
  function snowUnder(x: number, y: number): Ledge | null {
    for (const l of ledges) {
      if (x < l.x || x > l.x + l.w || (l === floor && boxed(x, y))) continue
      const snow = depthAt(l, x)
      const edge = edgeY(l, x)
      const reach = l.yard ? 14 : 5
      // There is always enough for a ball where snowmen are built, also after a thaw.
      if (snow >= (l.yard ? 0 : 2.5) && y >= edge - snow - reach && y <= edge + 3 && !hidden(l, edge)) return l
    }
    return null
  }

  function moveTo(x: number, y: number, target: EventTarget | null) {
    const now = performance.now()
    const dt = Math.max(0.008, (now - pointer.at) / 1000)
    if (pointer.inside && dt < 0.25) {
      const dx = x - pointer.x
      const dy = y - pointer.y
      pointer.vx = clamp(pointer.vx * 0.55 + (dx / dt) * 0.45, -2600, 2600)
      pointer.vy = clamp(pointer.vy * 0.55 + (dy / dt) * 0.45, -2600, 2600)
      // A slow hand leaves the snow lying (so it can be picked up); a quick one sweeps it off.
      const force = clamp((Math.hypot(pointer.vx, pointer.vy) - 260) / 800, 0, 1)
      if (force > 0 && !paused && !ball?.held && !covered(target)) {
        const steps = Math.min(40, Math.ceil(Math.hypot(dx, dy) / 7))
        for (let i = 1; i <= steps; i++) sweep(pointer.x + (dx * i) / steps, pointer.y + (dy * i) / steps, 13, force)
      }
    }
    pointer.x = x
    pointer.y = y
    pointer.at = now
    livelyUntil = Math.max(livelyUntil, now + 700)
    pointer.inside = true
  }

  function onPointerMove(e: PointerEvent) {
    if (e.pointerType === 'touch') return // touchmove below also reports while the page scrolls
    moveTo(e.clientX, e.clientY, e.target)
    const grab = !!ball?.held || (!paused && !control(e.target) && !covered(e.target) && (!!snowUnder(e.clientX, e.clientY) || !!figureAt(e.clientX, e.clientY)))
    root.toggleAttribute('data-snow-grab', grab)
  }
  function onTouch(e: TouchEvent) {
    const t = e.touches[0]
    if (!t) return
    if (e.type === 'touchstart') pointer.inside = false
    moveTo(t.clientX, t.clientY, e.target)
  }
  function onPointerDown(e: PointerEvent) {
    finger = e.pointerType === 'touch'
    if (paused || e.button !== 0 || covered(e.target)) return
    const x = e.clientX
    const y = e.clientY
    const used = control(e.target)
    if (used) {
      const el = used.matches(NEW_JOB) ? used : used.closest(LEDGES)
      const l = el ? known.get(el) : undefined
      if (l && ledges.includes(l)) shake(l)
      return
    }
    const f = figureAt(x, y)
    if (f?.head && e.pointerType === 'touch') return // onTap drops a ball on it
    if (f?.head) {
      // A nudge: it sways and waves again.
      f.leanSpeed += x < figureX(f) ? 2.6 : -2.6
      if (time - f.made > 4) f.made = time - 0.69
      burst(x, y, 5, 110)
      tell('poke')
      return
    }
    const under = e.pointerType === 'touch' ? null : snowUnder(x, y)
    if (e.pointerType !== 'touch' && (f || under)) {
      if (f) {
        figures.splice(figures.indexOf(f), 1)
        touched(f.l)
      }
      ball = { x, y, vx: 0, vy: 0, r: f ? Math.max(BALL_START, f.r * sizeOf(f)) : under && canStand(under) ? BALL_START : BALL_MIN, turn: 0, held: true, soft: false }
      root.setAttribute('data-snow-grab', '')
      return
    }
    burst(x, y, 12, 210)
    for (const f of flakes) {
      const dx = f.x - x
      const dy = f.y - y
      const d = Math.hypot(dx, dy) + 10
      if (d < 170) {
        f.vx += (dx / d) * (170 - d) * 2.2
        f.vy += (dy / d) * (170 - d) * 2.2
      }
    }
  }
  /** Holding a snowball must not select the page's text. */
  function onMouseDown(e: MouseEvent) {
    if (ball?.held) e.preventDefault()
  }
  function letGo() {
    if (!ball?.held) return
    ball.held = false
    if (performance.now() - pointer.at > 90) pointer.vx = pointer.vy = 0
    root.removeAttribute('data-snow-grab')
    if (Math.hypot(pointer.vx, pointer.vy) < 560) {
      const lower = lowerBall(ball)
      const snowman = lower ? undefined : snowmanUnder(ball)
      const bank = lower || snowman ? undefined : bankUnder(ball)
      if (lower) putOnTop(lower, ball)
      else if (snowman) knockDown(snowman, ball)
      else if (bank) putDown(ball, bank)
      if (!ball) return
    }
    ball.vx = clamp(pointer.vx * 0.85, -1500, 1500)
    ball.vy = clamp(pointer.vy * 0.85, -1500, 1300)
  }
  let finger = false
  function onTap(e: MouseEvent) {
    if (!finger || paused || control(e.target) || covered(e.target)) return
    const f = figureAt(e.clientX, e.clientY)
    if (f?.head) tapSnowman(f)
    else tapSnow(e.clientX, e.clientY)
  }
  function onLeave() {
    pointer.inside = false
    root.removeAttribute('data-snow-grab')
  }

  // ---- the loop -------------------------------------------------------------

  let paused = false
  let raf = 0
  let last = performance.now()
  let lastScan = 0
  /** Something came to or left the page (another tab, an answer that arrived): look again at once. */
  let changed = false
  let slow = 0

  function frame(now: number) {
    raf = requestAnimationFrame(frame)
    const gap = now - last
    if (gap < 12) return // 60 pictures a second are plenty on faster screens
    last = now
    if (now - lastScan > (changed || Math.abs(window.scrollY - scannedY) > AHEAD / 2 ? 30 : 160)) {
      lastScan = now
      changed = false
      paused = document.querySelector(COVERS) !== null
      if (paused) letGo()
      else scan()
    }
    if (paused) return
    // A computer that cannot keep up gets fewer flakes and a simpler picture.
    slow = gap > 27 && gap < 400 ? slow + 1 : Math.max(0, slow - 0.5)
    if (slow > 70 && quality > 0.3) {
      slow = 0
      quality *= 0.55
      resize()
    }
    step(Math.min(0.04, gap / 1000))
    drawSky()
    drawLying(now)
    drawAir()
  }

  const themeWatch = new MutationObserver(() => {
    dark = root.dataset.theme === 'dark'
    ink = makeInk(dark)
    pileDirty = true
    ledges.forEach(touched)
  })
  themeWatch.observe(root, { attributes: true, attributeFilter: ['data-theme'] })

  const pageWatch = new MutationObserver(() => {
    changed = true
    // A card that left the page takes its snow with it before anything is shown: the next page has words there.
    for (const l of ledges) if (l.cap && !l.el?.isConnected) dropCap(l)
  })
  pageWatch.observe(document.body, { childList: true, subtree: true })
  // A picture or a table that arrives pushes the blocks below it down: their snow follows before that is shown.
  const page = document.querySelector(PAGE)
  const sizeWatch = page && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => !paused && scan()) : null
  if (page) sizeWatch?.observe(page)

  const passive = { passive: true } as const
  const early = { capture: true } as const
  window.addEventListener('resize', resize)
  window.addEventListener('pointermove', onPointerMove, passive)
  window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true })
  window.addEventListener('mousedown', onMouseDown, early)
  window.addEventListener('pointerup', letGo)
  window.addEventListener('pointercancel', letGo)
  window.addEventListener('blur', letGo)
  window.addEventListener('click', onTap)
  window.addEventListener('touchstart', onTouch, passive)
  window.addEventListener('touchmove', onTouch, passive)
  root.addEventListener('mouseleave', onLeave)
  resize()
  raf = requestAnimationFrame(frame)

  const stop = () => {
    ledges.forEach(dropCap)
    window.removeEventListener('click', onTap)
    cancelAnimationFrame(raf)
    themeWatch.disconnect()
    pageWatch.disconnect()
    sizeWatch?.disconnect()
    window.removeEventListener('resize', resize)
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerdown', onPointerDown, early)
    window.removeEventListener('mousedown', onMouseDown, early)
    window.removeEventListener('pointerup', letGo)
    window.removeEventListener('pointercancel', letGo)
    window.removeEventListener('blur', letGo)
    window.removeEventListener('touchstart', onTouch)
    window.removeEventListener('touchmove', onTouch)
    root.removeEventListener('mouseleave', onLeave)
    root.removeAttribute('data-snow-grab')
  }
  return {
    stop,
    depth(el, from, to) {
      const l = known.get(el)
      if (!l) return 0
      let sum = 0
      for (let i = 0; i <= 4; i++) sum += depthAt(l, from + ((to - from) * i) / 4)
      return sum / 5
    },
    burst: (x, y, count, force) => burst(x, y, count, force),
    makeRoom,
    dust: (x, y, vx) => throwLoose(x, y, vx + rand(-26, 26), rand(-50, 20), rand(1.3, 3.2)),
  }
}
