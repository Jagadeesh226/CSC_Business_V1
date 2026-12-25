import { describe, expect, it } from 'vitest'
import { findDocumentTypes } from './documentTypeSearch'

const types = [
  { code: 'AADHAAR', name: 'Aadhaar card' },
  { code: 'AFFIDAVIT', name: 'Affidavit / self-declaration' },
  { code: 'DRIVING_LICENCE', name: 'Driving licence' },
  { code: 'LEARNER_LICENCE', name: "Learner's licence" },
  { code: 'OTHER_DOCUMENT', name: 'Other document' },
  { code: 'RC', name: 'Registration certificate (RC)' },
  { code: 'VOTER_ID', name: 'Voter ID card (EPIC)' },
]
const find = (term: string) => findDocumentTypes(types, term).map((t) => t.code)

describe('searching what a document is', () => {
  it('shows everything until something is typed', () => {
    expect(find('')).toHaveLength(7)
    expect(find(' - ')).toHaveLength(7)
  })
  it('finds every typed word, in any order and in capitals', () => {
    expect(find('CARD voter')).toEqual(['VOTER_ID'])
    expect(find('licence')).toEqual(['DRIVING_LICENCE', 'LEARNER_LICENCE'])
    expect(find('zebra')).toEqual([])
  })
  it('puts a word that begins that way first', () => {
    expect(find('id')).toEqual(['VOTER_ID', 'AADHAAR', 'AFFIDAVIT'])
  })
  it('knows the short names and other spellings', () => {
    expect(find('aadhar')).toEqual(['AADHAAR'])
    expect(find('driving license')).toEqual(['DRIVING_LICENCE'])
    expect(find('dl')).toEqual(['DRIVING_LICENCE'])
    expect(find('election card')).toEqual(['VOTER_ID'])
  })
})
