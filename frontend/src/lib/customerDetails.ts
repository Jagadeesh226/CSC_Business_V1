import { sameName } from './sameName'
import type { Customer, CustomerField, OcrField } from './types'

/** The customer's details a document can give, in the order they are shown. */
export const CUSTOMER_FIELDS: { key: CustomerField; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'phone', label: 'Mobile number' },
  { key: 'email', label: 'Email' },
  { key: 'date_of_birth', label: 'Date of birth' },
  { key: 'address', label: 'Address' },
]

const ALIASES: Record<CustomerField, string[]> = {
  name: ['full_name', 'customer_name'],
  phone: ['mobile', 'mobile_number', 'phone_number'],
  email: ['email_address'],
  address: ['full_address'],
  date_of_birth: ['dob', 'birth_date'],
}

/** The field of a document that holds this detail: an exact key or a well-known other name for it, else none. */
export function sourceFor(field: CustomerField, fields: OcrField[]): string {
  return fields.find((f) => !f.sensitive && (f.key === field || ALIASES[field].includes(f.key)))?.key ?? ''
}

/** "14/08/1991", "14-8-1991" or "1991-08-14" as 1991-08-14; null when it is no date. */
export function isoDate(text: string): string | null {
  const t = text.trim()
  const dayFirst = /^(\d{1,2})[/.\s-](\d{1,2})[/.\s-](\d{4})$/.exec(t)
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t)
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]].map(Number) : dayFirst ? [dayFirst[3], dayFirst[2], dayFirst[1]].map(Number) : [0, 0, 0]
  const date = new Date(Date.UTC(y, m - 1, d))
  if (y < 1900 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null
  return date.toISOString().slice(0, 10)
}

/** Good enough to save without a person choosing it: whole numbers, real dates, more than a scrap of an address. */
export function looksRight(field: CustomerField, value: string): boolean {
  const v = value.trim()
  if (field === 'phone') return /^\+?[\d ()-]+$/.test(v) && /^\d{10,13}$/.test(v.replace(/\D/g, ''))
  if (field === 'email') return /^\S+@\S+\.\S+$/.test(v)
  if (field === 'date_of_birth') return isoDate(v) !== null
  return v.length >= (field === 'address' ? 8 : 1)
}

export const isBlank = (customer: Customer, field: CustomerField): boolean => !(customer[field] ?? '').trim()

/** The document names someone, and it is not this customer (a tenant's card on the owner's job). */
export function isAnotherPersons(customer: Customer, fields: OcrField[], valueOf: (f: OcrField) => string): boolean {
  const key = sourceFor('name', fields)
  const field = fields.find((f) => f.key === key)
  const name = field ? valueOf(field).trim() : ''
  return name !== '' && !sameName(customer.name, name)
}
