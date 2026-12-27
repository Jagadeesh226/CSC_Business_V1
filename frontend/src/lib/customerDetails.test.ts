import { describe, expect, it } from 'vitest'
import { customer } from '../test/fixtures'
import { isAnotherPersons, isoDate, looksRight, sourceFor } from './customerDetails'
import { sameName } from './sameName'
import type { Customer, OcrField } from './types'

const field = (key: string, value: string | null, sensitive = false) => ({ key, label: key, value, sensitive, reviewed_value: null }) as OcrField

describe('sameName', () => {
  it.each([
    ['Asha Verma', 'ASHA VERMA', true],
    ['Verma Asha', 'Asha Verma', true],
    ['Smt. Asha Verma', 'Asha V', true],
    ['Asha Verma', 'Asha Vema', true],
    ['Asha Verma', 'Asha', true],
    ['Asha Verma', 'Ravi Verma', false],
    ['Asha Verma', 'Asha Naik', false],
    ['Asha Verma', '', false],
  ])('%s / %s -> %s', (a, b, same) => expect(sameName(a, b)).toBe(same))
})

describe('customer details from a document', () => {
  it('finds a detail under its own or a well-known other name, never in a sensitive field', () => {
    expect(sourceFor('date_of_birth', [field('dob', '14/08/1991')])).toBe('dob')
    expect(sourceFor('phone', [field('mobile', '9')])).toBe('mobile')
    expect(sourceFor('address', [field('address', 'x', true)])).toBe('')
  })

  it('reads dates the Indian way and refuses what is no date', () => {
    expect(['14/08/1991', '14-8-1991', '1991-08-14', '31/02/1991', '08/14/1991', 'soon'].map(isoDate)).toEqual([
      '1991-08-14', '1991-08-14', '1991-08-14', null, null, null,
    ])
  })

  it('only offers values that look right', () => {
    expect(looksRight('phone', '98765 43210')).toBe(true)
    expect(looksRight('phone', '98765')).toBe(false)
    expect(looksRight('email', 'asha@example.com')).toBe(true)
    expect(looksRight('email', 'asha at example')).toBe(false)
    expect(looksRight('address', '12, MG Road')).toBe(true)
    expect(looksRight('address', 'S/O')).toBe(false)
  })

  it('knows someone else\u2019s document, but not when it names nobody (the back of a card)', () => {
    const c = customer as unknown as Customer
    const value = (f: OcrField) => f.value ?? ''
    expect(isAnotherPersons(c, [field('name', 'Meena Shet')], value)).toBe(true)
    expect(isAnotherPersons(c, [field('name', 'RAVI KUMAR')], value)).toBe(false)
    expect(isAnotherPersons(c, [field('address', '12, MG Road')], value)).toBe(false)
  })
})
