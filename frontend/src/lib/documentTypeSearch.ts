import type { DocumentType } from './types'
import { normalizeText, searchWords } from './departmentSearch'

/** Other words people use for a document, by its code. */
const ALSO: Record<string, string> = {
  AADHAAR: 'aadhar adhar adhaar uid uidai',
  PAN: 'pancard income tax',
  DRIVING_LICENCE: 'dl driving license',
  LEARNER_LICENCE: 'll learning learners license',
  VOTER_ID: 'election card',
  RC: 'rc book vehicle registration',
  PUC: 'pollution emission',
  INSURANCE_POLICY: 'car bike',
  PHOTO: 'photograph picture',
  ADDRESS_PROOF: 'electricity water gas light',
  BANK_PASSBOOK: 'check account',
  BIRTH_PROOF: 'dob date of birth',
  EDUCATION_CERT: 'school college degree',
  RENT_AGREEMENT: 'rental lease',
  RESIDENCE_CERT: 'residential',
}

/**
 * The documents that hold every typed word, in the order given; those with a word that begins
 * that way come first ("id" finds "Voter ID card" before "Affidavit").
 */
export function findDocumentTypes<T extends Pick<DocumentType, 'name' | 'code'>>(types: T[], term: string): T[] {
  const words = searchWords(term)
  if (words.length === 0) return types
  const first: T[] = []
  const rest: T[] = []
  for (const t of types) {
    const text = ` ${normalizeText([t.name, t.code, ALSO[t.code]].join(' '))}`
    if (words.every((w) => text.includes(` ${w}`))) first.push(t)
    else if (words.every((w) => text.includes(w))) rest.push(t)
  }
  return [...first, ...rest]
}
