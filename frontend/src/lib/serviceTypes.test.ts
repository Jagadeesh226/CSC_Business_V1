import { describe, expect, it } from 'vitest'
import {
  draftsOf,
  feeForPeople,
  fullServiceName,
  newDraft,
  newJobPath,
  peopleNumber,
  serviceStartPath,
  ELECTRICITY_BILL_CODE,
  typePicture,
  typesFromDrafts,
  typesProblem,
} from './serviceTypes'
import { groupServices } from './serviceSearch'
import type { ServiceTypeOption } from './types'
import { matchDepartment, searchWords } from './departmentSearch'
import { service } from '../test/fixtures'

const types = [
  { name: 'Individual', note: 'One person', per_person: false, options: [] },
  { name: 'Family', note: null, per_person: true, options: [] },
]
const tenant = { ...service, id: 4, name: 'Police Form/Tenant Verification', category: { ...service.category, id: 2 }, types }

describe('service types', () => {
  it('call the service by the chosen type', () => {
    expect(fullServiceName(tenant, 'Individual')).toBe('Police Form/Tenant Verification/Individual')
    expect(fullServiceName(tenant, null)).toBe('Police Form/Tenant Verification')
    expect(fullServiceName(tenant, 'Company', 'Commercial Use')).toBe('Police Form/Tenant Verification/Company/Commercial Use')
    // A choice without its type is no choice.
    expect(fullServiceName(tenant, null, 'Commercial Use')).toBe('Police Form/Tenant Verification')
  })

  it('a service with types starts at its types, any other at New Job', () => {
    expect(serviceStartPath(tenant)).toBe('/departments/2/services/4')
    expect(serviceStartPath({ ...tenant, types: [] })).toBe('/jobs/new?service_id=4')
    expect(serviceStartPath({ ...tenant, types: [], code: ELECTRICITY_BILL_CODE })).toBe('/electricity-bills')
    expect(newJobPath(4, 'Company & Sons')).toBe('/jobs/new?service_id=4&service_type=Company+%26+Sons')
  })

  it('are edited as text and sent tidied', () => {
    expect(typesFromDrafts(draftsOf(types))).toEqual(types)
    const [one, two] = draftsOf([{ name: 'Company', note: 'Shops', per_person: true, options: ['A', 'B'] }, { name: 'Family' }])
    expect([one.options, two.note, two.perPerson, two.options]).toEqual(['A\nB', '', false, ''])
    const empty = newDraft([one, two])
    expect(empty.key).not.toBe(one.key)
    expect(empty.key).not.toBe(two.key)
    expect(typesFromDrafts([{ ...one, name: ' Company ', note: '  ', options: ' A \n\nB\n' }, empty])).toEqual([
      { name: 'Company', note: null, per_person: true, options: ['A', 'B'] },
    ])
    expect(newDraft([]).key).toBe(0)
  })

  it('say what is wrong before saving', () => {
    const problem = (list: ServiceTypeOption[], name = 'Tenant') => typesProblem(list, name)
    const named = (name: string, more: Partial<ServiceTypeOption> = {}) => ({ name, ...more })
    expect(problem(types)).toBe('')
    expect(problem([named('Family'), named('family')])).toBe('family is there twice.')
    expect(problem([named('x'.repeat(61))])).toMatch(/at most 60/)
    expect(problem([named('Family', { note: 'x'.repeat(101) })])).toMatch(/note for Family is too long/)
    expect(problem(Array.from({ length: 21 }, (_, i) => named(`Type ${i}`)))).toBe('Use at most 20 types.')
    expect(problem([named('Ten chars.')], 'x'.repeat(190))).toMatch(/at most 200/)
    expect(problem([named('Nine char')], 'x'.repeat(190))).toBe('')
    // Something was filled in, but not its name.
    expect(problem([named('', { per_person: true })])).toBe('Enter a name for each type, or remove it.')
    // The choices inside a type.
    expect(problem([named('Company', { options: ['Shop', 'Office'] })])).toBe('')
    expect(problem([named('Company', { options: ['Shop', 'shop'] })])).toBe('A choice inside Company is there twice.')
    expect(problem([named('Company', { options: ['x'.repeat(61)] })])).toMatch(/at most 60 characters for a choice/)
    expect(problem([named('Company', { options: Array.from({ length: 21 }, (_, i) => `Use ${i}`) })])).toBe('Use at most 20 choices inside Company.')
    expect(problem([named('Shop', { options: ['Tiny'] })], 'x'.repeat(190))).toBe('')
    expect(problem([named('Shop', { options: ['Small'] })], 'x'.repeat(190))).toMatch(/together with "Small" is too long/)
  })

  it.each([
    ['1', 1],
    [' 12 ', 12],
    ['500', 500],
    ['007', 7],
    ['501', null],
    ['0', null],
    ['', null],
    ['2.5', null],
    ['-2', null],
    ['1000', null],
  ])('"%s" people is %s', (text, n) => {
    expect(peopleNumber(text)).toBe(n)
  })

  it('the fee is that many times the fee of one, to the paisa', () => {
    expect(feeForPeople('150.00', 2)).toBe(300)
    expect(feeForPeople('99.99', 3)).toBe(299.97)
    expect(feeForPeople('0.10', 3)).toBe(0.3)
  })

  it.each([
    ['Individual', 'person'],
    ['Family', 'family'],
    ['Group of Individuals', 'group'],
    ['Company or Business', 'company'],
    ['A FAMILY', 'family'],
    ['Co-workers / friends', 'group'],
    ['Senior citizen', null],
    ['Workshop', null],
    ['', null],
  ])('%s has the picture %s', (name, picture) => {
    expect(typePicture(name)).toBe(picture)
  })

  it('help to find the department', () => {
    const police = { name: 'Police', description: null }
    expect(matchDepartment(searchWords('family'), police, [tenant])?.services.map((s) => s.id)).toEqual([4])
    expect(matchDepartment(searchWords('company'), police, [tenant])).toBeNull()
  })

  it('a service is also found by a choice inside a type', () => {
    const company = { ...tenant, types: [{ name: 'Company', note: null, per_person: true, options: ['Rotating Staff/Guesthouse'] }] }
    expect(groupServices([company], new Map(), 'guesthouse')).toHaveLength(1)
    expect(groupServices([tenant], new Map(), 'guesthouse')).toHaveLength(0)
  })
})
