import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { motionAllowed } from '../lib/countUp'
import { throwPaper } from '../lib/paper'
import { Icon } from './Icon'

/** How long it stays, with its way out. */
export const HURRAY_MS = 2800
const WORD = [...'Hurray!']

/**
 * A big yellow "Hurray!" with flying paper when a job is completed. It never takes a click and goes away
 * by itself. Hidden from screen readers: the page says the same in its own status message.
 */
export function Hurray({ children }: { children: string }) {
  const [on, setOn] = useState(true)
  const paper = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const t = setTimeout(() => setOn(false), HURRAY_MS)
    const stop = paper.current && motionAllowed() ? throwPaper(paper.current) : undefined
    return () => {
      clearTimeout(t)
      stop?.()
    }
  }, [])
  if (!on) return null
  return createPortal(
    <div className="hurray" aria-hidden="true">
      <div className="hurray-rays" />
      <canvas ref={paper} />
      <div className="hurray-sign">
        <p className="hurray-word">
          {WORD.map((letter, i) => (
            // Each letter is drawn twice: a thick dark edge, and the yellow letter on it.
            <span key={i} data-letter={letter} style={{ '--i': i, '--from-middle': i - (WORD.length - 1) / 2 } as CSSProperties}>
              <b>{letter}</b>
            </span>
          ))}
        </p>
        <p className="hurray-what">
          <Icon name="check" />
          {children}
        </p>
      </div>
    </div>,
    document.body,
  )
}
