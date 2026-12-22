/** Keep the search box to a name or a 10-digit mobile number. */
export function cleanSearch(raw: string): string {
  const text = raw.replace(/^\s+/, '')
  if (/^[+\d]/.test(text)) {
    // A mobile number: digits only (a +91 prefix is dropped), at most 10.
    return text.replace(/^\+91/, '').replace(/\D/g, '').slice(0, 10)
  }
  // A name: letters, spaces, dots, apostrophes and hyphens.
  return text.replace(/[^\p{L}\p{M} .'-]/gu, '').replace(/ {2,}/g, ' ')
}
