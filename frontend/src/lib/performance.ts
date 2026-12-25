import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from './api'
import { formatMoney } from './format'
import { useVisiblePolling } from './hooks'
import type { DayWinners, Leaderboard, LeaderboardEntry, LeaderboardPeriod, PayRead, PayState, Targets } from './types'

/** Numbers of finished jobs on screen are fetched again this often (only while the tab is visible). */
export const REFRESH_MS = 60_000

/** Every query about targets, places and bonuses starts with this key. */
export const PERFORMANCE_KEY = ['performance'] as const

/** The signed-in employee's own progress. */
export function useMyPerformance() {
  const query = useQuery({ queryKey: [...PERFORMANCE_KEY, 'me'], queryFn: () => api.get('/api/v1/performance/me') })
  useRefresh(query.refetch)
  return query
}

export function useLeaderboard(period: LeaderboardPeriod) {
  const query = useQuery({
    queryKey: [...PERFORMANCE_KEY, 'leaderboard', period],
    queryFn: () => api.get('/api/v1/performance/leaderboard', { query: { period } }),
    placeholderData: keepPreviousData,
  })
  useRefresh(query.refetch)
  return query
}

/** The targets and the bonus of this month, for everybody to see. */
export const useTargets = () => useQuery({ queryKey: [...PERFORMANCE_KEY, 'targets'], queryFn: () => api.get('/api/v1/performance/targets') })

/** Admins: every employee in a month (this month when none is given). */
export function useEmployees(month: string | undefined) {
  const query = useQuery({
    queryKey: [...PERFORMANCE_KEY, 'employees', month ?? 'now'],
    queryFn: () => api.get('/api/v1/performance/employees', { query: { month } }),
    placeholderData: keepPreviousData,
  })
  useRefresh(query.refetch)
  return query
}

/** One employee in a month: for admins, and for the employee themselves. */
export function useEmployeeMonth(userId: number, month: string | undefined) {
  return useQuery({
    queryKey: [...PERFORMANCE_KEY, 'employee', userId, month ?? 'now'],
    queryFn: () => api.get('/api/v1/performance/employees/{user_id}', { params: { user_id: userId }, query: { month } }),
    placeholderData: keepPreviousData,
  })
}

/** Fetches again every minute; a fetch that is already running is left alone. */
export function useRefresh(refetch: (options: { cancelRefetch: boolean }) => unknown) {
  useVisiblePolling(() => void refetch({ cancelRefetch: false }), REFRESH_MS)
}

// ---------- days and months ----------

const at = (iso: string) => new Date(`${iso.length === 7 ? `${iso}-01` : iso}T00:00:00Z`)
const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options })
const MONTH = part({ month: 'long' })
const WEEKDAY = part({ weekday: 'short' })

/** '2026-12' (or a day in it) -> 'December'. */
export const monthName = (iso: string) => MONTH.format(at(iso))
/** '2026-12' (or a day in it) -> 'December 2026'. */
export const monthLabel = (iso: string) => `${monthName(iso)} ${iso.slice(0, 4)}`
/** '2026-12-24' -> 'Thu 24 December'. */
export const dayLabel = (day: string) => `${WEEKDAY.format(at(day))} ${Number(day.slice(8))} ${monthName(day)}`

/** '2026-12' moved by whole months: (…, -1) -> '2026-11'. */
export function shiftMonth(month: string, by: number): string {
  const d = at(month.slice(0, 7))
  d.setUTCMonth(d.getUTCMonth() + by)
  return d.toISOString().slice(0, 7)
}

/** The day before: '2026-12-01' -> '2026-11-30'. */
export function dayBefore(day: string): string {
  const d = at(day)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/** Every day of a month, also those still to come. */
export function daysOf(month: string): string[] {
  const last = at(shiftMonth(month, 1))
  last.setUTCDate(0)
  return Array.from({ length: last.getUTCDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)
}

const MONTH_PATTERN = /^20\d{2}-(0[1-9]|1[0-2])$/
/** A month from the address bar, or undefined when it is not one or has not begun. */
export function monthParam(value: string | null, today: string): string | undefined {
  return value && MONTH_PATTERN.test(value) && value <= today.slice(0, 7) ? value : undefined
}

// ---------- words ----------

export const jobsText = (n: number) => `${n} ${n === 1 ? 'job' : 'jobs'}`

/** 1 -> '1st', 12 -> '12th', 23 -> '23rd'. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13
  return `${n}${teen ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`
}

/** 'Asha', 'Asha and Ravi', 'Asha, Ravi and Meena', 'Asha, Ravi and 3 others'. */
export function namesText(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length > 3) return `${names[0]}, ${names[1]} and ${names.length - 2} others`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** '2000.00' -> '₹2,000', '10.50' -> '₹10.50': whole rupees without the paise. */
export const rupees = (amount: string | number | null | undefined) => formatMoney(amount).replace(/\.00$/, '')

/** 'Target: 20 jobs a day, 500 a month. Bonus: ₹2,000 for 500 jobs.' */
export function targetsText(t: Targets): string {
  const rule = bonusRuleText(t)
  return `Target: ${jobsText(t.daily_target)} a day, ${t.monthly_target} a month. ${rule ? `Bonus: ${rule}.` : 'No bonus amount set.'}`
}

/** '₹2,000 for 500 jobs, plus ₹10 for every job above'; null while no amount is set. */
export function bonusRuleText(t: Targets): string | null {
  if (t.bonus_amount === null) return null
  const extra = t.extra_per_job === null ? '' : `, plus ${rupees(t.extra_per_job)} for every job above`
  return `${rupees(t.bonus_amount)} for ${jobsText(t.monthly_target)}${extra}`
}

const AMOUNT = /^\d{1,9}(\.\d{1,2})?$/
/** What someone typed as an amount: '₹2,000' and '2 000' are 2000. */
export const cleanAmount = (typed: string) => typed.replace(/[₹,\s]/g, '')
/** What is wrong with an amount, or undefined. */
export function amountProblem(typed: string, { zero = false } = {}): string | undefined {
  const amount = cleanAmount(typed)
  return AMOUNT.test(amount) && (zero || Number(amount) > 0) ? undefined : 'Enter an amount in rupees, for example 2000.'
}
/** Amounts added up in paise, so nothing is lost: ('15000.00', '500', '0.50') -> '15500.50'. */
export function addAmounts(...amounts: string[]): string {
  const paise = amounts.reduce((sum, a) => sum + Math.round(Number(a) * 100), 0)
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`
}
/** An amount from the server as it goes into a field: '2000.00' -> '2000'. */
export const amountInput = (amount: string | null) => (amount ?? '').replace(/\.00$/, '')

/** 'Salary ₹15,000 + bonus ₹500 + extra ₹250', without the parts that are nothing. */
export function payParts(p: PayRead): string {
  const parts = [['salary', p.salary], ['bonus', p.bonus], ['extra', p.extra]].filter(([, amount]) => Number(amount) > 0)
  const text = parts.map(([word, amount]) => `${word} ${rupees(amount)}`).join(' + ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Paid before the month was over, and the target reached after that. */
export const bonusMissing = (pay: PayState) => pay.paid !== null && Number(pay.paid.bonus) === 0 && Number(pay.bonus) > 0

// ---------- places ----------

const names = (entries: LeaderboardEntry[]) => namesText(entries.map((e) => e.user.name))

function whenText(board: Leaderboard): string {
  if (board.period === 'today') return 'today'
  return board.period === 'this_month' ? 'this month' : `in ${monthName(board.date_from)}`
}

/** Nobody has finished a job in the period yet. */
export function nobodyText(board: Leaderboard): string {
  if (board.period === 'last_month') return `No jobs were finished in ${monthName(board.date_from)}.`
  return `No jobs finished yet ${whenText(board)}. The first one takes the lead.`
}

/**
 * One line that says where someone stands and what is next: "You are 2nd today. 5 more jobs
 * to catch Asha Rao." For someone who is not on the board (an admin) it is about the leader.
 */
export function standingText(board: Leaderboard, userId: number | undefined): string {
  const placed = board.items.filter((i) => i.place !== null)
  if (placed.length === 0) return nobodyText(board)
  const when = whenText(board)
  const over = board.period === 'last_month'
  const mine = board.items.find((i) => i.user.id === userId)
  if (!mine) return leaderText(placed, when, over)
  if (mine.place === null) return over ? `You finished no jobs ${when}.` : `Finish a job to get on the board ${when}.`

  const place = ordinal(mine.place)
  const level = placed.filter((i) => i.place === mine.place && i.user.id !== mine.user.id)
  const shared = level.length > 0 ? `You ${over ? 'shared' : 'share'} ${place} place with ${names(level)} ${when}.` : null
  if (over) return shared ?? `You finished ${place} ${when}.`
  if (mine.place === 1) {
    if (shared) return `${shared} One more job puts you in the lead.`
    const next = placed.find((i) => i.completed < mine.completed)
    return next
      ? `You are in the lead ${when}, ${mine.completed - next.completed} ahead of ${names(placed.filter((i) => i.completed === next.completed))}.`
      : `You are in the lead ${when}.`
  }
  const ahead = placed.filter((i) => i.completed > mine.completed)
  const gap = ahead[ahead.length - 1].completed - mine.completed
  const target = names(ahead.filter((i) => i.completed === mine.completed + gap))
  return `${shared ?? `You are ${place} ${when}.`} ${gap} more ${gap === 1 ? 'job' : 'jobs'} to catch ${target}.`
}

function leaderText(placed: LeaderboardEntry[], when: string, over: boolean): string {
  const first = placed.filter((i) => i.place === 1)
  if (over) return `${names(first)} finished first ${when}.`
  if (first.length > 1) return `${names(first)} share the lead ${when}.`
  const next = placed[1]
  const ahead = next ? `, ${first[0].completed - next.completed} ahead of ${names(placed.filter((i) => i.completed === next.completed))}` : ''
  return `${names(first)} is in the lead ${when}${ahead}.`
}

/** "Yesterday's gold star: Asha Rao, 23 jobs." */
export function winnersText(w: DayWinners, today: string): string {
  const when = w.day === dayBefore(today) ? "Yesterday's gold star" : `Last gold star (${dayLabel(w.day)})`
  const each = w.users.length > 1 ? ' each' : ''
  return `${when}: ${namesText(w.users.map((u) => u.name))}, ${jobsText(w.completed)}${each}.`
}

// ---------- the chart of a month ----------

/** Round numbers for a scale from 0 that holds `max`: 23 -> [0, 10, 20, 30]. */
export function ticksFor(max: number): number[] {
  const top = Math.max(1, max)
  const unit = 10 ** Math.floor(Math.log10(top))
  // The smallest of 1, 2, 5, 10, 20, 50, ... that needs at most four steps.
  const step = [0.1, 0.2, 0.5, 1, 2].map((n) => n * unit).find((n) => n >= 1 && top / n <= 4) ?? 5 * unit
  return Array.from({ length: Math.ceil(top / step) + 1 }, (_, i) => i * step)
}
