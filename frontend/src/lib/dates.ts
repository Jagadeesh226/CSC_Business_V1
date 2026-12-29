import { EARLIEST, LATEST } from './period'

/** What staff see when a year cannot be right. */
export const WRONG_YEAR = 'Check the year: use a date between 2000 and 2099.'

/** Empty is fine: whether a date is needed is up to the form. */
export const dateProblem = (iso: string): string | undefined => (iso !== '' && (iso < EARLIEST || iso > LATEST) ? WRONG_YEAR : undefined)

/**
 * A date field takes "26" as the year 26. Someone who types two digits means 2026
 * (or 1998 for "98" where a date cannot be later than `max`).
 */
export function fullYear(iso: string, max: string = LATEST): string {
  const short = /^00(\d\d)(-\d\d-\d\d)$/.exec(iso)
  if (!short) return iso
  const now = `20${short[1]}${short[2]}`
  return now <= max ? now : `19${short[1]}${short[2]}`
}
