/**
 * The winter snow: flakes fall, settle on the cards and the bottom of the window,
 * and answer the pointer. Two canvases, neither of which takes a click:
 *  - air:  fixed to the window; flakes, loose snow, the snowball and the bottom drift.
 *  - land: scrolls with the page; snow lying on the cards, so it never slips off them.
 */
import { deposit, heightAt, makeHeap, resized, scoop, settle, type Heap } from './heap'

export interface SnowCanvases {
  air: HTMLCanvasElement
  land: HTMLCanvasElement
}

/** Blocks with a visible top edge that snow can lie on. */
const LEDGES =
  '.card, .tile, .today-strip, .table-wrap, .facts, .dept-card, .notification-list > li, .apply-box, .preview-frame, .receipt-frame, .pick-row, .empty, tbody tr'
const NEW_JOB = '.nav-new-job-link'
/** Words outside the cards; flakes are drawn fainter over them too. */
const WORDS = '.nav-tabs, .page h1, .page h2, .greeting, .today, .page-head p'
/** Snow under these stays put: they are used for work, not play. */
const CONTROLS =
  'a, button, input, select, textarea, label, summary, option, tr, video, iframe, [role="button"], [role="tab"], [role="option"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])'
/** Open menus and lists: no snow is drawn over them. */
const MENUS = '.menu-list, .nav-more-list, [role="listbox"], details[open] > .help-body'
/** While one of these is open the snow holds still behind it. */
const COVERS = '.dialog-backdrop, .palette-backdrop'

const GRAVITY = 1150
const LAND_MARGIN = 240
const MAX_LOOSE = 320
const BALL_MIN = 9
const BALL_MAX = 27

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
}

interface Ledge {
  el: Element | null
  /** Page ledges are in page coordinates; the others are in window coordinates. */
  onPage: boolean
  x: number
  y: number
  w: number
  /** Height of the block under the edge: flakes in front of it are drawn fainter. */
  tall: number
  radius: number
  max: number
  heap: Heap
  /** 0 to 1 while a new ledge gathers its first snow. */
  grow: number
}

interface Ink {
  flake: HTMLCanvasElement
  crystal: HTMLCanvasElement
  flakeOnBar: HTMLCanvasElement
  crystalOnBar: HTMLCanvasElement
  loose: string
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

/** White on the dark theme and the forest bar; an icy blue on the light page, where white would vanish. */
function makeInk(dark: boolean): Ink {
  const white = '255, 255, 255'
  const air = dark ? '226, 238, 244' : '139, 172, 199'
  const flakeOnBar = softFlake(white)
  const crystalOnBar = crystalFlake(white)
  return {
    flake: dark ? flakeOnBar : softFlake(air),
    crystal: dark ? crystalOnBar : crystalFlake(air),
    flakeOnBar,
    crystalOnBar,
    loose: dark ? '#eaf2f6' : '#a9c3d8',
    top: dark ? '#f3f8fa' : '#ffffff',
    bottom: dark ? '#a9bfcb' : '#d0dfea',
    shade: dark ? 'rgba(0, 0, 0, 0.35)' : 'rgba(84, 122, 156, 0.5)',
  }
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

export function startSnow({ air, land }: SnowCanvases): () => void {
  const airCtx = air.getContext('2d')
  const landCtx = land.getContext('2d')
  if (!airCtx || !landCtx) return () => {}
  const root = document.documentElement

  let ink = makeInk(root.dataset.theme === 'dark')
  let W = 0
  let H = 0
  let landTop = 0
  let landH = 0
  let scale = 1
  let quality = 1
  let landDirty = true
  let landDrawnAt = 0
  // The bottom drift is kept as a picture and only redrawn when it changes.
  const pile = document.createElement('canvas')
  const pileCtx = pile.getContext('2d')
  let pileDirty = true
  /** While someone plays, lying snow is redrawn often; otherwise a few times a second is enough. */
  let livelyUntil = 0
  let barBottom = 0

  const flakes: Flake[] = []
  const loose: Loose[] = []
  let ball: Ball | null = null
  let ledges: Ledge[] = []
  const known = new WeakMap<Element, Ledge>()
  let floor: Ledge | null = null
  let words: { x: number; y: number; r: number; b: number }[] = []

  const pointer = { x: -999, y: -999, vx: 0, vy: 0, at: 0, inside: false }
  let scrollY = window.scrollY
  let time = 0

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
    air.width = Math.round(W * scale)
    air.height = Math.round(H * scale)
    air.style.width = `${W}px`
    air.style.height = `${H}px`
    landH = H + LAND_MARGIN * 2
    land.width = Math.round(W * scale)
    land.height = Math.round(landH * scale)
    land.style.width = `${W}px`
    land.style.height = `${landH}px`
    fillFlakes()
    placeLand()
    pileDirty = true
    scan()
  }

  function placeLand() {
    landDrawnAt = 0 // moved: it must be redrawn in this same frame
    landTop = Math.max(0, Math.round(scrollY) - LAND_MARGIN)
    land.style.transform = `translateY(${landTop}px)`
    landDirty = true
  }

  // ---- ledges ---------------------------------------------------------------

  function place(el: Element | null, onPage: boolean, x: number, y: number, w: number, tall: number, radius: number, max: () => number, fill: number): Ledge {
    let l = el ? known.get(el) : floor
    const taper = el ? radius + 6 : 0
    if (!l) {
      const m = max()
      l = { el, onPage, x, y, w, tall, radius, max: m, heap: makeHeap(w, m, taper, fill), grow: 0 }
      if (el) known.set(el, l)
      landDirty = true
      return l
    }
    if (Math.abs(l.w - w) > 1) {
      l.max = max()
      l.heap = resized(l.heap, w, l.max, taper)
      landDirty = true
    }
    if (l.onPage && (Math.abs(l.x - x) > 0.5 || Math.abs(l.y - y) > 0.5)) landDirty = true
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
    for (const el of document.querySelectorAll(LEDGES)) {
      const row = el.tagName === 'TR'
      if (row && !cardsForRows) continue
      const b = el.getBoundingClientRect()
      if (b.width < 56 || b.height < 24 || b.bottom < -LAND_MARGIN || b.top > H + LAND_MARGIN) continue
      // Only the outer block of a nest, and nothing inside a dialog.
      const outer = el.parentElement?.closest(row ? '.card, .dialog' : `.card, .dialog, .facts, .table-wrap, .today-strip, .dept-card`)
      if (outer) continue
      const style = getComputedStyle(el)
      if (row && style.display === 'table-row') continue
      if (style.backgroundColor === 'rgba(0, 0, 0, 0)' || style.visibility === 'hidden') continue
      const radius = Math.min(parseFloat(style.borderTopLeftRadius) || 0, b.height / 2)
      next.push(
        place(el, true, b.left + window.scrollX, b.top + window.scrollY, b.width, b.height, radius, () => clamp(headroom(el, b.top) * 0.7, 3, 11), 0.62),
      )
    }
    const pill = document.querySelector(NEW_JOB)
    const p = pill?.getBoundingClientRect()
    if (pill && p && p.width > 40 && p.bottom > 0) next.push(place(pill, false, p.left, p.top, p.width, p.height, p.height / 2, () => 5, 0.8))

    const base = phoneBar && phoneBar.height > 0 ? phoneBar.top : H
    const deep = W < 768 ? 15 : clamp(H * 0.045, 24, 40)
    floor = place(null, false, 0, base, W, 0, 0, () => deep, 0.5)
    next.push(floor)
    ledges = next
    words = []
    for (const el of document.querySelectorAll(WORDS)) {
      const b = el.getBoundingClientRect()
      if (b.height > 1 && b.bottom > 0 && b.top < H) words.push({ x: b.left, y: b.top, r: b.right, b: b.bottom })
    }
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
    if (l.onPage) landDirty = true
    else if (l === floor) pileDirty = true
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

  /** Knocks snow off a ledge where the pointer passes, and lets it fly on. */
  function sweep(x: number, y: number, radius: number, force: number): number {
    let got = 0
    for (const l of ledges) {
      if (x < l.x - radius || x > l.x + l.w + radius) continue
      const edge = edgeY(l, clamp(x, l.x, l.x + l.w))
      if (hidden(l, edge)) continue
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

  function splat(b: Ball, l: Ledge | null) {
    if (l) {
      deposit(l.heap, b.x - l.x, b.r * b.r * 1.5, b.r * 1.1)
      touched(l)
    }
    burst(b.x, b.y, Math.round(14 + b.r * 1.3), 190 + b.r * 7, b.vx * 0.18, -Math.abs(b.vy) * 0.12)
    ball = null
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
    if (Math.abs(scrollY - LAND_MARGIN - landTop) > LAND_MARGIN * 0.55 && !(scrollY < LAND_MARGIN && landTop === 0)) placeLand()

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
      ball.r = Math.min(BALL_MAX, Math.sqrt(ball.r * ball.r + got * 0.09))
    } else if (ball) {
      const beforeY = ball.y
      ball.vy += GRAVITY * dt
      ball.x += ball.vx * dt
      ball.y += ball.vy * dt
      ball.turn += (ball.vx / ball.r) * dt
      if (ball.x < ball.r || ball.x > W - ball.r) {
        ball.x = clamp(ball.x, ball.r, W - ball.r)
        splat(ball, null)
      } else if (ball.vy > 0) {
        const l = hit(ball.x, beforeY, ball.y + ball.r * 0.6)
        if (l) splat(ball, l)
        else if (ball.y > H + 60) ball = null
      }
    }

    for (const l of ledges) {
      if (l.grow < 1) {
        l.grow = Math.min(1, l.grow + dt / 1.1)
        livelyUntil = Math.max(livelyUntil, last + 100)
        touched(l)
      }
      if (settle(l.heap)) touched(l)
      // Bare patches fill in slowly by themselves, so a swept edge turns white again.
      const { h, max } = l.heap
      const n = Math.max(1, Math.round(h.length * dt * 0.5))
      for (let i = 0; i < n; i++) {
        const c = (Math.random() * h.length) | 0
        if (h[c] < max[c] * 0.45) h[c] = Math.min(max[c], h[c] + 0.3)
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

  /** Far flakes settle on the cards they reach; most near ones drift past in front, down to the bottom. */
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

  function drawLand(now: number) {
    if (now - landDrawnAt < (now < livelyUntil ? 30 : 170)) return
    landDrawnAt = now
    if (pileDirty) drawPile()
    if (!landDirty || !landCtx) return
    landDirty = false
    landCtx.setTransform(scale, 0, 0, scale, 0, 0)
    landCtx.clearRect(0, 0, W, landH)
    for (const l of ledges) if (l.onPage) drawLedge(landCtx, l, l.y - landTop)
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

  function drawAir() {
    const c = airCtx
    if (!c) return
    c.setTransform(scale, 0, 0, scale, 0, 0)
    c.clearRect(0, 0, W, H)
    c.imageSmoothingQuality = 'high'
    const arriving = Math.min(1, time / 0.9)
    for (const f of flakes) {
      if (f.y < -20 || f.y > H + 20) continue
      const onBar = f.y < barBottom
      const img = f.crystal ? (onBar ? ink.crystalOnBar : ink.crystal) : onBar ? ink.flakeOnBar : ink.flake
      c.globalAlpha = (0.5 + f.near * 0.45) * (inFront(f.x, f.y) ? 0.42 : 1) * arriving
      if (f.crystal) {
        c.setTransform(scale, 0, 0, scale, f.x * scale, f.y * scale)
        c.rotate(f.turn)
        c.drawImage(img, -f.size / 2, -f.size / 2, f.size, f.size)
        c.setTransform(scale, 0, 0, scale, 0, 0)
      } else c.drawImage(img, f.x - f.size / 2, f.y - f.size / 2, f.size, f.size)
    }
    c.globalAlpha = 1
    for (const l of ledges) if (!l.onPage && l !== floor) drawLedge(c, l, l.y)
    if (floor && pile.width > 1 && pile.height > 1) c.drawImage(pile, 0, floor.y - pileH(), W, pileH())
    c.fillStyle = ink.loose
    c.beginPath()
    for (const p of loose) {
      c.moveTo(p.x + p.size / 2, p.y)
      c.arc(p.x, p.y, p.size / 2, 0, 6.29)
    }
    c.fill()
    if (ball) drawBall(c, ball)
    for (const menu of document.querySelectorAll(MENUS)) {
      const b = menu.getBoundingClientRect()
      c.clearRect(b.left, b.top, b.width, b.height)
    }
  }

  /** Over a card or a heading, where people read. */
  function inFront(x: number, y: number): boolean {
    for (const l of ledges) {
      if (l === floor || x < l.x || x > l.x + l.w) continue
      const top = l.onPage ? l.y - scrollY : l.y
      if (y > top && y < top + l.tall) return true
    }
    return words.some((w) => x > w.x && x < w.r && y > w.y && y < w.b)
  }

  function drawBall(c: CanvasRenderingContext2D, b: Ball) {
    c.save()
    c.translate(b.x, b.y)
    c.shadowColor = 'rgba(24, 48, 66, 0.28)'
    c.shadowBlur = 10 * scale
    c.shadowOffsetY = 4 * scale
    const g = c.createRadialGradient(-b.r * 0.35, -b.r * 0.4, b.r * 0.1, 0, 0, b.r)
    g.addColorStop(0, '#ffffff')
    g.addColorStop(0.6, '#eff5f9')
    g.addColorStop(1, '#b9cfdf')
    c.fillStyle = g
    c.beginPath()
    // Slightly lumpy, so its rolling can be seen.
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2
      const r = b.r * (1 + 0.018 * Math.sin(a * 5) + 0.014 * Math.sin(a * 3 + 1.4))
      c.lineTo(Math.cos(a + b.turn) * r, Math.sin(a + b.turn) * r)
    }
    c.closePath()
    c.fill()
    c.shadowColor = 'transparent'
    c.fillStyle = 'rgba(140, 170, 194, 0.13)'
    for (const [a, d, s] of [
      [0.4, 0.55, 0.2],
      [2.3, 0.6, 0.15],
      [4.1, 0.4, 0.24],
    ]) {
      c.beginPath()
      c.arc(Math.cos(a + b.turn) * b.r * d, Math.sin(a + b.turn) * b.r * d, b.r * s, 0, 6.29)
      c.fill()
    }
    c.restore()
  }

  // ---- pointer --------------------------------------------------------------

  const control = (t: EventTarget | null) => (t instanceof Element ? t.closest(CONTROLS) : null)
  const covered = (t: EventTarget | null) => t instanceof Element && !!t.closest(`.dialog, .palette, ${MENUS}`)

  /** The ledge whose snow is under the pointer, if it is deep enough to pick up. */
  function snowUnder(x: number, y: number): Ledge | null {
    for (const l of ledges) {
      if (x < l.x || x > l.x + l.w) continue
      const snow = depthAt(l, x)
      const edge = edgeY(l, x)
      if (snow >= 2.5 && y >= edge - snow - 5 && y <= edge + 3 && !hidden(l, edge)) return l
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
    const grab = !!ball?.held || (!paused && !control(e.target) && !covered(e.target) && !!snowUnder(e.clientX, e.clientY))
    root.toggleAttribute('data-snow-grab', grab)
  }
  function onTouch(e: TouchEvent) {
    const t = e.touches[0]
    if (!t) return
    if (e.type === 'touchstart') pointer.inside = false
    moveTo(t.clientX, t.clientY, e.target)
  }
  function onPointerDown(e: PointerEvent) {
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
    if (e.pointerType !== 'touch' && snowUnder(x, y)) {
      ball = { x, y, vx: 0, vy: 0, r: BALL_MIN, turn: 0, held: true }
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
    ball.vx = clamp(pointer.vx * 0.85, -1500, 1500)
    ball.vy = clamp(pointer.vy * 0.85, -1500, 1300)
    root.removeAttribute('data-snow-grab')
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
  let slow = 0

  function frame(now: number) {
    raf = requestAnimationFrame(frame)
    const gap = now - last
    if (gap < 12) return // 60 pictures a second are plenty on faster screens
    last = now
    if (now - lastScan > 160) {
      lastScan = now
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
    drawLand(now)
    drawAir()
  }

  const themeWatch = new MutationObserver(() => {
    ink = makeInk(root.dataset.theme === 'dark')
    landDirty = pileDirty = true
  })
  themeWatch.observe(root, { attributes: true, attributeFilter: ['data-theme'] })

  const passive = { passive: true } as const
  const early = { capture: true } as const
  window.addEventListener('resize', resize)
  window.addEventListener('pointermove', onPointerMove, passive)
  window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true })
  window.addEventListener('mousedown', onMouseDown, early)
  window.addEventListener('pointerup', letGo)
  window.addEventListener('pointercancel', letGo)
  window.addEventListener('blur', letGo)
  window.addEventListener('touchstart', onTouch, passive)
  window.addEventListener('touchmove', onTouch, passive)
  root.addEventListener('mouseleave', onLeave)
  resize()
  raf = requestAnimationFrame(frame)

  return () => {
    cancelAnimationFrame(raf)
    themeWatch.disconnect()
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
}
