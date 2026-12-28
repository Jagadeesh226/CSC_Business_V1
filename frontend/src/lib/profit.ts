import { dayLabel, monthLabel, rupees } from './performance'
import type { CostRead, ProfitDay } from './types'

export const PROFIT_KEY = ['reports', 'profit'] as const

type Amounts = Omit<ProfitDay, 'date'>

/** Rupees with a real minus sign: '-450.00' -> '−₹450'. */
export const money = (amount: string | number) => (Number(amount) < 0 ? `−${rupees(-Number(amount))}` : rupees(amount))

const paise = (amount: string) => Math.round(Number(amount) * 100)
/** Salaries and incentives as one amount. */
export const staffCost = (d: Amounts) => (paise(d.salaries) + paise(d.incentives)) / 100
/** Everything taken off the money collected. */
export const takenOff = (d: Amounts) => (paise(d.collected) - paise(d.profit)) / 100

// ---------- how the profit is worked out ----------

export interface Step {
  label: string
  amount: number
  kind: 'left' | 'off'
  /** Where its bar begins and ends, in rupees. */
  from: number
  to: number
}

/** Money received, what goes off it, and what is left. Incentives only when there are any. */
export function stepsOf(r: Amounts): Step[] {
  const steps: Step[] = []
  let left = Number(r.collected)
  const stay = (label: string) => steps.push({ label, amount: left, kind: 'left', from: Math.min(0, left), to: Math.max(0, left) })
  const off = (label: string, amount: string) => {
    const next = (Math.round(left * 100) - paise(amount)) / 100
    steps.push({ label, amount: Number(amount), kind: 'off', from: next, to: left })
    left = next
  }
  stay('Collected')
  off('Department fees', r.department_fees)
  stay('Gross profit')
  off('Salaries', r.salaries)
  if (Number(r.incentives) > 0) off('Additional incentives', r.incentives)
  off('Other costs', r.other_costs)
  stay(left < 0 ? 'Loss' : 'Profit')
  return steps
}

// ---------- the chart and its table ----------

/** Above this the days are too thin to read: one column for each month. */
const MOST_DAYS = 62

export interface Column extends Amounts {
  key: string
  label: string
  /** Under the column; not every day has room for one. */
  short: string
}

const SHORT_MONTH = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' })
const shortMonth = (iso: string) => SHORT_MONTH.format(new Date(`${iso.slice(0, 7)}-01T00:00:00Z`))

export function columnsOf(days: ProfitDay[]): { by: 'day' | 'month'; columns: Column[] } {
  if (days.length <= MOST_DAYS) {
    const every = days.length <= 16 ? 1 : days.length <= 31 ? 5 : 10
    return {
      by: 'day',
      columns: days.map((d) => {
        const n = Number(d.date.slice(8))
        const short = every === 1 || n === 1 || (n % every === 0 && n <= 25) || (every === 5 && n === 30) ? String(n) : ''
        return { ...d, key: d.date, label: dayLabel(d.date), short }
      }),
    }
  }
  const months = new Map<string, Column>()
  for (const d of days) {
    const key = d.date.slice(0, 7)
    const month = months.get(key)
    if (!month) months.set(key, { ...d, key, label: monthLabel(key), short: shortMonth(key) })
    else for (const name of AMOUNT_NAMES) month[name] = ((paise(month[name]) + paise(d[name])) / 100).toFixed(2)
  }
  return { by: 'month', columns: [...months.values()] }
}
const AMOUNT_NAMES = ['collected', 'department_fees', 'gross_profit', 'salaries', 'incentives', 'other_costs', 'profit'] as const

/** Round numbers around 0 that hold every column: (-1200, 8000) -> [-2000, 0, 2000, 4000, 6000, 8000]. */
export function moneyTicks(lowest: number, highest: number): number[] {
  const low = Math.min(0, lowest)
  const high = Math.max(0, highest)
  const range = high - low || 1
  const unit = 10 ** Math.floor(Math.log10(range))
  const step = [0.1, 0.2, 0.5, 1, 2].map((n) => n * unit).find((n) => n >= 1 && range / n <= 4) ?? Math.max(1, 5 * unit)
  const first = Math.floor(low / step + 1e-9)
  const last = Math.max(Math.ceil(high / step - 1e-9), first + 1)
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step || 0)
}

/** Short enough for the side of a chart: 1500 -> '₹1.5k', 250000 -> '₹2.5 L'. */
export function shortMoney(amount: number): string {
  const n = Math.abs(amount)
  const [by, unit] = n >= 1e7 ? [1e7, ' Cr'] : n >= 1e5 ? [1e5, ' L'] : n >= 1000 ? [1000, 'k'] : [1, '']
  return `${amount < 0 ? '−' : ''}₹${Number((n / by).toFixed(2))}${unit}`
}

// ---------- other costs ----------

export const COST_IDEAS = ['Electricity', 'Internet', 'Rent', 'Phone recharge', 'Paper and ink', 'Repairs', 'Cleaning', 'Tea and snacks']

/** 'Every month ₹1,000, from December 2026', or the day. */
export function costWhen(c: CostRead, formatDate: (iso: string) => string): string {
  if (c.kind === 'once') return formatDate(c.date ?? '')
  const from = c.from_month ? monthLabel(c.from_month) : ''
  if (c.until_month && c.until_month === c.from_month) return `${rupees(c.amount)} for ${from}`
  return `${rupees(c.amount)} a month, ${c.until_month ? `${from} to ${monthLabel(c.until_month)}` : `from ${from}`}`
}
