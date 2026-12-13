import { formatDate, formatDateTime } from './format'

/** The centre works in India time (no daylight saving), so a picked time is read as IST. */
const IST_OFFSET = '+05:30'

/** A datetime-local value ("2026-12-14T10:30") read as India time -> ISO with offset, or null if invalid. */
export function istLocalToIso(local: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/.exec(local)
  if (!m) return null
  const iso = `${m[1]}T${m[2]}:${m[3] ?? '00'}${IST_OFFSET}`
  return Number.isNaN(Date.parse(iso)) ? null : iso
}

/** True when the picked time (read as India time) is still ahead. */
export function isFuture(local: string, now: Date = new Date()): boolean {
  const iso = istLocalToIso(local)
  return iso !== null && Date.parse(iso) > now.getTime()
}

/**
 * What the server will use when no follow-up time is picked: 10:00 India time on the due
 * date if that is still ahead, otherwise 24 hours from now.
 */
export function defaultFollowUp(dueDate: string | null | undefined, now: Date = new Date()): { at: Date; text: string } {
  if (dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    const due = new Date(`${dueDate}T10:00:00${IST_OFFSET}`)
    if (due.getTime() > now.getTime()) {
      return { at: due, text: `10:00 on the due date, ${formatDate(dueDate)}` }
    }
  }
  const at = new Date(now.getTime() + 24 * 60 * 60 * 1000)
  return { at, text: `in 24 hours, ${formatDateTime(at.toISOString())}` }
}

const istParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** A moment as a datetime-local value in India time ("2026-12-14T10:30"), for the picker's min and max. */
export function toIstLocal(date: Date): string {
  const p = Object.fromEntries(istParts.formatToParts(date).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000
/** The server refuses a follow-up more than a year ahead. */
export function isWithinYear(local: string, now: Date = new Date()): boolean {
  const iso = istLocalToIso(local)
  return iso !== null && Date.parse(iso) <= now.getTime() + YEAR_MS
}
export const followUpRange = (now: Date = new Date()) => ({ min: toIstLocal(now), max: toIstLocal(new Date(now.getTime() + YEAR_MS)) })
