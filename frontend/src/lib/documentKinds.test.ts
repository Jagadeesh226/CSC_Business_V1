import { describe, expect, it } from 'vitest'
import { READ_KIND_LABEL, readKindLabel } from './documentRead'
import { READING_KIND_LABEL, documentNumberWarning, readingKindLabel, typeForKind } from './vehicles'

describe('labels for what a document was read as', () => {
  it('names every kind the server can answer with', () => {
    expect(readKindLabel('aadhaar')).toBe('Aadhaar card')
    expect(readKindLabel('pan')).toBe('PAN card')
    expect(readKindLabel('driving_licence')).toBe('Driving licence')
    expect(readKindLabel('other')).toBe('Other document')
    expect(readKindLabel('rc')).toBe('RC')
    expect(readKindLabel('insurance')).toBe('Insurance policy')
    expect(readKindLabel('puc')).toBe('PUC certificate')
    expect(readKindLabel('permit')).toBe('Permit')
    expect(readKindLabel('fitness')).toBe('Fitness certificate')
    expect(readKindLabel('tax_receipt')).toBe('Tax receipt')
    expect(readKindLabel('vehicle_status_screenshot')).toBe('Vehicle status screenshot')
    expect(Object.values(READ_KIND_LABEL).every((l) => l.length > 0)).toBe(true)
  })

  it('falls back to "Other document" for an unknown kind', () => {
    expect(readKindLabel('something_new')).toBe('Other document')
    expect(readKindLabel(null)).toBe('Other document')
  })

  it('names every reading kind, and shows an unknown one as it is', () => {
    expect(Object.keys(READING_KIND_LABEL).sort()).toEqual(['fitness', 'insurance', 'permit', 'puc', 'registration_certificate', 'tax_receipt', 'vehicle_status_screenshot'])
    expect(readingKindLabel('tax_receipt')).toBe('Tax receipt')
    expect(readingKindLabel('future_kind')).toBe('future_kind')
    expect(readingKindLabel(null)).toBe('')
  })
})

describe('typeForKind', () => {
  const types = [
    { id: 1, code: 'aadhaar', vehicle_role: null },
    { id: 2, code: 'rc-book', vehicle_role: 'registration_certificate' },
    { id: 3, code: 'vstatus', vehicle_role: 'vehicle_status_screenshot' },
    { id: 4, code: 'x1', vehicle_role: 'insurance' },
    { id: 5, code: 'PUC', vehicle_role: null }, // a code that sounds right is not enough: only the role counts
    { id: 6, code: 'x2', vehicle_role: 'tax_receipt' },
  ]
  it('finds the type by its vehicle role only', () => {
    expect(typeForKind(types, 'registration_certificate')?.id).toBe(2)
    expect(typeForKind(types, 'vehicle_status_screenshot')?.id).toBe(3)
    expect(typeForKind(types, 'insurance')?.id).toBe(4)
    expect(typeForKind(types, 'tax_receipt')?.id).toBe(6)
    expect(typeForKind(types, 'puc')).toBeUndefined()
    expect(typeForKind(undefined, 'permit')).toBeUndefined()
  })
})

describe('documentNumberWarning', () => {
  it('says nothing unless the document had another number', () => {
    expect(documentNumberWarning({ registration_number: 'KA01AB1234' })).toBeNull()
    expect(documentNumberWarning({ registration_number: 'KA01AB1234', document_registration_number: null })).toBeNull()
    expect(documentNumberWarning({ registration_number: 'KA01AB1234', document_registration_number: 'KA01AB1235' })).toBe(
      "The document says KA01AB1235; you typed KA01AB1234. Its dates were saved as typed by staff; check the document's reading.",
    )
  })
})
