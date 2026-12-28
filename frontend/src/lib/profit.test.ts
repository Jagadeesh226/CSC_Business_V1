import { describe, expect, it } from 'vitest'
import { columnsOf, costWhen, money, moneyTicks, shortMoney, staffCost, stepsOf, takenOff } from './profit'
import { formatDate } from './format'
import { daysLater } from './period'
import type { CostRead, ProfitDay } from './types'

const day = (date: string, more: Partial<ProfitDay> = {}): ProfitDay => ({
  date,
  collected: '1000.10',
  department_fees: '200.00',
  gross_profit: '800.10',
  salaries: '500.00',
  incentives: '0.00',
  other_costs: '100.05',
  profit: '200.05',
  ...more,
})

describe('how the profit is worked out', () => {
  it('goes line by line from the money collected to what is left', () => {
    const steps = stepsOf(day('2026-12-01'))
    expect(steps.map((s) => [s.label, s.amount, s.from, s.to])).toEqual([
      ['Collected', 1000.1, 0, 1000.1],
      ['Department fees', 200, 800.1, 1000.1],
      ['Gross profit', 800.1, 0, 800.1],
      ['Salaries', 500, 300.1, 800.1],
      ['Other costs', 100.05, 200.05, 300.1],
      ['Profit', 200.05, 0, 200.05],
    ])
  })

  it('names incentives only when there are any, and calls a loss a loss', () => {
    const steps = stepsOf(day('2026-12-01', { incentives: '450.00', profit: '-249.95' }))
    expect(steps.map((s) => s.label)).toEqual(['Collected', 'Department fees', 'Gross profit', 'Salaries', 'Additional incentives', 'Other costs', 'Loss'])
    expect(steps[steps.length - 1]).toMatchObject({ amount: -249.95, from: -249.95, to: 0 })
    expect(staffCost(day('2026-12-01', { incentives: '450.00' }))).toBe(950)
    expect(takenOff(day('2026-12-01'))).toBe(800.05)
  })
})

describe('the chart', () => {
  const days = (n: number) => Array.from({ length: n }, (_, i) => day(daysLater('2026-11-01', i)))

  it('has a column for each day, or for each month of a long period', () => {
    expect(columnsOf(days(62))).toMatchObject({ by: 'day', columns: { length: 62 } })
    const { by, columns } = columnsOf(days(63))
    expect(by).toBe('month')
    expect(columns.map((c) => [c.label, c.short, c.profit])).toEqual([
      ['November 2026', 'Nov', '6001.50'],
      ['December 2026', 'Dec', '6201.55'],
      ['January 2027', 'Jan', '400.10'],
    ])
    expect(columnsOf([]).columns).toEqual([])
  })

  it('numbers only the days that have room for it', () => {
    const written = (n: number) => columnsOf(days(n)).columns.map((c) => c.short).filter(Boolean)
    expect(written(7)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    expect(written(30)).toEqual(['1', '5', '10', '15', '20', '25', '30'])
  })

  it('has round steps around zero that hold every column', () => {
    expect(moneyTicks(-1200, 8000)).toEqual([-5000, 0, 5000, 10000])
    expect(moneyTicks(100, 1800)).toEqual([0, 500, 1000, 1500, 2000])
    expect(moneyTicks(-900, -20)).toEqual([-1000, -500, 0])
    expect(moneyTicks(0, 0)).toEqual([0, 1])
    for (const [low, high] of [[-3, 7], [-15000, 400], [0, 99999], [-0.5, 0.25]]) {
      const ticks = moneyTicks(low, high)
      expect(ticks).toContain(0)
      expect(ticks[0]).toBeLessThanOrEqual(low)
      expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(high)
      expect(ticks.length).toBeLessThanOrEqual(7)
    }
  })

  it('writes amounts short, and with a real minus', () => {
    expect([0, 500, 1500, -2000, 250000, 12000000].map(shortMoney)).toEqual(['₹0', '₹500', '₹1.5k', '−₹2k', '₹2.5 L', '₹1.2 Cr'])
    expect(money('-450.50')).toBe('−₹450.50')
    expect(money('1000.00')).toBe('₹1,000')
  })
})

it('says when a cost counts', () => {
  const cost = (more: Partial<CostRead>) => costWhen({ kind: 'monthly', amount: '1000.00', date: null, from_month: '2026-10', until_month: null, ...more } as CostRead, formatDate)
  expect(cost({ kind: 'once', date: '2026-12-10', from_month: null })).toBe('10-12-2026')
  expect(cost({})).toBe('₹1,000 a month, from October 2026')
  expect(cost({ until_month: '2026-12' })).toBe('₹1,000 a month, October 2026 to December 2026')
  expect(cost({ until_month: '2026-10' })).toBe('₹1,000 for October 2026')
})
