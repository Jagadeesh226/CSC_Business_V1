import { monthName } from './performance'

/** The periods of the reports. Each ends today at the latest, except the dates someone chose. */
export const PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'dates', label: 'Choose dates' },
] as const
export type PeriodKey = (typeof PERIODS)[number]['key']
export interface Period {
  from: string
  to: string
}

const MAX_DAYS = 366
export const EARLIEST = '2000-01-01'
export const LATEST = '2099-12-31'
const DATE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000

const utc = (iso: string) => Date.parse(`${iso}T00:00:00Z`)
export const daysLater = (iso: string, by: number) => new Date(utc(iso) + by * DAY_MS).toISOString().slice(0, 10)
/** How many days, both ends included. */
export const daysIn = ({ from, to }: Period) => (utc(to) - utc(from)) / DAY_MS + 1

export function periodProblems({ from, to }: Period): { from?: string; to?: string } {
  const errors: { from?: string; to?: string } = {}
  const valid = (day: string) => DATE.test(day) && !Number.isNaN(utc(day))
  if (!valid(from)) errors.from = 'Choose the first day.'
  else if (from < EARLIEST || from > LATEST) errors.from = 'Use a date between 2000 and 2099.'
  if (!valid(to)) errors.to = 'Choose the last day.'
  else if (to < EARLIEST || to > LATEST) errors.to = 'Use a date between 2000 and 2099.'
  if (!errors.from && !errors.to) {
    if (from > to) errors.to = 'The last day must be on or after the first day.'
    else if (daysIn({ from, to }) > MAX_DAYS) errors.to = `Choose a period of at most ${MAX_DAYS} days.`
  }
  return errors
}

/** The days of a period that is not chosen by hand. Weeks start on Monday. */
export function periodOf(key: Exclude<PeriodKey, 'dates'>, today: string): Period {
  const monthStart = `${today.slice(0, 8)}01`
  switch (key) {
    case 'today':
      return { from: today, to: today }
    case 'week':
      return { from: daysLater(today, -((new Date(utc(today)).getUTCDay() + 6) % 7)), to: today }
    case 'month':
      return { from: monthStart, to: today }
    case 'last_month': {
      const to = daysLater(monthStart, -1)
      return { from: `${to.slice(0, 8)}01`, to }
    }
  }
}

/** What the address says; anything wrong in it is this month. */
export function periodFrom(params: URLSearchParams, today: string): { key: PeriodKey; period: Period } {
  const key = PERIODS.find((p) => p.key === params.get('period'))?.key ?? 'month'
  if (key !== 'dates') return { key, period: periodOf(key, today) }
  const chosen = { from: params.get('from') ?? '', to: params.get('to') ?? '' }
  const problems = periodProblems(chosen)
  return problems.from || problems.to ? { key: 'month', period: periodOf('month', today) } : { key, period: chosen }
}

/** '1 to 28 December 2026', '28 December 2026', '30 November to 2 December 2026'. */
export function periodText({ from, to }: Period): string {
  const day = (iso: string) => Number(iso.slice(8))
  const year = (iso: string) => iso.slice(0, 4)
  const end = `${day(to)} ${monthName(to)} ${year(to)}`
  if (from === to) return end
  if (from.slice(0, 7) === to.slice(0, 7)) return `${day(from)} to ${end}`
  return `${day(from)} ${monthName(from)}${year(from) === year(to) ? '' : ` ${year(from)}`} to ${end}`
}
