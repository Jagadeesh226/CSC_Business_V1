import { useBack } from '../lib/backTrail'
import { Icon } from './Icon'

/**
 * Back to the page the person came from. In the app's frame (computers only,
 * owner 30 Dec 2026) it only says "Back" (where to is in its name and tooltip);
 * `full` writes it out.
 */
export function BackButton({ className = 'btn', full = false }: { className?: string; full?: boolean }) {
  const back = useBack()
  return (
    <button type="button" className={className} disabled={back.to === null} aria-label={back.label} title={full ? undefined : back.label} onClick={back.go}>
      <Icon name="arrow-left" />
      <span>{full ? back.label : 'Back'}</span>
    </button>
  )
}
