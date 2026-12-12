import type { components } from '../api/schema'

export type Gender = components['schemas']['Gender']
export const GENDERS: { value: Gender; label: string }[] = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
]
export const genderLabel = (g: string | null | undefined): string => GENDERS.find((x) => x.value === g)?.label ?? '-'
export const isGender = (v: unknown): v is Gender => GENDERS.some((g) => g.value === v)

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** True for a real calendar date written YYYY-MM-DD. */
export function isRealDate(value: string): boolean {
  const m = ISO_DATE.exec(value)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
}

/** Whole years from a date of birth to `today` (both YYYY-MM-DD), or null. */
export function ageOn(dob: string | null | undefined, today: string): number | null {
  if (!dob || !isRealDate(dob) || !isRealDate(today)) return null
  const [by, bm, bd0] = dob.split('-').map(Number)
  const [ty, tm, td] = today.split('-').map(Number)
  // A 29 February birthday is counted on 28 February in years without one (the server does the same).
  const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
  const bd = bm === 2 && bd0 === 29 && !leap(ty) ? 28 : bd0
  let age = ty - by
  if (tm < bm || (tm === bm && td < bd)) age -= 1
  return age < 0 ? null : age
}
