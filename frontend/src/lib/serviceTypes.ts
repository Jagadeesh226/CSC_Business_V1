import type { Service, ServiceTypeOption } from './types'

/** The kinds a service comes in ("Individual", "Family"...); most services have none. */
export const typesOf = (service: { types?: ServiceTypeOption[] | null }): ServiceTypeOption[] => service.types ?? []

/** What a job calls its service: "Police Form/Tenant Verification/Individual". The server builds the same name. */
export const fullServiceName = (service: { name: string }, type: string | null): string => (type ? `${service.name}/${type}` : service.name)

/** New Job with this service (and type) already chosen. */
export function newJobPath(serviceId: number, type?: string): string {
  const params = new URLSearchParams({ service_id: String(serviceId) })
  if (type) params.set('service_type', type)
  return `/jobs/new?${params.toString()}`
}

/** Where clicking a service on Departments goes: to its types when it has some, else straight to New Job. */
export const serviceStartPath = (service: Pick<Service, 'id' | 'category' | 'types'>): string =>
  typesOf(service).length > 0 ? `/departments/${service.category.id}/services/${service.id}` : newJobPath(service.id)

export type TypePicture = 'person' | 'family' | 'group' | 'company'

// Looked at in this order: "Group of Individuals" is a group, not one person.
const PICTURE_WORDS: [TypePicture, RegExp][] = [
  ['family', /\bfamil(y|ies)\b/i],
  ['group', /\b(groups?|friends?|co-?workers?|teams?)\b/i],
  ['company', /\b(company|companies|business|commercial|firm|shop|office)\b/i],
  ['person', /\b(individuals?|persons?|single)\b/i],
]

/** The picture that goes with the name of a type, or null when none fits. */
export const typePicture = (name: string): TypePicture | null => PICTURE_WORDS.find(([, words]) => words.test(name))?.[0] ?? null

const MAX_TYPES = 20
const MAX_NAME = 60
const MAX_NOTE = 100

/** The types as an admin edits them: one on each line, a note after " - ". */
export const typesToText = (types: ServiceTypeOption[]): string => types.map((t) => (t.note ? `${t.name} - ${t.note}` : t.name)).join('\n')

export function textToTypes(text: string): ServiceTypeOption[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf(' - ')
      return at < 0 ? { name: line, note: null } : { name: line.slice(0, at).trim(), note: line.slice(at + 3).trim() || null }
    })
}

/** What is wrong with the typed types, or '' when they can be saved. */
export function typesProblem(types: ServiceTypeOption[], serviceName: string): string {
  if (types.length > MAX_TYPES) return `Use at most ${MAX_TYPES} types.`
  const seen = new Set<string>()
  for (const { name, note } of types) {
    if (name.length > MAX_NAME) return `"${name.slice(0, 20)}..." is too long. Use at most ${MAX_NAME} characters for a type.`
    if (note && note.length > MAX_NOTE) return `The note for ${name} is too long. Use at most ${MAX_NOTE} characters.`
    if (seen.has(name.toLowerCase())) return `${name} is there twice.`
    seen.add(name.toLowerCase())
    if (fullServiceName({ name: serviceName.trim() }, name).length > 200) return `The service name together with "${name}" is too long. Use at most 200 characters.`
  }
  return ''
}
