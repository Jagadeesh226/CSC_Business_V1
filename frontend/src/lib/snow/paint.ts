/** Drawing a snowball and a snowman on a canvas. */

export interface PaintedBall {
  x: number
  y: number
  r: number
  /** How far it has rolled, in radians. */
  turn: number
}

/** A snowman (or, without a head, a ball that lies in the snow) standing at x, y: the middle of its lower ball. */
export interface PaintedFigure extends PaintedBall {
  /** The head's size; 0 while it is only a ball. */
  head: number
  /** The head's middle, seen from the lower ball's middle. */
  headX: number
  headY: number
  /** Seconds since it was finished: face, scarf, arms and hat arrive one after another. */
  since: number
  lean: number
  /** 0 to 1 while it melts: it sinks into the snow, and the hat comes down with it. */
  melted: number
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

/** `depth` 1 for a ball in the hand; less for one that lies still, which is rounder and throws less shadow. */
export function paintBall(c: CanvasRenderingContext2D, b: PaintedBall, scale: number, depth = 1) {
  c.save()
  c.translate(b.x, b.y)
  c.shadowColor = `rgba(24, 48, 66, ${0.28 * depth})`
  c.shadowBlur = 10 * scale * depth
  c.shadowOffsetY = 4 * scale * depth
  const g = c.createRadialGradient(-b.r * 0.35, -b.r * 0.4, b.r * 0.1, 0, 0, b.r)
  g.addColorStop(0, '#ffffff')
  g.addColorStop(0.6, '#eff5f9')
  g.addColorStop(1, '#b9cfdf')
  c.fillStyle = g
  c.beginPath()
  // Slightly lumpy, so its rolling can be seen.
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2
    const r = b.r * (1 + (0.018 * Math.sin(a * 5) + 0.014 * Math.sin(a * 3 + 1.4)) * (depth < 1 ? 0.45 : 1))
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

export function paintFigure(c: CanvasRenderingContext2D, f: PaintedFigure, scale: number, dark: boolean) {
  const R = f.r
  const r = f.head
  const since = f.since
  c.save()
  c.translate(f.x, f.y + R * 0.8)
  c.rotate(f.lean)
  const m = clamp(f.melted, 0, 0.98)
  const wide = 1 - 0.4 * m * m
  const high = 1 - m
  c.scale(wide, high)
  c.translate(0, -R * 0.8)
  // The last of it fades, so nothing disappears at once.
  const left = clamp((1 - f.melted) / 0.14, 0, 1)
  c.globalAlpha = left
  /** 0 to 1 with a small overshoot, starting after a delay. */
  const pop = (after: number, takes = 0.34) => {
    const t = clamp((since - after) / takes, 0, 1)
    return t === 0 ? 0 : 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2
  }
  const wood = dark ? '#a77b54' : '#6b4a30'
  if (r > 0) {
    const arms = pop(0.42)
    c.strokeStyle = wood
    c.lineCap = 'round'
    c.lineWidth = Math.max(1.6, R * 0.1)
    for (const side of [-1, 1]) {
      c.save()
      c.translate(side * R * 0.82, -R * 0.3)
      c.scale(side * arms, arms)
      // One arm waves when it is finished.
      const wave = side === 1 && since > 0.7 && since < 3.4 ? Math.sin((since - 0.7) * 11) * 0.28 * (1 - (since - 0.7) / 2.7) : 0
      c.rotate(-0.55 - wave)
      c.beginPath()
      c.moveTo(0, 0)
      c.lineTo(R * 0.86, 0)
      c.moveTo(R * 0.6, 0)
      c.lineTo(R * 0.82, -R * 0.24)
      c.moveTo(R * 0.62, 0)
      c.lineTo(R * 0.86, R * 0.2)
      c.stroke()
      c.restore()
    }
  }
  paintBall(c, { x: 0, y: 0, r: R, turn: f.turn }, scale, 0.7)
  if (r <= 0) {
    c.restore()
    return
  }
  const coal = '#2b2f33'
  c.fillStyle = coal
  const buttons = pop(0.3)
  for (const at of [-0.22, 0.18]) {
    c.beginPath()
    c.arc(0, R * at, R * 0.085 * buttons, 0, 6.29)
    c.fill()
  }
  c.translate(f.headX, f.headY)
  paintBall(c, { x: 0, y: 0, r, turn: 0.6 }, scale, 0.5)

  // Scarf
  const scarf = pop(0.12)
  if (scarf > 0) {
    c.save()
    c.translate(0, r * 0.84)
    c.scale(scarf, 1)
    c.fillStyle = '#93391a'
    c.beginPath()
    c.moveTo(r * 0.3, 0)
    c.lineTo(r * 0.66, r * 0.02)
    c.lineTo(r * 0.78, r * 0.92)
    c.lineTo(r * 0.4, r * 0.98)
    c.closePath()
    c.fill()
    c.fillStyle = '#b94e28'
    c.beginPath()
    c.moveTo(-r * 0.86, -r * 0.2)
    c.quadraticCurveTo(0, r * 0.22, r * 0.86, -r * 0.2)
    c.quadraticCurveTo(r * 0.98, 0, r * 0.84, r * 0.14)
    c.quadraticCurveTo(0, r * 0.5, -r * 0.84, r * 0.14)
    c.quadraticCurveTo(-r * 0.98, 0, -r * 0.86, -r * 0.2)
    c.fill()
    c.restore()
  }

  // Face
  const face = pop(0.22)
  c.fillStyle = coal
  for (const side of [-1, 1]) {
    c.beginPath()
    c.arc(side * r * 0.3, -r * 0.16, r * 0.105 * face, 0, 6.29)
    c.fill()
  }
  for (const a of [-0.62, -0.3, 0, 0.3, 0.62]) {
    c.beginPath()
    c.arc(Math.sin(a) * r * 0.5 - r * 0.03, r * 0.06 + Math.cos(a) * r * 0.42, r * 0.055 * face, 0, 6.29)
    c.fill()
  }
  c.fillStyle = '#e2802c'
  c.beginPath()
  c.moveTo(-r * 0.06, -r * 0.02)
  c.quadraticCurveTo(r * 0.3 * face, r * 0.0, r * 0.82 * face, r * 0.2)
  c.quadraticCurveTo(r * 0.3 * face, r * 0.24, -r * 0.04, r * 0.2)
  c.closePath()
  c.fill()

  // Hat: it falls on last.
  const t = clamp((since - 0.5) / 0.42, 0, 1)
  if (t > 0) {
    const fall = t < 0.72 ? 1 - (t / 0.72) ** 2 : Math.sin(((t - 0.72) / 0.28) * Math.PI) * 0.09
    c.save()
    c.translate(0, -r * 0.74 - fall * r * 3.4)
    // A hat does not melt: it keeps its shape and slips a little.
    c.scale((1 - 0.15 * m) / wide, (1 - 0.3 * m) / high)
    c.rotate(-0.1 - fall * 0.35 - m * 0.3)
    c.globalAlpha = Math.min(left, t * 5)
    c.fillStyle = dark ? '#3c8a7c' : '#24493f'
    c.beginPath()
    c.moveTo(-r * 0.54, 0)
    c.lineTo(-r * 0.6, -r * 0.86)
    c.quadraticCurveTo(0, -r * 1.0, r * 0.6, -r * 0.86)
    c.lineTo(r * 0.54, 0)
    c.closePath()
    c.fill()
    c.fillStyle = '#e3ab35'
    c.beginPath()
    c.moveTo(-r * 0.555, -r * 0.3)
    c.quadraticCurveTo(0, -r * 0.2, r * 0.555, -r * 0.3)
    c.lineTo(r * 0.54, -r * 0.06)
    c.quadraticCurveTo(0, r * 0.06, -r * 0.54, -r * 0.06)
    c.closePath()
    c.fill()
    c.fillStyle = dark ? '#3c8a7c' : '#1d3c34'
    c.beginPath()
    c.ellipse(0, 0, r * 0.94, r * 0.17, 0, 0, 6.29)
    c.fill()
    c.restore()
  }
  c.restore()
}

/** A drop of meltwater hanging from, or falling off, a snowy edge. */
export function paintDrop(c: CanvasRenderingContext2D, x: number, y: number, size: number) {
  c.beginPath()
  c.moveTo(x, y - size * 1.5)
  c.quadraticCurveTo(x + size * 0.62, y - size * 0.35, x + size * 0.5, y)
  c.arc(x, y, size * 0.5, 0, Math.PI)
  c.quadraticCurveTo(x - size * 0.62, y - size * 0.35, x, y - size * 1.5)
  c.fill()
}
