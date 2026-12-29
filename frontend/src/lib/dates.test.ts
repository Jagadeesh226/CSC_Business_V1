import { describe, expect, it } from 'vitest'
import { WRONG_YEAR, dateProblem, fullYear } from './dates'

describe('a year typed with two digits', () => {
  it.each([
    ['0026-01-15', undefined, '2026-01-15'],
    ['0000-02-29', undefined, '2000-02-29'],
    // A date that cannot be later than today: 98 is 1998.
    ['0098-06-01', '2026-12-29', '1998-06-01'],
    ['0026-12-30', '2026-12-29', '1926-12-30'],
    ['2026-01-15', undefined, '2026-01-15'],
    ['1926-01-15', undefined, '1926-01-15'],
    ['0202-01-15', undefined, '0202-01-15'], // three digits: nobody knows what was meant
    ['', undefined, ''],
  ])('%s (at most %s) becomes %s', (typed, max, whole) => {
    expect(fullYear(typed, max)).toBe(whole)
  })
})

it('refuses a year outside 2000 to 2099, and leaves an empty date to the form', () => {
  for (const wrong of ['0026-01-15', '0202-01-15', '1999-12-31', '2100-01-01', '12026-01-15']) expect(dateProblem(wrong)).toBe(WRONG_YEAR)
  for (const fine of ['', '2000-01-01', '2026-12-29', '2099-12-31']) expect(dateProblem(fine)).toBeUndefined()
})
