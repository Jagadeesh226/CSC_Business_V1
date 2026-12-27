import { useEffect, useRef } from 'react'
import { useSnow } from '../lib/snow/choice'
import { setSnowNow } from '../lib/snow/handle'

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
        if (left || !air.current || !land.current) return
        const snow = startSnow({ air: air.current, land: land.current })
        stop = snow.stop
        setSnowNow(snow)
      },
      () => undefined, // no snow is not an error worth showing
    )
    document.documentElement.dataset.snow = ''
    return () => {
      left = true
      stop?.()
      setSnowNow(null)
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
