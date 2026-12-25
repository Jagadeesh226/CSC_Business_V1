import type { NewPaymentMethod } from './types'

const TIME_ZONE = 'Asia/Kolkata'

const dateParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
})
const timeParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

/** 2026-11-21 or a full timestamp -> 21-11-2026 (India time). */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '-'
  // A plain calendar date has no time zone: do not shift it.
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (plain) return `${plain[3]}-${plain[2]}-${plain[1]}`
  const date = new Date(hasZone(value) ? value : `${value}Z`)
  if (Number.isNaN(date.getTime())) return '-'
  return dateParts.format(date).replace(/\//g, '-')
}

/** Timestamp -> 21-11-2026 14:30 (India time). */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '-'
  const date = new Date(hasZone(value) ? value : `${value}Z`)
  if (Number.isNaN(date.getTime())) return '-'
  return `${dateParts.format(date).replace(/\//g, '-')} ${timeParts.format(date)}`
}

/** Timestamp -> 14:30 (India time). */
export function formatTime(value: string | null | undefined): string {
  if (!value) return '-'
  const date = new Date(hasZone(value) ? value : `${value}Z`)
  if (Number.isNaN(date.getTime())) return '-'
  return timeParts.format(date)
}

// Timestamps without an offset are treated as UTC.
/** A timestamp string (with or without a zone; none means UTC) as epoch milliseconds, or null. */
export function timestampMs(value: string | null | undefined): number | null {
  if (!value) return null
  const t = new Date(hasZone(value) ? value : `${value}Z`).getTime()
  return Number.isNaN(t) ? null : t
}

function hasZone(value: string): boolean {
  return /(Z|[+-]\d{2}:?\d{2})$/.test(value)
}

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  // Former statuses: they can still appear in a job's history.
  in_progress: 'In progress',
  waiting_for_documents: 'Waiting for documents',
  submitted: 'Submitted',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status
}

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** "1234.5" -> "₹1,234.50" (Indian digit grouping). */
export function formatMoney(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '-'
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isNaN(n) ? '-' : rupees.format(n)
}

const PAYMENT_STATE_LABELS: Record<string, string> = {
  no_fees: 'No fees',
  unpaid: 'Unpaid',
  partial: 'Part paid',
  paid: 'Paid',
  overpaid: 'Overpaid',
}
export function paymentStateLabel(state: string): string {
  return PAYMENT_STATE_LABELS[state] ?? state
}

/** "3 hours ago", "2 days ago" (a timestamp without an offset is UTC). */
export function formatRelative(value: string | null | undefined, now: Date = new Date()): string {
  if (!value) return '-'
  const then = new Date(hasZone(value) ? value : `${value}Z`)
  if (Number.isNaN(then.getTime())) return '-'
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  const days = Math.floor(hours / 24)
  return `${days} ${days === 1 ? 'day' : 'days'} ago`
}

const isoDay = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })

/** Today's calendar date in India as YYYY-MM-DD. */
export function todayInIndia(now: Date = new Date()): string {
  return isoDay.format(now)
}

/** The last three are only for payments saved before 25 Dec 2026. */
const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
  bank_transfer: 'Bank transfer',
  cheque: 'Cheque',
  other: 'Other',
}
/** What staff can choose. */
export const PAYMENT_METHODS: NewPaymentMethod[] = ['cash', 'upi', 'card']
export function paymentMethodLabel(method: string): string {
  return PAYMENT_METHOD_LABELS[method] ?? method
}

const FEE_TYPE_LABELS: Record<string, string> = {
  expense: 'Expense',
  department: 'Department',
  // Receipts issued before 13 Dec 2026 keep the former type names.
  service: 'Service charge',
  third_party: 'Third-party fee',
}
/** A fee's label on a receipt: the snapshot's own label when it has one, else from its type. */
export function feeTypeLabel(feeType: string, label?: string | null): string {
  if (label) return label
  return FEE_TYPE_LABELS[feeType] ?? feeType
}
