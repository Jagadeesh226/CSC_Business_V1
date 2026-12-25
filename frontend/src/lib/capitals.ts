import type { ChangeEvent } from 'react'

/** Fields that are always written in capitals (the server saves them so). */
const CAPITAL_FIELDS = ['registration_number', 'chassis_number', 'engine_number']
/** Two letters and then a digit: the start of a vehicle number such as GA 07 AB 1234. */
const VEHICLE_NUMBER_START = /^\s*[a-z]{2}[\s-]*\d/i

/**
 * What was typed, in capitals. The box itself is changed too and the cursor
 * put back, so correcting a letter in the middle does not jump to the end.
 */
export function capitals(e: ChangeEvent<HTMLInputElement>): string {
  const box = e.target
  const upper = box.value.replace(/[a-z]/g, (c) => c.toUpperCase())
  if (upper !== box.value) {
    const { selectionStart, selectionEnd } = box
    box.value = upper
    box.setSelectionRange(selectionStart, selectionEnd)
  }
  return upper
}

/** For a search that also takes names: capitals only once it looks like a vehicle number. */
export const vehicleSearchText = (e: ChangeEvent<HTMLInputElement>): string => (VEHICLE_NUMBER_START.test(e.target.value) ? capitals(e) : e.target.value)

/** For a box whose field is only known by its key (values read from a document). */
export const fieldText = (key: string, e: ChangeEvent<HTMLInputElement>): string => (CAPITAL_FIELDS.includes(key) ? capitals(e) : e.target.value)

/** Phone keyboards open in capitals for these boxes; no spelling help on numbers. */
export const CAPITALS_BOX = { autoCapitalize: 'characters', autoCorrect: 'off', spellCheck: false } as const
export const fieldBox = (key: string) => (CAPITAL_FIELDS.includes(key) ? CAPITALS_BOX : {})
