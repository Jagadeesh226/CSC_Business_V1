/** Pieces of paper thrown up from behind the word "Hurray!": they fly out, flutter down and fade. */
const COLOURS = ['#ffc92b', '#ffc92b', '#ffe07a', '#f2a900', '#fff3c4', '#1c9c87', '#e0673c']
const PIECES = 130
const LASTS = 2.7

interface Piece {
  x: number
  y: number
  vx: number
  vy: number
  w: number
  h: number
  turn: number
  spin: number
  /** Where it is in its flutter, and how fast. */
  flip: number
  flipSpeed: number
  colour: string
}

const rand = (a: number, b: number) => a + Math.random() * (b - a)

/** Draws on a canvas that fills the window. Returns a function that stops it. */
export function throwPaper(canvas: HTMLCanvasElement): () => void {
  const c = canvas.getContext('2d')
  if (!c) return () => {}
  const W = window.innerWidth
  const H = window.innerHeight
  const scale = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.round(W * scale)
  canvas.height = Math.round(H * scale)
  c.scale(scale, scale)
  const wide = Math.min(W, 900)
  const pieces: Piece[] = Array.from({ length: Math.round(PIECES * Math.min(1, 0.45 + W / 1600)) }, () => {
    const out = rand(-1, 1)
    return {
      x: W / 2 + out * wide * 0.16,
      y: H * 0.38 + rand(-16, 30),
      vx: out * wide * rand(0.5, 1.25),
      vy: -rand(180, 760) * (1 - Math.abs(out) * 0.35),
      w: rand(6, 11),
      h: rand(9, 17),
      turn: rand(0, 6.28),
      spin: rand(-5, 5),
      flip: rand(0, 6.28),
      flipSpeed: rand(5, 11),
      colour: COLOURS[Math.floor(Math.random() * COLOURS.length)],
    }
  })
  let raf = 0
  let last = performance.now()
  let time = 0
  const frame = (now: number) => {
    const dt = Math.min(0.04, (now - last) / 1000)
    last = now
    time += dt
    c.clearRect(0, 0, W, H)
    if (time > LASTS) return
    raf = requestAnimationFrame(frame)
    c.globalAlpha = Math.min(1, (LASTS - time) / 0.8)
    for (const p of pieces) {
      p.vx *= Math.exp(-dt * 1.7)
      p.vy = p.vy * Math.exp(-dt * 1.5) + 620 * dt
      p.flip += p.flipSpeed * dt
      p.x += (p.vx + Math.sin(p.flip * 0.5) * 34) * dt
      p.y += p.vy * dt
      p.turn += p.spin * dt
      c.save()
      c.translate(p.x, p.y)
      c.rotate(p.turn)
      c.scale(1, Math.cos(p.flip))
      c.fillStyle = p.colour
      c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h)
      c.restore()
    }
  }
  raf = requestAnimationFrame(frame)
  return () => cancelAnimationFrame(raf)
}
