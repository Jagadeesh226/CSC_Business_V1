import type { NewPaymentMethod } from './types'

/** Spaces and dashes are typed for readability and are not part of a code; codes are stored upper-case. */
export function normaliseReference(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase()
}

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
    hint: 'The 12-digit UPI reference number. Spaces and dashes are ignored.',
    error: 'A UPI transaction ID must be exactly 12 digits.',
    valid: (v) => /^\d{12}$/.test(v),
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
