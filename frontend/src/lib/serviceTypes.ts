import type { Service, ServiceTypeOption } from './types'

/** The kinds a service comes in ("Individual", "Family"...); most services have none. */
export const typesOf = (service: { types?: ServiceTypeOption[] | null }): ServiceTypeOption[] => service.types ?? []

/** What a job calls its service: "Police Form/Tenant Verification/Company or Business/Commercial Use". The server builds the same name. */
export const fullServiceName = (service: { name: string }, type: string | null, option: string | null = null): string =>
  [service.name, ...(type ? [type, ...(option ? [option] : [])] : [])].join('/')

/** The choices inside a type ("Commercial Use"...); most types have none. */
export const optionsOf = (type: ServiceTypeOption | null | undefined): string[] => type?.options ?? []

/** The most people one job can be for (the server's limit). */
export const MAX_PEOPLE = 500

/** The number of people as typed, or null when it is not one a job can have. */
export function peopleNumber(text: string): number | null {
  const n = /^\d{1,3}$/.test(text.trim()) ? Number(text) : 0
  return n >= 1 && n <= MAX_PEOPLE ? n : null
}

/** A fee for each person, times the people. Counted in paise, so nothing is lost. */
export const feeForPeople = (each: string, people: number): number => (Math.round(Number(each) * 100) * people) / 100

/** New Job with this service (and type) already chosen. */
export function newJobPath(serviceId: number, type?: string): string {
  const params = new URLSearchParams({ service_id: String(serviceId) })
  if (type) params.set('service_type', type)
  return `/jobs/new?${params.toString()}`
}

/** The service whose tile opens the electricity bills (upload, search, list) instead of a new job. */
export const ELECTRICITY_BILL_CODE = 'BILLS_ELECTRICITY'

/** Where clicking a service on Departments goes: to its own page or its types when it has them, else straight to New Job. */
export function serviceStartPath(service: Pick<Service, 'id' | 'code' | 'category' | 'types'>): string {
  if (service.code === ELECTRICITY_BILL_CODE) return '/electricity-bills'
  return typesOf(service).length > 0 ? `/departments/${service.category.id}/services/${service.id}` : newJobPath(service.id)
}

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

/** A type while an admin edits it: its texts as typed, the choices one on each line. */
export interface TypeDraft {
  /** Tells the rows apart while they are renamed and moved. */
  key: number
  name: string
  note: string
  perPerson: boolean
  options: string
}

export const draftsOf = (types: ServiceTypeOption[]): TypeDraft[] =>
  types.map((t, key) => ({ key, name: t.name, note: t.note ?? '', perPerson: t.per_person ?? false, options: optionsOf(t).join('\n') }))

export const newDraft = (others: TypeDraft[]): TypeDraft => ({
  key: Math.max(-1, ...others.map((t) => t.key)) + 1,
  name: '',
  note: '',
  perPerson: false,
  options: '',
})

const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

/** The types as they are sent. A row left empty is no type. */
export const typesFromDrafts = (drafts: TypeDraft[]): Required<ServiceTypeOption>[] =>
  drafts
    .map((t) => ({ name: t.name.trim(), note: t.note.trim() || null, per_person: t.perPerson, options: lines(t.options) }))
    .filter((t) => t.name || t.note || t.per_person || t.options.length > 0)

/** What is wrong with the types, or '' when they can be saved. */
export function typesProblem(types: ServiceTypeOption[], serviceName: string): string {
  if (types.length > MAX_TYPES) return `Use at most ${MAX_TYPES} types.`
  const seen = new Set<string>()
  for (const { name, note, options = [] } of types) {
    if (!name) return 'Enter a name for each type, or remove it.'
    if (name.length > MAX_NAME) return `"${name.slice(0, 20)}..." is too long. Use at most ${MAX_NAME} characters for a type.`
    if (note && note.length > MAX_NOTE) return `The note for ${name} is too long. Use at most ${MAX_NOTE} characters.`
    if (seen.has(name.toLowerCase())) return `${name} is there twice.`
    seen.add(name.toLowerCase())
    if (options.length > MAX_TYPES) return `Use at most ${MAX_TYPES} choices inside ${name}.`
    if (new Set(options.map((o) => o.toLowerCase())).size < options.length) return `A choice inside ${name} is there twice.`
    for (const option of [null, ...options]) {
      if (option && option.length > MAX_NAME) return `"${option.slice(0, 20)}..." is too long. Use at most ${MAX_NAME} characters for a choice.`
      if (fullServiceName({ name: serviceName.trim() }, name, option).length > 200) return `The service name together with "${option ?? name}" is too long. Use at most 200 characters.`
    }
  }
  return ''
}
