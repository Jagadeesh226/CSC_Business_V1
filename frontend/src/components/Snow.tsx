import { useEffect, useRef } from 'react'
import { useSnow } from '../lib/snow/choice'

/** The winter snow over every page. Decoration only: it is hidden from screen readers and never takes a click. */
export function Snow() {
  const { on } = useSnow()
  return on ? <SnowCanvases /> : null
}

function SnowCanvases() {
  const air = useRef<HTMLCanvasElement>(null)
  const land = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (typeof CanvasRenderingContext2D === 'undefined') return
    let stop: (() => void) | undefined
    let left = false
    // Loaded after the page itself, so the snow never delays the work.
    void import('../lib/snow/engine').then(
      ({ startSnow }) => {
        if (!left && air.current && land.current) stop = startSnow({ air: air.current, land: land.current })
      },
      () => undefined, // no snow is not an error worth showing
    )
    document.documentElement.dataset.snow = ''
    return () => {
      left = true
      stop?.()
      delete document.documentElement.dataset.snow
    }
  }, [])
  return (
    <>
      <div className="snow-land" aria-hidden="true">
        <canvas ref={land} />
      </div>
      <canvas ref={air} className="snow-air" aria-hidden="true" />
    </>
  )
}
