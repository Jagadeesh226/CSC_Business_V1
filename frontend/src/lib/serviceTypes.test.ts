import { describe, expect, it } from 'vitest'
import { fullServiceName, newJobPath, serviceStartPath, textToTypes, typePicture, typesProblem, typesToText } from './serviceTypes'
import { matchDepartment, searchWords } from './departmentSearch'
import { service } from '../test/fixtures'

const types = [
  { name: 'Individual', note: 'One person' },
  { name: 'Family', note: null },
]
const tenant = { ...service, id: 4, name: 'Police Form/Tenant Verification', category: { ...service.category, id: 2 }, types }

describe('service types', () => {
  it('call the service by the chosen type', () => {
    expect(fullServiceName(tenant, 'Individual')).toBe('Police Form/Tenant Verification/Individual')
    expect(fullServiceName(tenant, null)).toBe('Police Form/Tenant Verification')
  })

  it('a service with types starts at its types, any other at New Job', () => {
    expect(serviceStartPath(tenant)).toBe('/departments/2/services/4')
    expect(serviceStartPath({ ...tenant, types: [] })).toBe('/jobs/new?service_id=4')
    expect(newJobPath(4, 'Company & Sons')).toBe('/jobs/new?service_id=4&service_type=Company+%26+Sons')
  })

  it('are written one on a line, with the note after a dash', () => {
    expect(typesToText(types)).toBe('Individual - One person\nFamily')
    expect(textToTypes(' Individual -  One person \n\nFamily\nCo-workers - ')).toEqual([...types, { name: 'Co-workers -', note: null }])
    expect(textToTypes(typesToText(types))).toEqual(types)
    expect(textToTypes('  \n ')).toEqual([])
  })

  it('say what is wrong before saving', () => {
    const problem = (text: string, name = 'Tenant') => typesProblem(textToTypes(text), name)
    expect(problem('Individual - One person\nFamily')).toBe('')
    expect(problem('Family\nfamily')).toBe('family is there twice.')
    expect(problem('x'.repeat(61))).toMatch(/at most 60/)
    expect(problem(`Family - ${'x'.repeat(101)}`)).toMatch(/note for Family is too long/)
    expect(problem(Array.from({ length: 21 }, (_, i) => `Type ${i}`).join('\n'))).toBe('Use at most 20 types.')
    expect(problem('Ten chars.', 'x'.repeat(190))).toMatch(/at most 200/)
    expect(problem('Nine char', 'x'.repeat(190))).toBe('')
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
})
