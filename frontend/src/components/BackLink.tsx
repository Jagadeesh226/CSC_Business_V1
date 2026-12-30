import type { MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { useBack } from '../lib/backTrail'

/** Back to the page the person came from ("Back to the job"), at the top of a page that is opened from several places. */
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
