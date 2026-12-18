import { useEffect, useState } from 'react'
import { ApiError } from './api'
import type { ExpiryBucket, ExpiryType, ReminderStatus, VehicleCategory } from './types'

export const EXPIRY_TYPES: ExpiryType[] = ['insurance', 'pucc', 'fitness', 'tax', 'permit', 'national_permit']
const EXPIRY_LABELS: Record<string, string> = {
  insurance: 'Insurance',
  pucc: 'PUCC',
  fitness: 'Fitness',
  tax: 'Road tax',
  permit: 'Permit',
  national_permit: 'National permit',
}
export const expiryLabel = (type: string) => EXPIRY_LABELS[type] ?? type

export const CATEGORIES: [VehicleCategory, string][] = [
  ['two_wheeler', 'Two-wheeler'],
  ['private_four_wheeler', 'Private four-wheeler'],
  ['commercial', 'Commercial'],
  ['other', 'Other'],
]
export const categoryLabel = (c: string) => CATEGORIES.find(([v]) => v === c)?.[1] ?? c

export const BUCKETS: [ExpiryBucket, string][] = [
  ['expired', 'Expired'],
  ['0_7', '0 to 7 days'],
  ['8_15', '8 to 15 days'],
  ['16_30', '16 to 30 days'],
  ['over_30', 'More than 30 days'],
]
export const bucketLabel = (b: string) => BUCKETS.find(([v]) => v === b)?.[1] ?? b

export const REMINDER_STATUSES: [ReminderStatus | 'all', string][] = [
  ['open', 'Open (to send)'],
  ['ready_to_send', 'Ready to send (has WhatsApp link)'],
  ['pending', 'No WhatsApp number yet'],
  ['done', 'Done'],
  ['dismissed', 'Dismissed'],
  ['superseded', 'Replaced by a new date'],
  ['all', 'Any'],
]
export const reminderStatusLabel = (s: string) => REMINDER_STATUSES.find(([v]) => v === s)?.[1] ?? s

/** "5 days left", "today", "3 days ago". */
export function daysText(days: number | null | undefined): string {
  if (days === null || days === undefined) return '-'
  if (days === 0) return 'today'
  const n = Math.abs(days)
  const unit = n === 1 ? 'day' : 'days'
  return days > 0 ? `${n} ${unit} left` : `expired ${n} ${unit} ago`
}

export const SOURCE_LABELS: Record<string, string> = { manual: 'Typed by staff', document: 'From a document', lookup: 'From a lookup' }
export const sourceLabel = (s: string | null | undefined) => (s ? (SOURCE_LABELS[s] ?? s) : '-')

/** The server's own words for a refusal (403 keeps its reason in `detail`), else the message. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.kind === 'forbidden' && err.detail ? err.detail : err.message
  return 'Something went wrong. Please try again.'
}

/** The current time, refreshed every `ms` (for countdowns). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

/** A server timestamp as milliseconds (one without an offset is UTC). */
export function toMillis(value: string): number {
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`)
}

/** The vehicle documents that can be uploaded on a vehicle's page, in the order offered (RC first). */
export type UploadKind = 'registration_certificate' | 'vehicle_status_screenshot' | 'insurance' | 'puc' | 'permit' | 'fitness' | 'tax_receipt'
export const UPLOAD_KINDS: { kind: UploadKind; label: string }[] = [
  { kind: 'registration_certificate', label: 'RC' },
  { kind: 'vehicle_status_screenshot', label: 'Vehicle status screenshot' },
  { kind: 'insurance', label: 'Insurance' },
  { kind: 'puc', label: 'PUC' },
  { kind: 'permit', label: 'Permit' },
  { kind: 'fitness', label: 'Fitness' },
  { kind: 'tax_receipt', label: 'Tax receipt' },
]

/** The vehicle role of a document type, as the catalogue names it. */
export const VEHICLE_ROLE_LABEL: Record<UploadKind, string> = {
  registration_certificate: 'Registration certificate',
  vehicle_status_screenshot: 'Vehicle status screenshot',
  insurance: 'Insurance policy',
  puc: 'PUC certificate',
  permit: 'Permit',
  fitness: 'Fitness certificate',
  tax_receipt: 'Tax receipt',
}
export const vehicleRoleLabel = (role: string | null | undefined): string => (role ? (VEHICLE_ROLE_LABEL[role as UploadKind] ?? role) : '-')

/** The OCR fields a document type with this vehicle role must have: the number, and the date the document gives. */
export const ROLE_OCR_FIELDS: Record<UploadKind, [string, string][]> = {
  registration_certificate: [['registration_number', 'Registration number']],
  vehicle_status_screenshot: [['registration_number', 'Registration number']],
  insurance: [['registration_number', 'Registration number'], ['insurance_valid_until', 'Insurance valid until']],
  puc: [['registration_number', 'Registration number'], ['pucc_valid_until', 'PUCC valid until']],
  permit: [['registration_number', 'Registration number'], ['permit_valid_until', 'Permit valid until'], ['national_permit_valid_until', 'National permit valid until']],
  fitness: [['registration_number', 'Registration number'], ['fitness_valid_until', 'Fitness valid until']],
  tax_receipt: [['registration_number', 'Registration number'], ['tax_valid_until', 'Tax valid until']],
}

/** The document type to upload a kind with: the one with that vehicle role (the server reads by role only). */
export function typeForKind<T extends { id: number; vehicle_role?: string | null }>(types: T[] | undefined, kind: UploadKind): T | undefined {
  return types?.find((t) => t.vehicle_role === kind)
}

/** Said after saving a vehicle when the document's registration number was not the one staff typed. */
export function documentNumberWarning(v: { registration_number: string; document_registration_number?: string | null }): string | null {
  const read = v.document_registration_number
  if (!read) return null
  return `The document says ${read}; you typed ${v.registration_number}. Its dates were saved as typed by staff; check the document's reading.`
}

/** Every kind of vehicle reading, as people name it (the readings queue and the vehicle page). */
export const READING_KIND_LABEL: Record<string, string> = {
  registration_certificate: 'Registration certificate',
  vehicle_status_screenshot: 'Status screenshot',
  insurance: 'Insurance policy',
  puc: 'PUC certificate',
  permit: 'Permit',
  fitness: 'Fitness certificate',
  tax_receipt: 'Tax receipt',
}
export const readingKindLabel = (kind: string | null | undefined): string => (kind ? (READING_KIND_LABEL[kind] ?? kind) : '')
