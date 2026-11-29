/**
 * The WhatsApp click-to-chat link the server gave, or the reason there is none.
 * The link is never built here: the server decides (valid Indian mobile only).
 * Opening it sends nothing; a person presses Send in WhatsApp.
 */
export function WhatsAppLink({
  link,
  regNo,
  closed = false,
  notYet = false,
}: {
  link: string | null | undefined
  regNo: string
  closed?: boolean
  /** More than 30 days left: the server gives no link until reminders start, whatever number is known. */
  notYet?: boolean
}) {
  // Only a WhatsApp click-to-chat address from the server is ever linked.
  if (link && link.startsWith('https://wa.me/')) {
    return (
      <a href={link} target="_blank" rel="noopener noreferrer">
        Open WhatsApp{' '}<span className="visually-hidden">message for {regNo} (opens in a new tab)</span>
      </a>
    )
  }
  if (notYet && !closed) return <span className="hint">No link yet: reminders start 30 days before the date.</span>
  return (
    <span className="hint">
      {closed ? 'No link (closed)' : 'No link: no valid Indian mobile number is known for this vehicle.'}
    </span>
  )
}
