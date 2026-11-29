import { useEffect, useState } from 'react'
import { ApiError } from './api'
import type { ExpiryBucket, Vehicle, ExpiryType, ReminderStatus, VehicleCategory } from './types'

export const EXPIRY_TYPES: ExpiryType[] = ['insurance', 'pucc', 'fitness', 'tax', 'permit']
const EXPIRY_LABELS: Record<string, string> = {
  insurance: 'Insurance',
  pucc: 'PUCC',
  fitness: 'Fitness',
  tax: 'Road tax',
  permit: 'Permit',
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

/** "4:05" for a number of seconds. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** How often a running lookup is checked. A test can shorten it. */
export const pollConfig = { ms: 2500 }

/** A server timestamp as milliseconds (one without an offset is UTC). */
export function toMillis(value: string): number {
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`)
}

export const LOOKUP_STATUS_LABELS: Record<string, string> = {
  queued: 'Waiting for the vehicle portal',
  waiting_for_captcha: 'Needs a CAPTCHA',
  completed: 'Done',
  failed: 'Failed',
  expired: 'Expired (CAPTCHA not answered in time)',
}
export const lookupStatusLabel = (s: string) => LOOKUP_STATUS_LABELS[s] ?? s
export const lookupInProgress = (s: string) => s === 'queued' || s === 'waiting_for_captcha'

/** Chassis and engine numbers are masked in every list, whatever the server sent. */
export function maskedForList(v: Vehicle, value: string | null): string {
  if (!value) return '-'
  return v.identifiers_masked ? value : `****${value.slice(-4)}`
}
