import { describe, expect, it } from 'vitest'
import { makeBoard, makePay, makeTargets } from '../test/performance'
import {
  addAmounts,
  amountInput,
  amountProblem,
  bonusRuleText,
  cleanAmount,
  dayBefore,
  dayLabel,
  daysOf,
  monthLabel,
  monthParam,
  namesText,
  ordinal,
  payParts,
  rupees,
  shiftMonth,
  standingText,
  targetsText,
  ticksFor,
  winnersText,
} from './performance'

describe('days and months', () => {
  it('names them, and moves across a year', () => {
    expect(monthLabel('2026-12')).toBe('December 2026')
    expect(monthLabel('2026-12-24')).toBe('December 2026')
    expect(dayLabel('2026-12-24')).toBe('Thu 24 December')
    expect(shiftMonth('2027-01', -1)).toBe('2026-12')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(dayBefore('2027-01-01')).toBe('2026-12-31')
  })

  it('lists every day of a month, also in February of a leap year', () => {
    expect(daysOf('2026-12')).toHaveLength(31)
    expect(daysOf('2026-02')).toHaveLength(28)
    expect(daysOf('2028-02').at(-1)).toBe('2028-02-29')
  })

  it('takes only a real month that has begun from the address bar', () => {
    expect(monthParam('2026-11', '2026-12-24')).toBe('2026-11')
    expect(monthParam('2026-12', '2026-12-24')).toBe('2026-12')
    expect(monthParam('2027-01', '2026-12-24')).toBeUndefined()
    expect(monthParam('2026-13', '2026-12-24')).toBeUndefined()
    expect(monthParam('soon', '2026-12-24')).toBeUndefined()
    expect(monthParam(null, '2026-12-24')).toBeUndefined()
  })
})

describe('words and amounts', () => {
  it('counts places in English', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '111th'])
  })

  it('joins names, and does not list a crowd', () => {
    expect(namesText(['Asha'])).toBe('Asha')
    expect(namesText(['Asha', 'Ravi'])).toBe('Asha and Ravi')
    expect(namesText(['Asha', 'Ravi', 'Meena'])).toBe('Asha, Ravi and Meena')
    expect(namesText(['Asha', 'Ravi', 'Meena', 'Dev', 'Nina'])).toBe('Asha, Ravi and 3 others')
  })

  it('says what a month earns', () => {
    expect(bonusRuleText(makeTargets())).toBe('₹2,000 for 500 jobs, plus ₹10 for every job above')
    expect(bonusRuleText(makeTargets({ extra_per_job: null }))).toBe('₹2,000 for 500 jobs')
    expect(bonusRuleText(makeTargets({ bonus_amount: null, extra_per_job: null }))).toBeNull()
    expect(targetsText(makeTargets({ bonus_amount: null, extra_per_job: null }))).toBe('Target: 20 jobs a day, 500 a month. No bonus amount set.')
  })

  it('reads amounts the way people type them', () => {
    expect(cleanAmount(' ₹2,000 ')).toBe('2000')
    expect(amountProblem('₹2,000')).toBeUndefined()
    expect(amountProblem('10.50')).toBeUndefined()
    for (const wrong of ['', '0', '0.00', '-5', '10.505', 'two', '1e3']) expect(amountProblem(wrong), wrong).toBeTruthy()
    expect(amountInput('2000.00')).toBe('2000')
    expect(amountInput('10.50')).toBe('10.50')
    expect(amountInput(null)).toBe('')
    expect(amountProblem('0', { zero: true })).toBeUndefined()
    expect(amountProblem('', { zero: true })).toBeTruthy()
  })

  it('adds amounts up to the paisa', () => {
    expect(addAmounts('15000.00', '500', '0.50')).toBe('15500.50')
    expect(addAmounts('0.10', '0.20')).toBe('0.30')
    expect(addAmounts()).toBe('0.00')
  })

  it('writes down what a pay is made of', () => {
    expect(payParts(makePay())).toBe('Salary ₹15,000 + bonus ₹500 + extra ₹250')
    expect(payParts(makePay({ salary: '0.00', extra: '0.00' }))).toBe('Bonus ₹500')
    expect(rupees('2120.00')).toBe('₹2,120')
    expect(rupees('10.50')).toBe('₹10.50')
  })
})

describe('where someone stands', () => {
  const board = makeBoard([
    [2, 'Asha Rao', 13, 1],
    [3, 'Ravi Naik', 8, 2],
    [4, 'Meena Shet', 8, 2],
    [5, 'Dev Kamat', 3, 4],
    [6, 'Nina Desai', 0, null],
  ])

  it('tells everyone what is next', () => {
    expect(standingText(board, 2)).toBe('You are in the lead today, 5 ahead of Ravi Naik and Meena Shet.')
    expect(standingText(board, 3)).toBe('You share 2nd place with Meena Shet today. 5 more jobs to catch Asha Rao.')
    expect(standingText(board, 5)).toBe('You are 4th today. 5 more jobs to catch Ravi Naik and Meena Shet.')
    expect(standingText(board, 6)).toBe('Finish a job to get on the board today.')
    expect(standingText(makeBoard([[2, 'Asha Rao', 9, 1], [3, 'Ravi Naik', 8, 2]]), 3)).toBe('You are 2nd today. 1 more job to catch Asha Rao.')
  })

  it('knows a shared lead and a lead without anyone behind', () => {
    const shared = makeBoard([[2, 'Asha Rao', 8, 1], [3, 'Ravi Naik', 8, 1]])
    expect(standingText(shared, 2)).toBe('You share 1st place with Ravi Naik today. One more job puts you in the lead.')
    expect(standingText(shared, 1)).toBe('Asha Rao and Ravi Naik share the lead today.')
    expect(standingText(makeBoard([[2, 'Asha Rao', 8, 1], [3, 'Ravi Naik', 0, null]]), 2)).toBe('You are in the lead today.')
  })

  it('is about the leader for an admin, who is not on the board', () => {
    expect(standingText(board, 1)).toBe('Asha Rao is in the lead today, 5 ahead of Ravi Naik and Meena Shet.')
  })

  it('speaks in the past about last month', () => {
    const last = makeBoard([[2, 'Asha Rao', 512, 1], [3, 'Ravi Naik', 431, 2], [4, 'Meena Shet', 0, null]], 'last_month')
    expect(standingText(last, 2)).toBe('You finished 1st in November.')
    expect(standingText(last, 4)).toBe('You finished no jobs in November.')
    expect(standingText(last, 1)).toBe('Asha Rao finished first in November.')
  })

  it('invites the first job of the day', () => {
    expect(standingText(makeBoard([[2, 'Asha Rao', 0, null]]), 2)).toBe('No jobs finished yet today. The first one takes the lead.')
    expect(standingText(makeBoard([], 'last_month'), 2)).toBe('No jobs were finished in November.')
  })

  it('names the last winner, or the day when that was not yesterday', () => {
    const asha = { id: 2, name: 'Asha Rao' }
    expect(winnersText({ day: '2026-12-23', completed: 23, users: [asha] }, '2026-12-24')).toBe("Yesterday's gold star: Asha Rao, 23 jobs.")
    expect(winnersText({ day: '2026-12-19', completed: 9, users: [asha, { id: 3, name: 'Ravi Naik' }] }, '2026-12-24')).toBe('Last gold star (Sat 19 December): Asha Rao and Ravi Naik, 9 jobs each.')
  })
})

describe('the scale of the chart', () => {
  it('uses round steps, at most four of them, up to at least the largest number', () => {
    expect(ticksFor(23)).toEqual([0, 10, 20, 30])
    expect(ticksFor(20)).toEqual([0, 5, 10, 15, 20])
    expect(ticksFor(9)).toEqual([0, 5, 10])
    expect(ticksFor(3)).toEqual([0, 1, 2, 3])
    expect(ticksFor(1)).toEqual([0, 1])
    expect(ticksFor(0)).toEqual([0, 1])
    for (let max = 1; max <= 1200; max += 1) {
      const ticks = ticksFor(max)
      expect(ticks.length, String(max)).toBeLessThanOrEqual(5)
      expect(ticks.at(-1), String(max)).toBeGreaterThanOrEqual(max)
      expect(ticks.every(Number.isInteger), String(max)).toBe(true)
    }
  })
})
