import type { MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { useBack } from '../lib/backTrail'
import { Icon } from './Icon'

/** Back to the page the person came from, for when the work on this one is done: "Back to the job". */
export function BackButton({ className = 'btn' }: { className?: string }) {
  const back = useBack()
  return (
    <button type="button" className={className} disabled={back.to === null} onClick={back.go}>
      <Icon name="arrow-left" />
      <span>{back.label}</span>
    </button>
  )
}

/** The same as a link, at the top of a page that is opened from several places. */
export function BackLink() {
  const back = useBack()
  const onClick = (e: MouseEvent) => {
    // Another tab or window opens the address itself.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    back.go()
  }
  return (
    <Link to={back.to ?? '/'} onClick={onClick}>
      {back.label}
    </Link>
  )
}
