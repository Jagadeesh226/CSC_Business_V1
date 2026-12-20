import { describe, expect, it } from 'vitest'
import { matchDepartment, normalizeText, searchWords } from './departmentSearch'

const police = { name: 'Police', description: null }
const policeServices = [
  { id: 1, name: 'Police Form/Tenant Verification', description: null },
  { id: 2, name: 'Character certificate', description: 'Police clearance letter' },
]

describe('department search', () => {
  it('ignores case, punctuation and extra spaces', () => {
    expect(normalizeText('  Police Form/Tenant   Verification! ')).toBe('police form tenant verification')
    expect(searchWords('  TENANT  ')).toEqual(['tenant'])
    expect(searchWords(' / ')).toEqual([])
  })

  it('matches a department by one of its services, and lists that service', () => {
    expect(matchDepartment(searchWords('tenant'), police, policeServices)?.services.map((s) => s.id)).toEqual([1])
    expect(matchDepartment(searchWords('verification form'), police, policeServices)?.services.map((s) => s.id)).toEqual([1])
  })

  it('needs every word, anywhere in the name, description or services', () => {
    expect(matchDepartment(searchWords('police tenant'), police, policeServices)?.services.map((s) => s.id)).toEqual([1])
    expect(matchDepartment(searchWords('tenant banking'), police, policeServices)).toBeNull()
    expect(matchDepartment(searchWords('clearance'), police, policeServices)?.services.map((s) => s.id)).toEqual([2])
  })

  it('lists no services when the department itself holds every word, and matches everything with no words', () => {
    expect(matchDepartment(searchWords('pol'), police, policeServices)?.services).toEqual([])
    expect(matchDepartment([], police, policeServices)?.services).toEqual([])
  })
})
