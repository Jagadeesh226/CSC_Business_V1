/**
 * Accent colours for department tiles. The catalogue has no colour field, so
 * each department gets one of the eight accents in tokens.css (--accent-1 to
 * --accent-8) by its id: the same department always has the same colour.
 * Returns a class name (accent-1 ... accent-8) defined in pages.css.
 */
export const ACCENT_COUNT = 8

export function accentClass(id: number): string {
  return `accent-${(Math.abs(Math.trunc(id)) % ACCENT_COUNT) + 1}`
}
