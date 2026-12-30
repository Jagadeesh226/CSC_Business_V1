import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, chooseService, employeeUser, jsonResponse, renderApp, serviceBox, stubFetch } from '../test/utils'
import { category, customer, customerSummary, makeChecklist, makeJob, makeVehicle, noFees, page, requirements, service } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'
import { pollConfig } from '../lib/documents'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  debounceConfig.ms = 5
  pollConfig.ms = 20
  pollConfig.maxMs = 3 * 60 * 1000
})
afterEach(() => vi.unstubAllGlobals())

function wizardRoutes(opts: { me?: object } = {}) {
  // The server keeps reading an uploaded document until a test sets `readingDone`, so the
  // "Reading" state lasts as long as the test needs instead of a few fast poll ticks.
  const state = { phase: 'none' as 'none' | 'processing' | 'needs_review', readingDone: false, checklistGets: 0, posted: undefined as unknown, uploaded: undefined as FormData | undefined }
  const routes = {
    'GET /api/v1/auth/me': opts.me ?? employeeUser,
    'GET /api/v1/services': [service],
    'GET /api/v1/service-categories': [category],
    'GET /api/v1/services/3/document-requirements': requirements,
    'GET /api/v1/customers': page([customerSummary]),
    'POST /api/v1/jobs': (_u: URL, init: RequestInit) => {
      state.posted = JSON.parse(String(init.body))
      return jsonResponse(201, makeJob())
    },
    'GET /api/v1/jobs/21': makeJob(),
    'GET /api/v1/jobs': page([]),
    'GET /api/v1/jobs/21/checklist': () => {
      state.checklistGets += 1
      if (state.phase === 'processing' && state.readingDone) state.phase = 'needs_review'
      return jsonResponse(200, makeChecklist(state.phase === 'none' ? undefined : state.phase))
    },
    'GET /api/v1/customers/7/documents': [],
    'POST /api/v1/customers/7/documents': (_u: URL, init: RequestInit) => {
      state.uploaded = init.body as FormData
      state.phase = 'processing'
      return jsonResponse(201, { id: 90 })
    },
    'GET /api/v1/jobs/21/fees': noFees,
    'GET /api/v1/users': page([employeeUser, adminUser]),
    'POST /api/v1/auth/logout': jsonResponse(200, {}),
  }
  return { routes, state }
}

async function fillAndCreate() {
  await chooseService(user, 'RC renewal')
  await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
  await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
  await user.click(screen.getByRole('button', { name: 'Create job' }))
  await screen.findByRole('heading', { name: 'Job J-0021 created' })
}

describe('new job wizard', () => {
  it('creates a job from service, mobile match and details, then uploads and follows OCR until it is done', async () => {
    const { routes, state } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')

    // 1. service: grouped by category, shows fee and required documents
    await user.click(await serviceBox())
    expect(within(screen.getByRole('listbox', { name: 'Services' })).getByRole('group', { name: 'Transport' })).toBeTruthy()
    await user.click(screen.getByRole('option', { name: 'RC renewal' }))
    expect(await screen.findByText(/service fee ₹250\.00/)).toBeTruthy()
    expect(await screen.findByText(/Documents: Aadhaar card/)).toBeTruthy()

    // 2. customer by mobile number
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    expect(screen.getByText(/9876543210/)).toBeTruthy()

    // 3. title prefilled from the service
    expect((screen.getByLabelText('Job title') as HTMLInputElement).value).toBe('RC renewal')
    await user.type(screen.getByLabelText('Due date (optional)'), '2026-12-05')
    await user.click(screen.getByRole('button', { name: 'Create job' }))

    expect(await screen.findByRole('heading', { name: 'Job J-0021 created' })).toBeTruthy()
    expect(state.posted).toEqual({
      customer_id: 7,
      service_id: 3,
      title: 'RC renewal',
      due_date: '2026-12-05',
      description: null,
      vehicle_id: null,
    })

    // 4. documents: upload to the checklist item
    const file = new File(['%PDF-1.4'], 'aadhaar.pdf', { type: 'application/pdf' })
    await user.upload(await screen.findByLabelText('Upload Aadhaar card'), file)
    await waitFor(() => expect(state.uploaded).toBeInstanceOf(FormData))
    expect(state.uploaded?.get('job_id')).toBe('21')
    expect(state.uploaded?.get('checklist_item_id')).toBe('31')
    expect(state.uploaded?.get('document_type_id')).toBe('11')
    expect((state.uploaded?.get('file') as File).name).toBe('aadhaar.pdf')

    // OCR progress is followed without the person doing anything...
    expect((await screen.findAllByText(/Reading document/)).length).toBeGreaterThan(0)
    const whileReading = state.checklistGets
    await waitFor(() => expect(state.checklistGets).toBeGreaterThan(whileReading + 1))
    expect(screen.getAllByText(/Reading document/).length).toBeGreaterThan(0)
    // ...until the server finishes reading and the document is ready for review
    state.readingDone = true
    const review = await screen.findByRole('link', { name: /Review/ })
    expect(review.getAttribute('href')).toBe('/documents/90')
    expect(screen.queryByText(/Reading documents\./)).toBeNull()

    // polling has stopped
    const settled = state.checklistGets
    await new Promise((r) => setTimeout(r, 150))
    expect(state.checklistGets).toBe(settled)

    // next actions
    expect(screen.getByRole('link', { name: 'Open customer' }).getAttribute('href')).toBe('/customers/7')
    expect(screen.getByRole('link', { name: 'Open job' }).getAttribute('href')).toBe('/jobs/21')
    expect(screen.getByRole('link', { name: 'Record payment' }).getAttribute('href')).toBe('/jobs/21#pay-heading')
  })

  it('stops polling when the person leaves the page', async () => {
    const { routes, state } = wizardRoutes()
    state.phase = 'processing' // never finishes reading
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    await screen.findByText(/Reading documents\./)
    await user.click(screen.getByRole('link', { name: 'Open customer' }))
    await waitFor(() => expect(screen.queryByText(/Reading documents\./)).toBeNull())
    const after = state.checklistGets
    await new Promise((r) => setTimeout(r, 120))
    expect(state.checklistGets).toBe(after)
  })

  it('creates a new customer inline when the number is unknown', async () => {
    const { routes } = wizardRoutes()
    let posted: unknown
    stubFetch({
      ...routes,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': (_u: URL, init: RequestInit) => {
        posted = JSON.parse(String(init.body))
        return jsonResponse(201, { customer: { ...customer, id: 9, name: 'New Person' }, possible_duplicates: [] })
      },
    })
    renderApp('/jobs/new')
    await user.type(await screen.findByLabelText('Customer name or phone number'), '9000000001')
    await screen.findByText('No existing customer matches.')
    await user.click(screen.getByRole('button', { name: 'Create new customer' }))
    expect((screen.getByLabelText('Mobile number') as HTMLInputElement).value).toBe('9000000001') // not retyped
    await user.type(screen.getByLabelText('Name'), 'New Person')
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    expect(await screen.findByText(/New Person/)).toBeTruthy()
    expect(posted).toMatchObject({ name: 'New Person', phone: '9000000001' })
  })

  it('a typed name prefills the Name field, not the mobile number', async () => {
    const { routes } = wizardRoutes()
    stubFetch({ ...routes, 'GET /api/v1/customers': page([]) })
    renderApp('/jobs/new')
    const input = await screen.findByLabelText('Customer name or phone number')
    expect(input.getAttribute('inputmode')).toBeNull()
    await user.type(input, 'Ravi Kumar')
    await screen.findByText('No existing customer matches.')
    await user.click(screen.getByRole('button', { name: 'Create new customer' }))
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar')
    expect((screen.getByLabelText('Mobile number') as HTMLInputElement).value).toBe('')
  })

  it('409 in the wizard shows matches; Use this customer selects them without creating', async () => {
    const { routes } = wizardRoutes()
    const posts: unknown[] = []
    stubFetch({
      ...routes,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': (_u: URL, init: RequestInit) => {
        posts.push(JSON.parse(String(init.body)))
        return jsonResponse(409, { detail: 'This customer may already exist.', possible_duplicates: [customerSummary] })
      },
    })
    renderApp('/jobs/new')
    await user.type(await screen.findByLabelText('Customer name or phone number'), '9876543210')
    await screen.findByText('No existing customer matches.')
    await user.click(screen.getByRole('button', { name: 'Create new customer' }))
    await user.type(screen.getByLabelText('Name'), 'Ravi K')
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await screen.findByRole('heading', { name: 'This customer may already exist' })
    await user.click(screen.getByRole('button', { name: /Use this customer/ }))
    expect(await screen.findByText(/Ravi Kumar/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Change customer' })).toBeTruthy()
    expect(posts).toHaveLength(1)
  })

  it('409 in the wizard: create anyway resends once with allow_duplicate and selects the new customer', async () => {
    const { routes } = wizardRoutes()
    const posts: Array<Record<string, unknown>> = []
    stubFetch({
      ...routes,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': (_u: URL, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        posts.push(body)
        return body.allow_duplicate
          ? jsonResponse(201, { customer: { ...customer, id: 9, name: 'New Person' }, possible_duplicates: [customerSummary] })
          : jsonResponse(409, { detail: 'This customer may already exist.', possible_duplicates: [customerSummary] })
      },
    })
    renderApp('/jobs/new')
    await user.type(await screen.findByLabelText('Customer name or phone number'), '9876543210')
    await screen.findByText('No existing customer matches.')
    await user.click(screen.getByRole('button', { name: 'Create new customer' }))
    await user.type(screen.getByLabelText('Name'), 'New Person')
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await screen.findByRole('heading', { name: 'This customer may already exist' })
    await user.click(screen.getByRole('button', { name: /different person/ }))
    expect(await screen.findByText(/New Person/)).toBeTruthy()
    expect(posts).toHaveLength(2)
    expect(posts[1]).toEqual({ ...posts[0], allow_duplicate: true })
  })

  it('fills in the customer from the URL', async () => {
    const { routes } = wizardRoutes()
    stubFetch({ ...routes, 'GET /api/v1/customers/7': customer })
    renderApp('/jobs/new?customer_id=7')
    expect(await screen.findByText(/9876543210/)).toBeTruthy()
    expect(screen.queryByLabelText('Customer name or phone number')).toBeNull()
  })

  it('asks for the missing pieces before creating', async () => {
    const { routes } = wizardRoutes()
    const fetchMock = stubFetch(routes)
    renderApp('/jobs/new')
    await user.click(await screen.findByRole('button', { name: 'Create job' }))
    expect(await screen.findByText('Choose a service.')).toBeTruthy()
    expect(screen.getByText('Choose or create a customer.')).toBeTruthy()
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(false)
  })

  it('shows the server message when the job cannot be created', async () => {
    const { routes } = wizardRoutes()
    stubFetch({ ...routes, 'POST /api/v1/jobs': jsonResponse(422, { detail: 'The selected service is inactive.' }) })
    renderApp('/jobs/new')
    await chooseService(user, 'RC renewal')
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    expect((await screen.findByRole('alert')).textContent).toContain('The selected service is inactive.')
  })

  it('lets admins assign people; employees only see who is assigned', async () => {
    const { routes } = wizardRoutes({ me: adminUser })
    let assigned: unknown
    stubFetch({
      ...routes,
      'POST /api/v1/jobs/21/assignments': (_u: URL, init: RequestInit) => {
        assigned = JSON.parse(String(init.body))
        return jsonResponse(201, makeJob({ assignees: [{ id: 2, name: 'Ravi Employee' }] }))
      },
      'GET /api/v1/jobs/21': makeJob({ assignees: [] }),
      'POST /api/v1/jobs': jsonResponse(201, makeJob({ assignees: [] })),
    })
    renderApp('/jobs/new')
    await fillAndCreate()
    await user.selectOptions(await screen.findByLabelText('Assign to'), 'Ravi Employee (Employee)')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(assigned).toEqual({ user_id: 2 }))
    expect(await screen.findByRole('button', { name: /Unassign/ })).toBeTruthy()
  })

  it('employees see the assignee without assignment controls', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    const section = screen.getByRole('heading', { name: '6. Assigned to' }).closest('section') as HTMLElement
    expect(within(section).getByText('Ravi Employee')).toBeTruthy()
    expect(within(section).queryByLabelText('Assign to')).toBeNull()
    expect(within(section).queryByRole('button', { name: /Unassign/ })).toBeNull()
  })
})

describe('unsaved changes', () => {
  it('asks before leaving a half-filled job and lets the person stay or leave', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await chooseService(user, 'RC renewal')

    await user.click(screen.getByRole('link', { name: 'Jobs' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Leave this page?' })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Stay on this page' }))
    await user.click(within(dialog).getByRole('button', { name: 'Stay on this page' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('heading', { name: 'New job' })).toBeTruthy()

    await user.click(screen.getByRole('link', { name: 'Jobs' }))
    await user.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByRole('heading', { name: 'Jobs' })).toBeTruthy()
  })

  it('sets the browser warning for closing the tab only while input is pending', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await screen.findByLabelText('Service')
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)

    await chooseService(user, 'RC renewal')
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)
  })

  it('does not warn after the job is created and nothing is pending', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    await user.click(screen.getByRole('link', { name: 'Jobs' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await screen.findByRole('heading', { name: 'Jobs' })).toBeTruthy()
  })

  it('warns after creation while a fee is typed but not added', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    await user.click(await screen.findByRole('button', { name: 'Add fee' }))
    await user.type(screen.getByLabelText('Amount (₹)'), '150')
    await user.click(screen.getByRole('link', { name: 'Jobs' }))
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
  })
})

describe('upload validation', () => {
  async function toDocuments() {
    const { routes, state } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    return { input: await screen.findByLabelText('Upload Aadhaar card'), state }
  }

  it('refuses a file type that is not JPEG, PNG or PDF', async () => {
    const { input, state } = await toDocuments()
    await user.upload(input, new File(['x'], 'notes.txt', { type: 'text/plain' }))
    expect((await screen.findByText(/"notes.txt" is not allowed/)).getAttribute('role')).toBe('alert')
    expect(state.uploaded).toBeUndefined()
  })

  it('refuses a file over 10 MB', async () => {
    const { input, state } = await toDocuments()
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.pdf', { type: 'application/pdf' })
    await user.upload(input, big)
    expect(await screen.findByText(/larger than 10 MB/)).toBeTruthy()
    expect(state.uploaded).toBeUndefined()
  })

  it('shows the server message when an upload is refused', async () => {
    const { routes } = wizardRoutes()
    stubFetch({ ...routes, 'POST /api/v1/customers/7/documents': jsonResponse(413, { detail: 'File too large.' }) })
    renderApp('/jobs/new')
    await fillAndCreate()
    await user.upload(await screen.findByLabelText('Upload Aadhaar card'), new File(['x'], 'a.png', { type: 'image/png' }))
    await user.click(await screen.findByRole('button', { name: 'Upload' }))
    expect(await screen.findByText('File too large.')).toBeTruthy()
  })

  it('offers a verified customer document for reuse and links it', async () => {
    const { routes } = wizardRoutes()
    let linked: unknown
    stubFetch({
      ...routes,
      'GET /api/v1/customers/7/documents': [
        {
          id: 70,
          customer_id: 7,
          document_type: { id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive' },
          filename: 'old-aadhaar.pdf',
          status: 'verified',
          verified_at: '2026-10-01T00:00:00Z',
          archived_at: null,
          reusable: true,
          job_ids: [],
        },
      ],
      'POST /api/v1/jobs/21/checklist/31/documents': (_u: URL, init: RequestInit) => {
        linked = JSON.parse(String(init.body))
        return jsonResponse(201, makeChecklist('verified'))
      },
      'GET /api/v1/jobs/21/checklist': () => jsonResponse(200, makeChecklist(linked ? 'verified' : undefined)),
    })
    renderApp('/jobs/new')
    await fillAndCreate()
    await user.selectOptions(await screen.findByLabelText('Reuse a verified Aadhaar card'), '70')
    await user.click(screen.getByRole('button', { name: 'Use this document' }))
    await waitFor(() => expect(linked).toEqual({ document_id: 70 }))
    await waitFor(() => expect(screen.getByText(/required documents ready/).textContent).toContain('1 of 1'))
  })
})


const vehicleService = { ...service, id: 4, name: 'Vehicle transfer', code: 'VT', requires_vehicle: true }
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
const callsTo = (fetchMock: ReturnType<typeof stubFetch>, method: string, path: string) =>
  fetchMock.mock.calls.filter(([u, init]) => {
    const url = new URL(String(u), 'http://localhost')
    return ((init as RequestInit | undefined)?.method ?? 'GET') === method && url.pathname === path
  })

describe('session ends while the page has unsaved input', () => {
  it('signing out goes to the login page', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    const { router } = renderApp('/jobs/new')
    await chooseService(user, 'RC renewal')
    await user.click(screen.getByRole('button', { name: /Ravi Employee/ }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
    expect(router.state.location.pathname).toBe('/login')
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('a 401 goes to the login page with the session-ended message', async () => {
    const { routes } = wizardRoutes()
    stubFetch({ ...routes, 'GET /api/v1/customers': jsonResponse(401, { detail: 'Not authenticated.' }) })
    const { router } = renderApp('/jobs/new')
    await user.type(await screen.findByLabelText('Customer name or phone number'), '9876543210')
    expect(await screen.findByText(/Your session has ended/)).toBeTruthy()
    expect(router.state.location.pathname).toBe('/login')
  })
})

describe('vehicle on a new job', () => {
  const vehicles = page([{ id: 55, registration_number: 'KA01AB1234', owner_name: null }])
  async function pickVehicle(routes: Record<string, unknown>) {
    stubFetch({
      ...routes,
      'GET /api/v1/services': [service, vehicleService],
      'GET /api/v1/services/4/document-requirements': [],
      'GET /api/v1/vehicles': vehicles,
    })
    renderApp('/jobs/new')
    await chooseService(user, 'Vehicle transfer')
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    await user.selectOptions(await screen.findByLabelText('Vehicle'), '55')
  }

  it('sends the vehicle when the service needs one', async () => {
    const { routes, state } = wizardRoutes()
    await pickVehicle(routes)
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await waitFor(() => expect(state.posted).toMatchObject({ service_id: 4, vehicle_id: 55 }))
  })

  it('does not send a stale vehicle after switching to a service without one', async () => {
    const { routes, state } = wizardRoutes()
    await pickVehicle(routes)
    await chooseService(user, 'RC renewal')
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await waitFor(() => expect(state.posted).toMatchObject({ service_id: 3, vehicle_id: null }))
  })

  it('forgets the vehicle when the customer changes', async () => {
    const { routes, state } = wizardRoutes()
    await pickVehicle(routes)
    await user.click(screen.getByRole('button', { name: 'Change customer' }))
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    expect((await screen.findByLabelText('Vehicle') as HTMLSelectElement).value).toBe('')
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await waitFor(() => expect(state.posted).toMatchObject({ vehicle_id: null }))
  })
})

describe('adding a vehicle from the new job form', () => {
  const added = { ...makeVehicle({ id: 77, registration_number: 'KA09ZZ9999', owner_name: null }) }

  function setup(response: Record<string, unknown> = added) {
    const { routes, state } = wizardRoutes()
    const list: Record<string, unknown>[] = []
    const posted: Record<string, unknown>[] = []
    stubFetch({
      ...routes,
      'GET /api/v1/services': [service, vehicleService],
      'GET /api/v1/services/4/document-requirements': [],
      'GET /api/v1/vehicles': () => jsonResponse(200, page(list)),
      'POST /api/v1/vehicles': (_u: URL, init: RequestInit) => {
        posted.push(JSON.parse(String(init.body)))
        list.push({ id: 77, registration_number: 'KA09ZZ9999', owner_name: null })
        return jsonResponse(201, response)
      },
    })
    return { state, posted }
  }

  it('replaces the "later step" text with an Add vehicle button', async () => {
    setup()
    renderApp('/jobs/new')
    await chooseService(user, 'Vehicle transfer')
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    expect(await screen.findByRole('button', { name: 'Add vehicle' })).toBeTruthy()
    expect(screen.queryByText(/comes in a later step/)).toBeNull()
  })

  it('saves the vehicle for the chosen customer, selects it, and keeps the other fields', async () => {
    const { state, posted } = setup()
    renderApp('/jobs/new')
    await chooseService(user, 'Vehicle transfer')
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    await user.type(screen.getByLabelText('Job title'), ' for Ravi')
    await user.type(screen.getByLabelText('Notes (optional)'), 'Bring the old RC')
    await user.click(await screen.findByRole('button', { name: 'Add vehicle' }))
    const dialog = await screen.findByRole('dialog', { name: /Add vehicle for Ravi Kumar/ })
    await user.type(within(dialog).getByLabelText('Registration number'), 'KA09ZZ9999')
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'two_wheeler')
    await user.click(within(dialog).getByRole('button', { name: 'Add vehicle' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The new vehicle is chosen, and nothing else was lost or submitted.
    await waitFor(() => expect((screen.getByLabelText('Vehicle') as HTMLSelectElement).value).toBe('77'))
    expect(posted[0]).toMatchObject({ customer_id: 7, registration_number: 'KA09ZZ9999', category: 'two_wheeler' })
    expect((screen.getByLabelText('Job title') as HTMLInputElement).value).toBe('Vehicle transfer for Ravi')
    expect((screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement).value).toBe('Bring the old RC')
    expect(state.posted).toBeUndefined() // the job itself was not created by saving the vehicle
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await waitFor(() => expect(state.posted).toMatchObject({ service_id: 4, vehicle_id: 77 }))
  })

  it('shows the document-number warning for the new vehicle, and drops it when the customer changes', async () => {
    setup({ ...added, document_registration_number: 'KA09ZZ9998' })
    renderApp('/jobs/new')
    await chooseService(user, 'Vehicle transfer')
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    await user.click(await screen.findByRole('button', { name: 'Add vehicle' }))
    const dialog = await screen.findByRole('dialog', { name: /Add vehicle for Ravi Kumar/ })
    await user.type(within(dialog).getByLabelText('Registration number'), 'KA09ZZ9999')
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'two_wheeler')
    await user.click(within(dialog).getByRole('button', { name: 'Add vehicle' }))
    expect(await screen.findByText(/The document says KA09ZZ9998; you typed KA09ZZ9999/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Change customer' }))
    expect(screen.queryByText(/The document says/)).toBeNull()
  })
})

describe('after the job is created', () => {
  it('tells an employee why they are assigned', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    expect(screen.getByText('You are assigned so you can keep working on it. An admin can change this.')).toBeTruthy()
  })

  it('does not show that hint to an admin', async () => {
    const { routes } = wizardRoutes({ me: adminUser })
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    expect(screen.queryByText(/You are assigned so you can keep working on it/)).toBeNull()
  })

  it('offers under "What next?" only what is not on the page already', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    const next = within(screen.getByRole('region', { name: 'What next?' }))
    expect([...next.getAllByRole('link'), ...next.getAllByRole('button')].map((e) => e.textContent)).toEqual([
      'Open customer',
      'Open job',
      'Record payment',
      'Create another job',
    ])
    // Documents are added in their own part of this page.
    expect(screen.getByRole('region', { name: '4. Documents' })).toBeTruthy()
  })
})

describe('new customer inside the wizard', () => {
  it('saving a customer does not trigger the job form validation (and React logs no errors)', async () => {
    const { routes } = wizardRoutes()
    stubFetch({
      ...routes,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': jsonResponse(201, { customer: { ...customer, id: 9, name: 'New Person' }, possible_duplicates: [] }),
    })
    renderApp('/jobs/new')
    await user.type(await screen.findByLabelText('Customer name or phone number'), '9000000001')
    await user.click(screen.getByRole('button', { name: 'Create new customer' }))
    await user.type(screen.getByLabelText('Name'), 'New Person')
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await screen.findByText(/New Person/)
    expect(screen.queryByText('Choose a service.')).toBeNull()
    expect(screen.queryByText('Enter a job title.')).toBeNull()
    expect(document.querySelector('form form')).toBeNull()
  })
})

describe('double submit', () => {
  it('sends one request for two rapid submits of Create job', async () => {
    const { routes } = wizardRoutes()
    const fetchMock = stubFetch({
      ...routes,
      'POST /api/v1/jobs': async () => {
        await delay(60)
        return jsonResponse(201, makeJob())
      },
    })
    renderApp('/jobs/new')
    await chooseService(user, 'RC renewal')
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    const form = screen.getByRole('form', { name: 'New job' })
    fireEvent.submit(form)
    fireEvent.submit(form)
    await screen.findByRole('heading', { name: 'Job J-0021 created' })
    expect(callsTo(fetchMock, 'POST', '/api/v1/jobs')).toHaveLength(1)
  })

  it('disables the Create button while the job is being created', async () => {
    const { routes } = wizardRoutes()
    stubFetch({
      ...routes,
      'POST /api/v1/jobs': async () => {
        await delay(80)
        return jsonResponse(201, makeJob())
      },
    })
    renderApp('/jobs/new')
    await chooseService(user, 'RC renewal')
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    const busy = await screen.findByRole('button', { name: 'Creating job...' })
    expect((busy as HTMLButtonElement).disabled).toBe(true)
    await screen.findByRole('heading', { name: 'Job J-0021 created' })
  })

  it('sends one request for two rapid submits of Add fee', async () => {
    const { routes } = wizardRoutes()
    const fetchMock = stubFetch({
      ...routes,
      'POST /api/v1/jobs/21/fees': async () => {
        await delay(60)
        return jsonResponse(201, { id: 6 })
      },
    })
    renderApp('/jobs/new')
    await fillAndCreate()
    await user.click(await screen.findByRole('button', { name: 'Add fee' }))
    await user.type(screen.getByLabelText('Description (optional)'), 'Stamp')
    await user.type(screen.getByLabelText('Amount (₹)'), '40')
    const form = screen.getByRole('form', { name: 'Add fee' })
    fireEvent.submit(form)
    fireEvent.submit(form)
    await waitFor(() => expect(callsTo(fetchMock, 'POST', '/api/v1/jobs/21/fees')).toHaveLength(1))
    await delay(120)
    expect(callsTo(fetchMock, 'POST', '/api/v1/jobs/21/fees')).toHaveLength(1)
  })
})

describe('unsaved-changes dialog', () => {
  it('makes the page behind inert, keeps Tab inside, and Escape means stay', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await chooseService(user, 'RC renewal')
    await user.click(screen.getByRole('link', { name: 'Jobs' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(document.querySelector('.shell')?.hasAttribute('inert')).toBe(true)
    const stay = within(dialog).getByRole('button', { name: 'Stay on this page' })
    const leave = within(dialog).getByRole('button', { name: 'Leave without saving' })
    expect(document.activeElement).toBe(stay)
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(leave)
    await user.tab()
    expect(document.activeElement).toBe(stay)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(document.querySelector('.shell')?.hasAttribute('inert')).toBe(false)
    expect(screen.getByRole('heading', { name: 'New job' })).toBeTruthy()
  })

  it('asks before "Create another job" while a fee is typed, and then starts fresh', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    await user.click(await screen.findByRole('button', { name: 'Add fee' }))
    await user.type(screen.getByLabelText('Amount (₹)'), '150')
    await user.click(screen.getByRole('button', { name: 'Create another job' }))
    expect(screen.getByText(/Starting another job now will lose it/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Job J-0021 created' })).toBeTruthy() // still on the created job
    await user.click(screen.getByRole('button', { name: 'Start another job anyway' }))
    expect(await screen.findByLabelText('Service')).toBeTruthy()
  })

  it('drops service_id from the address when starting another job, so the service is not kept', async () => {
    const { routes } = wizardRoutes()
    stubFetch({ ...routes, 'GET /api/v1/services/3': service })
    const { router } = renderApp('/jobs/new?service_id=3')
    const box = await serviceBox()
    await waitFor(() => expect(box.value).toBe('RC renewal'))
    await fillAndCreate()
    await user.click(await screen.findByRole('button', { name: 'Create another job' }))
    const fresh = await serviceBox()
    expect(router.state.location.search).toBe('')
    expect(fresh.value).toBe('')
  })

  it('shows the created job again after opening another page and coming back', async () => {
    const { routes } = wizardRoutes()
    stubFetch({ ...routes, 'GET /api/v1/customers/7': customer, 'GET /api/v1/customers/7/photo': jsonResponse(404, { detail: 'No picture' }), 'GET /api/v1/vehicles': page([]) })
    const { router } = renderApp('/jobs/new')
    await fillAndCreate()
    expect(router.state.location.search).toBe('?job=21')
    await user.click(await screen.findByRole('link', { name: 'Open customer' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/customers/7'))
    await act(() => router.navigate(-1))
    expect(await screen.findByRole('heading', { name: 'Job J-0021 created' })).toBeTruthy()
  })

  it('New Job in the menu gives an empty form while a created job is shown', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    const { router } = renderApp('/jobs/new?job=21')
    await screen.findByRole('heading', { name: 'Job J-0021 created' })
    await user.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'New Job' }))
    expect((await serviceBox()).value).toBe('')
    expect(router.state.location.search).toBe('')
  })

  it('starts fresh at once when nothing is pending', async () => {
    const { routes } = wizardRoutes()
    stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    await user.click(screen.getByRole('button', { name: 'Create another job' }))
    expect(await screen.findByLabelText('Service')).toBeTruthy()
  })
})

describe('customer picker', () => {
  it('searches only from 4 digits (or 3 letters)', async () => {
    const { routes } = wizardRoutes()
    const fetchMock = stubFetch(routes)
    renderApp('/jobs/new')
    const input = await screen.findByLabelText('Customer name or phone number')
    await user.type(input, '987')
    await delay(60)
    expect(callsTo(fetchMock, 'GET', '/api/v1/customers')).toHaveLength(0)
    await user.type(input, '6')
    await waitFor(() => expect(callsTo(fetchMock, 'GET', '/api/v1/customers').length).toBeGreaterThan(0))
  })
})

describe('permissions on the wizard', () => {
  it('employees never ask for the user list', async () => {
    const { routes } = wizardRoutes()
    const fetchMock = stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    await screen.findByRole('heading', { name: '6. Assigned to' })
    expect(callsTo(fetchMock, 'GET', '/api/v1/users')).toHaveLength(0)
  })
})

describe('document reading', () => {
  it('keeps polling while a document is only uploaded (the worker has not picked it up)', async () => {
    const { routes, state } = wizardRoutes()
    stubFetch({
      ...routes,
      'GET /api/v1/jobs/21/checklist': () => {
        state.checklistGets += 1
        return jsonResponse(200, makeChecklist('uploaded'))
      },
    })
    renderApp('/jobs/new')
    await fillAndCreate()
    await waitFor(() => expect(state.checklistGets).toBeGreaterThan(3))
  })

  it('stops polling after the time limit and offers Check again', async () => {
    const { routes, state } = wizardRoutes()
    pollConfig.maxMs = 150
    stubFetch({
      ...routes,
      'GET /api/v1/jobs/21/checklist': () => {
        state.checklistGets += 1
        return jsonResponse(200, makeChecklist('processing'))
      },
    })
    renderApp('/jobs/new')
    await fillAndCreate()
    expect(await screen.findByText(/taking longer than usual/)).toBeTruthy()
    await delay(60)
    const settled = state.checklistGets
    await delay(150)
    expect(state.checklistGets).toBe(settled)
    await user.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(state.checklistGets).toBeGreaterThan(settled))
  })

  it('refreshes the job when reading finishes, so document progress is current', async () => {
    const { routes } = wizardRoutes()
    let reads = 0
    let jobGets = 0
    stubFetch({
      ...routes,
      'GET /api/v1/jobs/21': () => {
        jobGets += 1
        return jsonResponse(200, makeJob())
      },
      'GET /api/v1/jobs/21/checklist': () => {
        reads += 1
        return jsonResponse(200, makeChecklist(reads >= 3 ? 'needs_review' : 'processing'))
      },
    })
    renderApp('/jobs/new')
    await fillAndCreate()
    const before = jobGets
    await screen.findByRole('link', { name: /Review/ })
    await waitFor(() => expect(jobGets).toBeGreaterThan(before))
  })

  it('sends uploads without a JSON content type', async () => {
    const { routes, state } = wizardRoutes()
    const fetchMock = stubFetch(routes)
    renderApp('/jobs/new')
    await fillAndCreate()
    await user.upload(await screen.findByLabelText('Upload Aadhaar card'), new File(['x'], 'a.png', { type: 'image/png' }))
    await user.click(await screen.findByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(state.uploaded).toBeInstanceOf(FormData))
    const [, init] = callsTo(fetchMock, 'POST', '/api/v1/customers/7/documents')[0]
    const headers = ((init as RequestInit).headers ?? {}) as Record<string, string>
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('content-type')
  })

  it('offers only verified documents for reuse', async () => {
    const { routes } = wizardRoutes()
    const doc = (id: number, status: string) => ({
      id,
      customer_id: 7,
      document_type: { id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive' },
      filename: `doc-${id}.pdf`,
      status,
      verified_at: null,
      archived_at: null,
      reusable: true,
      job_ids: [],
    })
    stubFetch({ ...routes, 'GET /api/v1/customers/7/documents': [doc(70, 'needs_review'), doc(71, 'verified')] })
    renderApp('/jobs/new')
    await fillAndCreate()
    const select = await screen.findByLabelText('Reuse a verified Aadhaar card')
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2))
    expect(within(select).queryByText(/doc-70/)).toBeNull()
    expect(within(select).getByText(/doc-71/)).toBeTruthy()
  })
})
