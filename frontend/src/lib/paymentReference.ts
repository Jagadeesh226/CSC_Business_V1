import type { ChangeEvent } from 'react'
import type { NewPaymentMethod } from './types'

/** Spaces and dashes are typed for readability and are not part of a code; codes are stored upper-case. */
export function normaliseReference(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase()
}

export const UPI_DIGITS = 12

interface Rule {
  label: string
  hint: string
  error: string
  valid: (v: string) => boolean
}

const ALNUM = /^[A-Za-z0-9]+$/

/** The same rules as the server. Cash has none (no reference field). */
export const REFERENCE_RULES: Partial<Record<NewPaymentMethod, Rule>> = {
  upi: {
    label: 'UPI transaction ID (12 digits)',
    hint: 'The 12-digit UPI reference number (UTR).',
    error: 'A UPI transaction ID must be exactly 12 digits.',
    valid: (v) => v.length === UPI_DIGITS && /^\d+$/.test(v),
  },
  card: {
    label: 'Card approval code (6 letters or digits)',
    hint: 'The approval code on the card-machine slip. Spaces and dashes are ignored.',
    error: 'A card approval code must be exactly 6 letters or digits.',
    valid: (v) => v.length === 6 && ALNUM.test(v),
  },
}

/** An error message, or undefined when the reference is acceptable (or not needed). */
export function referenceError(method: NewPaymentMethod, raw: string): string | undefined {
  const rule = REFERENCE_RULES[method]
  if (!rule) return undefined
  return rule.valid(normaliseReference(raw)) ? undefined : rule.error
}

/**
 * What the UPI box holds after a change: digits only, and never more than 12.
 * One digit too many while typing is simply not taken. A longer number that was
 * pasted (the app's own T... number instead of the UTR) is not cut to 12, which
 * would save a wrong ID: the box stays as it was and `problem` says why.
 * The box is written here too, so the cursor stays where the person is typing.
 */
export function upiTyped(e: ChangeEvent<HTMLInputElement>, before: string): { value: string; problem?: string } {
  const box = e.target
  const typed = box.value
  const digits = typed.replace(/\D/g, '')
  const fits = digits.length <= UPI_DIGITS
  const value = fits ? digits : before
  if (typed !== value) {
    const left = typed.slice(0, box.selectionStart ?? typed.length).replace(/\D/g, '').length
    const caret = Math.max(0, left - (digits.length - value.length))
    box.value = value
    box.setSelectionRange(caret, caret)
  }
  if (fits || digits.length === before.length + 1) return { value }
  return { value, problem: `That number has ${digits.length} digits. A UPI transaction ID has ${UPI_DIGITS}.` }
}
