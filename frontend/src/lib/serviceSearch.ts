import type { Service } from './types'
import { normalizeText, searchWords } from './departmentSearch'
import { optionsOf, typesOf } from './serviceTypes'

export interface Group {
  id: number
  name: string
  items: Service[]
}

/** The text a service is found by: its name, types and the choices inside them, its department's name, and both codes. */
const haystack = (s: Service) => normalizeText([s.name, ...typesOf(s).flatMap((t) => [t.name, ...optionsOf(t)]), s.category.name, s.code, s.category.code].join(' '))

/**
 * Services that hold every typed word (inside words too: "tenant" finds
 * "Police Form/Tenant Verification"), grouped by department in the catalogue's
 * order, each group keeping the server's order (the most used first).
 */
export function groupServices(services: Service[], categoryOrder: Map<number, number>, term: string): Group[] {
  const words = searchWords(term)
  const groups = new Map<number, Group>()
  for (const s of services) {
    if (words.length > 0) {
      const text = haystack(s)
      if (!words.every((w) => text.includes(w))) continue
    }
    const g = groups.get(s.category.id) ?? { id: s.category.id, name: s.category.name, items: [] }
    g.items.push(s)
    groups.set(s.category.id, g)
  }
  return [...groups.values()].sort((a, b) => (categoryOrder.get(a.id) ?? 999) - (categoryOrder.get(b.id) ?? 999))
}
