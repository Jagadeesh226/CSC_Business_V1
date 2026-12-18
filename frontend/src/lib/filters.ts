/**
 * How many filters are in use (the count on the phone "Filters" button). Pass
 * the values the page actually applies, after it has checked them, so a stray
 * or ignored value in the address is not counted.
 */
export function countActive(values: readonly unknown[]): number {
  return values.filter((v) => v !== undefined && v !== null && v !== '' && v !== false).length
}
