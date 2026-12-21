import type { ReactNode } from 'react'

/**
 * The WhatsApp click-to-chat link, or the reason there is none. For vehicles and
 * birthdays the server gives the link; for a customer's own number the caller
 * builds it with whatsAppUrlFor (valid Indian mobile only).
 * Opening it sends nothing; a person presses Send in WhatsApp.
 */
export function WhatsAppLink({
  link,
  regNo,
  subject,
  closed = false,
  notYet = false,
  text = 'Open WhatsApp',
  className,
  noLinkText,
}: {
  link: string | null | undefined
  /** Registration number the message is about (for screen readers). */
  regNo?: string
  /** Anything else the message is about, for example a customer's name. */
  subject?: string
  closed?: boolean
  /** More than 20 days left: the server gives no link until reminders start, whatever number is known. */
  notYet?: boolean
  /** The visible content: words, or an icon with hidden words. */
  text?: ReactNode
  className?: string
  /** What to say when there is no link (replaces the vehicle wording). */
  noLinkText?: string
}) {
  const about = subject ?? regNo ?? ''
  // Only a WhatsApp click-to-chat address is ever linked.
  if (link && link.startsWith('https://wa.me/')) {
    return (
      <a href={link} target="_blank" rel="noopener noreferrer" className={className}>
        {text}
        {about && <span className="visually-hidden"> message for {about} (opens in a new tab)</span>}
      </a>
    )
  }
  if (noLinkText) return <span className="hint">{noLinkText}</span>
  if (notYet && !closed) return <span className="hint">No link yet: reminders start 20 days before the date.</span>
  return (
    <span className="hint">
      {closed ? 'No link (closed)' : 'No link: no valid Indian mobile number is known for this vehicle.'}
    </span>
  )
}
