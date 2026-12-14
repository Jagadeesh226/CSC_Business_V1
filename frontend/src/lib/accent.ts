/**
 * Accent colours for department and service tiles. There is no colour in the
 * catalogue, so each department gets one from this list by its id: the same
 * department always has the same colour. Every colour has at least 4.5:1
 * contrast against white, so white text or icons on it stay readable.
 */
export const ACCENTS = ['#1d4ed8', '#0f766e', '#7c3aed', '#c2410c', '#be123c', '#15803d', '#0369a1', '#a16207'] as const

export function accentFor(id: number): string {
  return ACCENTS[Math.abs(Math.trunc(id)) % ACCENTS.length]
}
