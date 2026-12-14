/** How many of `keys` are set in the address (the count on the phone "Filters" button). */
export function activeFilterCount(params: URLSearchParams, keys: readonly string[]): number {
  return keys.filter((k) => (params.get(k) ?? '') !== '').length
}
