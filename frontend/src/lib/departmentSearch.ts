/**
 * Text to compare: lower case, accents folded on Latin letters only (other scripts keep their
 * marks), hyphens, dots and apostrophes joined ("e-KYC" -> "ekyc"), other punctuation and extra spaces
 * turned into single spaces ("Police Form/Tenant  Verification" -> "police form tenant verification").
 */
export function normalizeText(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[-.'\u2019]+/g, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim()
}

/** The words typed, normalised. Empty when nothing searchable was typed. */
export const searchWords = (term: string): string[] => normalizeText(term).split(' ').filter(Boolean)

const has = (haystack: string, word: string) => haystack.includes(word)

export interface Searchable {
  name: string
  description?: string | null
  /** The kinds a service comes in; it is found by their names too. */
  types?: { name: string }[] | null
}

export interface DepartmentMatch<S extends Searchable> {
  /** Services whose name or description helped the match, in the order given. */
  services: S[]
}

/**
 * Whether a department matches every typed word, and which of its services
 * matched (those holding a word that the department's own text lacks). A word matches when it is part of the department's name or
 * description, or of any of its services' names or descriptions. When the
 * department's own text already holds every word, no services are listed.
 */
export function matchDepartment<S extends Searchable>(words: string[], department: Searchable, services: S[]): DepartmentMatch<S> | null {
  if (words.length === 0) return { services: [] }
  const own = normalizeText(`${department.name} ${department.description ?? ''}`)
  const texts = services.map((s) => normalizeText([s.name, s.description ?? '', ...(s.types ?? []).map((t) => t.name)].join(' ')))
  const everyWord = words.every((w) => has(own, w) || texts.some((t) => has(t, w)))
  if (!everyWord) return null
  // Services are listed for the words the department's own text does not hold.
  const rest = words.filter((w) => !has(own, w))
  if (rest.length === 0) return { services: [] }
  // Services holding every leftover word come first; only when none does, those holding any of them.
  const all = services.filter((_, i) => rest.every((w) => has(texts[i], w)))
  return { services: all.length > 0 ? all : services.filter((_, i) => rest.some((w) => has(texts[i], w))) }
}
