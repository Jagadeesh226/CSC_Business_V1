import { useEffect, useRef } from 'react'
import { useSnow } from '../lib/snow/choice'
import { setSnowNow } from '../lib/snow/handle'

/** The winter snow behind every page and on the edges of its cards. Decoration only: it is hidden from screen readers and never takes a click. */
export function Snow() {
  const { on } = useSnow()
  return on ? <SnowCanvases /> : null
}

function SnowCanvases() {
  const sky = useRef<HTMLCanvasElement>(null)
  const air = useRef<HTMLCanvasElement>(null)
  const land = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (typeof CanvasRenderingContext2D === 'undefined') return
    let stop: (() => void) | undefined
    let left = false
    // Loaded after the page itself, so the snow never delays the work.
    void import('../lib/snow/engine').then(
      ({ startSnow }) => {
        if (left || !sky.current || !air.current || !land.current) return
        const snow = startSnow({ sky: sky.current, air: air.current, land: land.current })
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
      <canvas ref={sky} className="snow-sky" aria-hidden="true" />
      {/* The snow on each card is put in here by the engine, and scrolls with the page like the card itself. */}
      <div ref={land} className="snow-land" aria-hidden="true" />
      <canvas ref={air} className="snow-air" aria-hidden="true" />
    </>
  )
}

/**
 * Goes into a block that stays put while the page scrolls (the tab row, the picture beside a form): the snow on
 * what is in that block is fastened to this instead of to the page, so the two never part.
 */
export function SnowHold() {
  return <div className="snow-hold" aria-hidden="true" />
}
