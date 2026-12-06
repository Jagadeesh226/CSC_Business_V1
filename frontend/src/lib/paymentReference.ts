import type { PaymentMethod } from './types'

/**
 * Spaces and dashes are typed for readability and are not part of a code, and codes are
 * stored upper-case. "Other" is free text and is sent trimmed, exactly as typed.
 */
export function normaliseReference(method: PaymentMethod, raw: string): string {
  if (method === 'other') return raw.trim()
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
export const REFERENCE_RULES: Partial<Record<PaymentMethod, Rule>> = {
  upi: {
    label: 'UPI transaction ID (12 digits)',
    hint: 'The 12-digit UPI reference number. Spaces and dashes are ignored.',
    error: 'A UPI transaction ID must be exactly 12 digits.',
    valid: (v) => /^\d{12}$/.test(v),
  },
  cheque: {
    label: 'Cheque number (6 digits)',
    hint: 'The 6-digit cheque number. Spaces and dashes are ignored.',
    error: 'A cheque number must be exactly 6 digits.',
    valid: (v) => /^\d{6}$/.test(v),
  },
  card: {
    label: 'Card approval code (6 letters or digits)',
    hint: 'The approval code on the card-machine slip. Spaces and dashes are ignored.',
    error: 'A card approval code must be exactly 6 letters or digits.',
    valid: (v) => v.length === 6 && ALNUM.test(v),
  },
  bank_transfer: {
    label: 'Bank transfer reference (12 to 22 letters or digits)',
    hint: 'The bank reference (UTR) of the transfer. Spaces and dashes are ignored.',
    error: 'A bank transfer reference (UTR) must be 12 to 22 letters or digits.',
    valid: (v) => v.length >= 12 && v.length <= 22 && ALNUM.test(v),
  },
  other: {
    label: 'Transaction reference',
    hint: 'Required: any reference that identifies this payment. It is saved as you type it.',
    error: 'Enter a reference for this payment.',
    valid: (v) => v.length > 0,
  },
}

/** An error message, or undefined when the reference is acceptable (or not needed). */
export function referenceError(method: PaymentMethod, raw: string): string | undefined {
  const rule = REFERENCE_RULES[method]
  if (!rule) return undefined
  return rule.valid(normaliseReference(method, raw)) ? undefined : rule.error
}
