/**
 * A WhatsApp click-to-chat address for a customer's mobile number, or null when
 * there is no valid Indian mobile (10 digits starting 6 to 9, with or without
 * 91, +91 or a leading 0). Opening it sends nothing; a person presses Send.
 */
export function whatsAppUrlFor(phone: string | null | undefined): string | null {
  if (!phone) return null
  let digits = phone.replace(/\D/g, '')
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2)
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  return /^[6-9]\d{9}$/.test(digits) ? `https://wa.me/91${digits}` : null
}
