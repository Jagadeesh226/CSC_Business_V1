import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { chooseService, employeeUser, jsonResponse, renderApp, serviceBox, stubFetch } from '../test/utils'
import { category, customerSummary, makeChecklist, makeJob, noFees, page, service } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'

const user = userEvent.setup({ applyAccept: false })
const NAME = 'Police Form/Tenant Verification'
const types = [
  { name: 'Individual', note: 'One person' },
  { name: 'Family', note: 'One family' },
  { name: 'Group of Individuals', note: 'Co-workers or friends' },
  { name: 'Company or Business', note: 'Commercial spaces' },
]
const police = { ...category, id: 2, name: 'Police', code: 'POLICE' }
const ref = { id: 2, name: 'Police', code: 'POLICE', tab: 'departments' as const }
const tenant = { ...service, id: 4, name: NAME, code: 'POLICE_TENANT', category: ref, default_service_fee: '150.00', types }
const pcc = { ...service, id: 5, name: 'Clearance certificate', code: 'POLICE_PCC', category: ref }

beforeEach(() => {
  debounceConfig.ms = 5
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

function setup(extra: Record<string, unknown> = {}) {
  const posted: Record<string, unknown>[] = []
  stubFetch({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/service-categories': [police],
    // The Vehicles tab has no services here.
    'GET /api/v1/services': (url: URL) => jsonResponse(200, (url.searchParams.get('tab') ?? 'departments') === 'departments' ? [tenant, pcc] : []),
    'GET /api/v1/services/4': tenant,
    'GET /api/v1/services/5': pcc,
    'GET /api/v1/services/4/document-requirements': [],
    'GET /api/v1/services/5/document-requirements': [],
    'GET /api/v1/customers': page([customerSummary]),
    'POST /api/v1/jobs': (_u: URL, init: RequestInit) => {
      posted.push(JSON.parse(String(init.body)))
      return jsonResponse(201, makeJob())
    },
    'GET /api/v1/jobs/21': makeJob(),
    'GET /api/v1/jobs': page([]),
    'GET /api/v1/jobs/21/checklist': makeChecklist(),
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/jobs/21/fees': noFees,
    'GET /api/v1/users': page([employeeUser]),
    ...extra,
  })
  return posted
}

const radios = () => screen.queryAllByRole('radio') as HTMLInputElement[]
const pictures = () => Array.from(document.querySelectorAll<HTMLElement>('.type-logo')).map((l) => l.dataset.picture ?? l.textContent)
const chosen = () => radios().find((r) => r.checked)?.value
const title = () => screen.getByLabelText('Job title') as HTMLInputElement

async function pickCustomer() {
  await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
  await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
}

describe('a service that comes in types, under Departments', () => {
  it('shows its types when clicked, and the chosen one is ready on New Job', async () => {
    const posted = setup()
    const { router } = renderApp('/departments/2')
    const tile = await screen.findByRole('link', { name: /Tenant Verification/ })
    expect(tile.textContent).toContain('4 types')
    // A service without types still goes straight to New Job.
    expect(screen.getByRole('link', { name: /Clearance certificate/ }).getAttribute('href')).toBe('/jobs/new?service_id=5')

    await user.click(tile)
    expect(await screen.findByRole('heading', { name: 'Select the type' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: NAME })).toBeTruthy()
    const main = screen.getByRole('main')
    const links = within(main).getAllByRole('link').map((l) => l.textContent)
    expect(links).toEqual(['Back to Police', 'IndividualOne person', 'FamilyOne family', 'Group of IndividualsCo-workers or friends', 'Company or BusinessCommercial spaces'])

    expect(pictures()).toEqual(['person', 'family', 'group', 'company'])
    await user.click(within(main).getByRole('link', { name: /^Individual/ }))
    expect(router.state.location.pathname).toBe('/jobs/new')
    await waitFor(async () => expect((await serviceBox()).value).toBe(`${NAME}/Individual`))
    expect(chosen()).toBe('Individual')
    expect(title().value).toBe(`${NAME}/Individual`)
    await pickCustomer()
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ service_id: 4, service_type: 'Individual', title: `${NAME}/Individual` })
  })

  it('the search on Departments finds it by a type and opens the types', async () => {
    setup()
    renderApp('/departments')
    await user.type(await screen.findByRole('searchbox', { name: 'Search departments or services' }), 'family')
    const matches = await screen.findByRole('list', { name: 'Matching services in Police' })
    expect(within(matches).getByRole('link', { name: NAME }).getAttribute('href')).toBe('/departments/2/services/4')
  })

  it.each([
    ['a service without types', '/departments/2/services/5', {}],
    ['another department', '/departments/9/services/4', {}],
    ['a switched-off service', '/departments/2/services/4', { 'GET /api/v1/services/4': { ...tenant, is_active: false } }],
    ['an unknown service', '/departments/2/services/4', { 'GET /api/v1/services/4': jsonResponse(404, { detail: 'Service not found.' }) }],
    ['an odd address', '/departments/2/services/x', {}],
  ])('says "Page not found" for %s', async (_what, path, extra) => {
    setup(extra)
    renderApp(path)
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy()
  })
})

describe('a service that comes in types, on New Job', () => {
  it('asks for the type, and the service and title take its name', async () => {
    const posted = setup()
    renderApp('/jobs/new')
    await chooseService(user, NAME)
    const group = screen.getByRole('group', { name: 'Select the type' })
    expect(radios().map((r) => r.value)).toEqual(types.map((t) => t.name))
    expect(within(group).getByText('Co-workers or friends')).toBeTruthy()
    expect(pictures()).toEqual(['person', 'family', 'group', 'company'])
    // The picture adds nothing to what a screen reader says.
    expect(screen.getByRole('radio', { name: /^Individual ?One person$/ })).toBeTruthy()
    expect(chosen()).toBeUndefined()
    expect((await serviceBox()).value).toBe(NAME)

    // Without a type the job is not made.
    await pickCustomer()
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Choose the type.')
    expect(posted).toHaveLength(0)

    await user.click(screen.getByRole('radio', { name: /^Company or Business/ }))
    expect(screen.queryByText('Choose the type.')).toBeNull()
    expect((await serviceBox()).value).toBe(`${NAME}/Company or Business`)
    expect(title().value).toBe(`${NAME}/Company or Business`)
    // Changing one's mind.
    await user.click(screen.getByRole('radio', { name: /^Family/ }))
    expect(title().value).toBe(`${NAME}/Family`)
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ service_id: 4, service_type: 'Family', title: `${NAME}/Family` })
  })

  it('a type without a picture shows its first letter', async () => {
    const other = { ...tenant, types: [{ name: 'Senior citizen', note: null }, { name: 'Family', note: null }] }
    setup({ 'GET /api/v1/services/4': other })
    renderApp('/departments/2/services/4')
    await screen.findByRole('heading', { name: 'Select the type' })
    expect(pictures()).toEqual(['S', 'family'])
    expect(screen.getByRole('link', { name: 'Senior citizen' })).toBeTruthy()
  })

  it('is found by the name of a type', async () => {
    setup()
    renderApp('/jobs/new')
    await user.type(await serviceBox(), 'tenant company')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([NAME])
  })

  it('another service has no types and sends none; coming back asks again', async () => {
    const posted = setup()
    renderApp('/jobs/new')
    await chooseService(user, NAME)
    await user.click(screen.getByRole('radio', { name: /^Family/ }))
    await chooseService(user, 'Clearance certificate')
    expect(radios()).toHaveLength(0)
    expect(title().value).toBe('Clearance certificate')
    await chooseService(user, NAME)
    expect(chosen()).toBeUndefined()
    await chooseService(user, 'Clearance certificate')
    await pickCustomer()
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).not.toHaveProperty('service_type')
  })

  it('choosing the same service again keeps the type', async () => {
    setup()
    renderApp('/jobs/new')
    await chooseService(user, NAME)
    await user.click(screen.getByRole('radio', { name: /^Family/ }))
    await user.click(await serviceBox())
    await user.click(await screen.findByRole('option', { name: NAME }))
    expect(chosen()).toBe('Family')
  })

  it('an unknown type in the address is not chosen, and another job starts without one', async () => {
    setup()
    const first = renderApp('/jobs/new?service_id=4&service_type=Couple')
    await waitFor(() => expect(radios()).toHaveLength(4))
    expect(chosen()).toBeUndefined()
    first.unmount()

    const { router } = renderApp('/jobs/new?service_id=4&service_type=Family')
    await waitFor(() => expect(chosen()).toBe('Family'))
    await pickCustomer()
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await user.click(await screen.findByRole('button', { name: 'Create another job' }))
    expect(router.state.location.search).toBe('')
    expect((await serviceBox()).value).toBe('')
    expect(radios()).toHaveLength(0)
  })
})

describe('a type charged for each person, on New Job', () => {
  const USES = ['Commercial Use', 'Resident/Staff Accommodation', 'Rotating Staff/Guesthouse']
  const perPerson = {
    ...tenant,
    types: [
      { name: 'Individual', note: null, per_person: false, options: [] },
      { name: 'Family', note: null, per_person: true, options: [] },
      { name: 'Group of Individuals', note: null, per_person: true, options: [] },
      { name: 'Company or Business', note: null, per_person: true, options: USES },
    ],
  }
  const start = (over: Record<string, unknown> = {}) => {
    const service4 = { ...perPerson, ...over }
    return setup({
      'GET /api/v1/services': (url: URL) => jsonResponse(200, (url.searchParams.get('tab') ?? 'departments') === 'departments' ? [service4, pcc] : []),
      'GET /api/v1/services/4': service4,
    })
  }
  const people = () => screen.queryByLabelText('Number of people') as HTMLInputElement | null
  const sum = () => document.querySelector('.people-sum')?.textContent
  const pick = (name: string) => user.click(screen.getByRole('radio', { name: new RegExp(`^${name}`) }))
  const create = () => user.click(screen.getByRole('button', { name: 'Create job' }))

  it('asks a family how many people, shows 150 times that many, and sends the number', async () => {
    const posted = start()
    renderApp('/jobs/new')
    await chooseService(user, NAME)
    expect(people()).toBeNull()
    await pick('Individual')
    // One person: nothing more to say.
    expect(people()).toBeNull()

    await pick('Family')
    expect(people()?.value).toBe('')
    expect(sum()).toBe('₹150.00 for each person')
    await pickCustomer()
    await create()
    expect((await screen.findByRole('alert')).textContent).toBe('Enter how many people, from 1 to 500.')
    expect(people()?.getAttribute('aria-invalid')).toBe('true')
    expect(posted).toHaveLength(0)

    await user.type(people()!, '2')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sum()).toBe('2 × ₹150.00 = ₹300.00')
    expect(screen.getByText(/service fee ₹300\.00 for 2 people/)).toBeTruthy()
    // The number is not a part of the name.
    expect(title().value).toBe(`${NAME}/Family`)
    await create()
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ service_id: 4, service_type: 'Family', people_count: 2 })
    expect(posted[0]).not.toHaveProperty('service_option')
  })

  it('the buttons count up and down, and only a number from 1 to 500 is taken', async () => {
    start()
    renderApp('/jobs/new?service_id=4&service_type=Group%20of%20Individuals')
    await waitFor(() => expect(people()).toBeTruthy())
    const more = screen.getByRole('button', { name: 'One person more' })
    const less = screen.getByRole('button', { name: 'One person less' })
    await user.click(more)
    expect(people()?.value).toBe('1')
    expect(screen.getByText(/service fee ₹150\.00 for 1 person/)).toBeTruthy()
    await user.click(less)
    expect(people()?.value).toBe('1')
    await user.click(more)
    await user.click(more)
    expect(sum()).toBe('3 × ₹150.00 = ₹450.00')
    await user.clear(people()!)
    await user.type(people()!, '-5x00')
    expect(people()?.value).toBe('500')
    await user.click(more)
    expect(people()?.value).toBe('500')
    await user.clear(people()!)
    await user.type(people()!, '0')
    expect(sum()).toBe('₹150.00 for each person')
  })

  it('a company also says what it is for, out of three', async () => {
    const posted = start()
    renderApp('/jobs/new')
    await chooseService(user, NAME)
    await pickCustomer()
    await pick('Company or Business')
    const uses = screen.getByRole('group', { name: 'What is it for? (Company or Business)' })
    expect(within(uses).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(USES)
    expect(uses.querySelector('.type-logo')).toBeNull()
    await user.type(people()!, '4')
    await create()
    expect((await screen.findByRole('alert')).textContent).toBe('Choose what it is for.')
    expect(posted).toHaveLength(0)

    await pick('Resident/Staff Accommodation')
    // Both choices stay chosen: one of the types and one of its uses.
    expect(radios().filter((r) => r.checked).map((r) => r.value)).toEqual(['Company or Business', 'Resident/Staff Accommodation'])
    const full = `${NAME}/Company or Business/Resident/Staff Accommodation`
    expect(title().value).toBe(full)
    expect((await serviceBox()).value).toBe(full)
    await create()
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ service_type: 'Company or Business', service_option: 'Resident/Staff Accommodation', people_count: 4, title: full })
  })

  it('another type keeps the number but not the use; a type for one person sends neither', async () => {
    const posted = start()
    renderApp('/jobs/new')
    await chooseService(user, NAME)
    await pickCustomer()
    await pick('Company or Business')
    await pick('Commercial Use')
    await user.type(people()!, '6')
    await pick('Family')
    expect(people()?.value).toBe('6')
    expect(screen.queryByRole('radio', { name: 'Commercial Use' })).toBeNull()
    expect(title().value).toBe(`${NAME}/Family`)
    await pick('Individual')
    expect(people()).toBeNull()
    expect(screen.getByText(/service fee ₹150\.00/).textContent).not.toMatch(/people|person/)
    await create()
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ service_type: 'Individual' })
    expect(posted[0]).not.toHaveProperty('people_count')
    expect(posted[0]).not.toHaveProperty('service_option')
  })

  it('coming back to the service starts the count again', async () => {
    start()
    renderApp('/jobs/new')
    await chooseService(user, NAME)
    await pick('Family')
    await user.type(people()!, '3')
    await chooseService(user, 'Clearance certificate')
    expect(people()).toBeNull()
    await chooseService(user, NAME)
    await pick('Family')
    expect(people()?.value).toBe('')
  })

  it('a fee decided per job asks how many people but promises no amount', async () => {
    const posted = start({ fee_type: 'variable', default_service_fee: null })
    renderApp('/jobs/new')
    await chooseService(user, NAME)
    await pick('Family')
    await user.type(people()!, '3')
    expect(sum()).toBeUndefined()
    expect(screen.getByText(/service fee decided per job/)).toBeTruthy()
    await pickCustomer()
    await create()
    await waitFor(() => expect(posted[0]).toMatchObject({ people_count: 3 }))
  })

  it('the job page says how many people it is for, and other jobs say nothing', async () => {
    setup({ 'GET /api/v1/jobs/21': makeJob({ people_count: 3 }) })
    const first = renderApp('/jobs/21')
    expect((await screen.findByText('Number of people')).nextElementSibling?.textContent).toBe('3')
    first.unmount()
    setup()
    renderApp('/jobs/21')
    await screen.findByText('Due date')
    expect(screen.queryByText('Number of people')).toBeNull()
  })
})
