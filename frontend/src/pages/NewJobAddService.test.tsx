import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { category, customerSummary, makeChecklist, makeJob, noFees, page, service } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  debounceConfig.ms = 5
})
afterEach(() => vi.unstubAllGlobals())

const docType = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  code: name.toLowerCase().replace(/ /g, '_'),
  name,
  description: null,
  is_active: true,
  ocr_fields: [],
  sensitivity: 'normal',
  sort_order: id,
  ...over,
})
const docTypes = [docType(11, 'Aadhaar card'), docType(12, 'Photo'), docType(13, 'Old form', { is_active: false })]

interface Opts {
  me?: object
  postService?: (body: Record<string, unknown>, n: number, list: Record<string, unknown>[]) => Response | undefined
  postRequirement?: (body: Record<string, unknown>, n: number) => Response | undefined
  docTypesFail?: boolean
  existing?: { document_type: { id: number }; sort_order: number }[]
}

function setup(opts: Opts = {}) {
  const services: Record<string, unknown>[] = [service]
  const serviceBodies: Record<string, unknown>[] = []
  const reqBodies: Record<string, unknown>[] = []
  let reqListCalls = 0
  const routes = {
    'GET /api/v1/auth/me': opts.me ?? adminUser,
    'GET /api/v1/services': () => jsonResponse(200, services),
    'GET /api/v1/service-categories': [category],
    'GET /api/v1/document-types': (u: URL) =>
      opts.docTypesFail
        ? jsonResponse(500, { detail: 'Could not load.' })
        : jsonResponse(200, u.searchParams.get('active') === 'true' ? docTypes.filter((t) => t.is_active) : docTypes),
    'POST /api/v1/services': (_u: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      serviceBodies.push(body)
      const res = opts.postService?.(body, serviceBodies.length, services)
      if (res) return res
      // The real server refuses a code that is already taken.
      if (services.some((x) => x.code === body.code)) return jsonResponse(409, { detail: 'A service with this code already exists.' })
      const created = { ...service, id: 49 + services.length, name: body.name, code: body.code, requires_vehicle: body.requires_vehicle, fee_type: body.fee_type, default_service_fee: body.default_service_fee ?? null }
      services.push(created)
      return jsonResponse(201, created)
    },
    'POST /api/v1/services/50/document-requirements': (_u: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      reqBodies.push(body)
      return opts.postRequirement?.(body, reqBodies.length) ?? jsonResponse(201, { id: reqBodies.length })
    },
    'GET /api/v1/services/50/document-requirements': () => {
      reqListCalls += 1
      return jsonResponse(200, opts.existing ?? [])
    },
    'GET /api/v1/customers': page([customerSummary]),
    'GET /api/v1/vehicles': page([{ id: 5, registration_number: 'KA01AB1234', owner_name: null }]),
    'POST /api/v1/jobs': jsonResponse(201, makeJob({ title: 'Passport photo' })),
    'GET /api/v1/jobs/21': makeJob(),
    'GET /api/v1/jobs': page([]),
    'GET /api/v1/jobs/21/checklist': makeChecklist(),
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/jobs/21/fees': noFees,
    'GET /api/v1/users': page([employeeUser, adminUser]),
    'POST /api/v1/auth/logout': jsonResponse(200, {}),
  }
  stubFetch(routes)
  return { serviceBodies, reqBodies, services, reqListCalls: () => reqListCalls }
}

async function openForm() {
  await user.click(await screen.findByRole('button', { name: 'Add a new service' }))
  return screen.findByRole('form', { name: 'Add a new service' })
}

async function fillForm(form: HTMLElement, name = 'Passport photo', docs: string[] = []) {
  await user.type(within(form).getByLabelText('Service name'), name)
  await user.selectOptions(await within(form).findByLabelText('Category'), 'Transport')
  for (const d of docs) await user.click(await within(form).findByLabelText(d))
}

describe('New job: choosing a service', () => {
  it('has no search box and still groups services by category', async () => {
    setup({ me: employeeUser })
    renderApp('/jobs/new')
    const select = await screen.findByLabelText('Service')
    expect(screen.queryByLabelText('Search services')).toBeNull()
    expect(within(select).getByRole('group', { name: 'Transport' })).toBeTruthy()
  })

  it('does not offer "Add a new service" to an employee', async () => {
    setup({ me: employeeUser })
    renderApp('/jobs/new')
    await screen.findByLabelText('Service')
    await screen.findByLabelText('Customer mobile number')
    expect(screen.queryByRole('button', { name: 'Add a new service' })).toBeNull()
  })
})

describe('New job: add a new service (admin)', () => {
  it('saves the service and its documents, selects it, and the job can be created', async () => {
    const { serviceBodies, reqBodies } = setup()
    renderApp('/jobs/new')
    const form = await openForm()
    expect(document.activeElement).toBe(within(form).getByLabelText('Service name'))
    // Only active document types are offered.
    await within(form).findByLabelText('Photo')
    expect(within(form).queryByLabelText('Old form')).toBeNull()
    await user.type(within(form).getByLabelText('Service name'), '  Passport photo (2 copies)  ')
    await user.selectOptions(await within(form).findByLabelText('Category'), 'Transport')
    await user.click(within(form).getByLabelText('Fixed amount'))
    await user.type(within(form).getByLabelText('Fixed amount (₹)'), '120.50')
    await user.click(within(form).getByLabelText('Aadhaar card'))
    await user.click(within(form).getByLabelText('Photo'))
    await user.click(within(form).getByRole('button', { name: 'Save service' }))

    expect(await screen.findByText('Service Passport photo (2 copies) added with 2 documents.')).toBeTruthy()
    expect(serviceBodies).toEqual([
      {
        category_id: 1,
        name: 'Passport photo (2 copies)',
        code: 'PASSPORT_PHOTO_2_COPIES',
        fee_type: 'fixed',
        default_service_fee: '120.50',
        requires_vehicle: false,
        sort_order: 0,
      },
    ])
    expect(reqBodies).toEqual([
      { document_type_id: 11, allow_multiple: false, is_required: true, sort_order: 10 },
      { document_type_id: 12, allow_multiple: false, is_required: true, sort_order: 20 },
    ])
    expect(screen.queryByRole('form', { name: 'Add a new service' })).toBeNull()
    await waitFor(() => expect((screen.getByLabelText('Service') as HTMLSelectElement).value).toBe('50'))
    expect((screen.getByLabelText('Job title') as HTMLInputElement).value).toBe('Passport photo (2 copies)')

    await user.type(screen.getByLabelText('Customer mobile number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Use existing customer/ }))
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    expect(await screen.findByRole('heading', { name: 'Job J-0021 created' })).toBeTruthy()
  })

  it('a varying fee sends fee_type variable and no default fee; no documents is allowed', async () => {
    const { serviceBodies, reqBodies } = setup()
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(await screen.findByText('Service Passport photo added with 0 documents.')).toBeTruthy()
    expect(serviceBodies[0]).toEqual({ category_id: 1, name: 'Passport photo', code: 'PASSPORT_PHOTO', fee_type: 'variable', requires_vehicle: false, sort_order: 0 })
    expect('default_service_fee' in serviceBodies[0]).toBe(false)
    expect(reqBodies).toEqual([])
  })

  it('needs a name and a category, and an amount when the fee is fixed', async () => {
    const { serviceBodies } = setup()
    renderApp('/jobs/new')
    const form = await openForm()
    await within(form).findByLabelText('Category')
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(within(form).getByText('Enter the service name.')).toBeTruthy()
    expect(within(form).getByText('Choose a category.')).toBeTruthy()
    await fillForm(form)
    await user.click(within(form).getByLabelText('Fixed amount'))
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(within(form).getByText(/Enter the fee as an amount/)).toBeTruthy()
    expect(serviceBodies).toHaveLength(0)
  })

  it('Cancel closes the form and returns focus to the button', async () => {
    setup()
    renderApp('/jobs/new')
    const form = await openForm()
    await user.click(within(form).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('form', { name: 'Add a new service' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a new service' })))
  })

  it('retries with a suffixed code when the code is taken', async () => {
    const { serviceBodies } = setup({
      postService: (_b, n) => (n < 3 ? jsonResponse(409, { detail: 'A service with this code already exists.' }) : undefined),
    })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(await screen.findByText('Service Passport photo added with 0 documents.')).toBeTruthy()
    expect(serviceBodies.map((b) => b.code)).toEqual(['PASSPORT_PHOTO', 'PASSPORT_PHOTO_2', 'PASSPORT_PHOTO_3'])
  })

  it('shows any other server error at the top of the form', async () => {
    const { serviceBodies } = setup({ postService: () => jsonResponse(500, { detail: 'Database is busy.' }) })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(await within(form).findByText('Database is busy.')).toBeTruthy()
    expect(serviceBodies).toHaveLength(1)
  })

  it('shows a taken name at the name field and does not retry', async () => {
    const { serviceBodies } = setup({ postService: () => jsonResponse(409, { detail: 'A service with this name already exists.' }) })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(await within(form).findByText('A service with this name already exists. Pick it from the list instead.')).toBeTruthy()
    expect(serviceBodies).toHaveLength(1)
    expect(screen.getByRole('form', { name: 'Add a new service' })).toBeTruthy()
  })

  it('does not reuse a switched-off service after a code clash, and says so at the name field', async () => {
    const { serviceBodies, reqBodies } = setup({
      postService: (body, n, list) => {
        if (n !== 1) return undefined
        list.push({ ...service, id: 60, name: body.name, code: body.code, is_active: false })
        return jsonResponse(409, { detail: 'A service with this code already exists.' })
      },
    })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form, 'Passport photo', ['Photo'])
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(await within(form).findByText(/exists but is switched off/)).toBeTruthy()
    expect(serviceBodies).toHaveLength(1)
    expect(reqBodies).toHaveLength(0)
  })

  it('says a taken name is switched off when the same-named service is inactive', async () => {
    const { serviceBodies } = setup({
      postService: (body, _n, list) => {
        list.push({ ...service, id: 60, name: body.name, code: 'OTHER', is_active: false })
        return jsonResponse(409, { detail: 'A service with this name already exists.' })
      },
    })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(await within(form).findByText(/exists but is switched off/)).toBeTruthy()
    expect(within(form).queryByText(/Pick it from the list/)).toBeNull()
    expect(serviceBodies).toHaveLength(1)
  })

  it('a service that needs a vehicle sends requires_vehicle and shows the vehicle field in step 3', async () => {
    const { serviceBodies } = setup()
    renderApp('/jobs/new')
    const form = await openForm()
    expect((within(form).getByLabelText('Needs a vehicle') as HTMLInputElement).checked).toBe(false)
    await fillForm(form, 'RC transfer')
    await user.click(within(form).getByLabelText('Needs a vehicle'))
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    await screen.findByText(/Service RC transfer added/)
    expect(serviceBodies[0].requires_vehicle).toBe(true)
    await user.type(screen.getByLabelText('Customer mobile number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Use existing customer/ }))
    expect(await screen.findByLabelText('Vehicle')).toBeTruthy()
  })

  it('shows a 403 from the server', async () => {
    setup({ postService: () => jsonResponse(403, { detail: 'Admins only.' }) })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect((await within(form).findByRole('alert')).textContent).toBeTruthy()
    expect(screen.getByRole('form', { name: 'Add a new service' })).toBeTruthy()
  })

  it('after a document fails, Save again adds only the missing document and no second service', async () => {
    let failSecond = true
    const { serviceBodies, reqBodies } = setup({
      postRequirement: (body) => (body.document_type_id === 12 && failSecond ? jsonResponse(500, { detail: 'Boom' }) : undefined),
      existing: [{ document_type: { id: 11 }, sort_order: 10 }],
    })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form, 'Passport photo', ['Aadhaar card', 'Photo'])
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    const alert = await within(form).findByText(/The service was saved but some documents were not added/)
    expect(alert.textContent).toMatch(/Photo/)
    expect(serviceBodies).toHaveLength(1)
    expect(reqBodies).toHaveLength(2)
    // The document that was saved is ticked and cannot be unticked; the failed one can.
    const aadhaar = within(form).getByLabelText(/Aadhaar card/) as HTMLInputElement
    expect(aadhaar.checked).toBe(true)
    expect(aadhaar.disabled).toBe(true)
    expect((within(form).getByLabelText('Photo') as HTMLInputElement).disabled).toBe(false)

    failSecond = false
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(await screen.findByText('Service Passport photo added with 2 documents.')).toBeTruthy()
    expect(serviceBodies).toHaveLength(1)
    // Aadhaar was already there; only Photo was posted again.
    expect(reqBodies.map((b) => b.document_type_id)).toEqual([11, 12, 12])
    expect(reqBodies[2]).toEqual({ document_type_id: 12, allow_multiple: false, is_required: true, sort_order: 20 })
  })

  it('keeps a saved service when Cancel is pressed after a document failed, and never makes a second one', async () => {
    const { serviceBodies, services } = setup({
      postRequirement: () => jsonResponse(500, { detail: 'Boom' }),
    })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form, 'Passport photo', ['Photo'])
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    await within(form).findByText(/The service was saved but some documents were not added/)
    await user.click(within(form).getByRole('button', { name: 'Cancel' }))

    // The saved service is in the list and selected, and the message says what is missing.
    const select = screen.getByLabelText('Service') as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('50'))
    expect(within(select).getByRole('option', { name: 'Passport photo' })).toBeTruthy()
    expect(screen.getByText(/Service Passport photo was saved, but these documents were not added: Photo/)).toBeTruthy()

    // Adding the same name and category again reuses it: no CODE_2 service.
    const again = await openForm()
    await fillForm(again, 'passport photo ')
    await user.click(within(again).getByRole('button', { name: 'Save service' }))
    expect(await screen.findByText('Service Passport photo added with 0 documents.')).toBeTruthy()
    expect(serviceBodies.map((b) => b.code)).toEqual(['PASSPORT_PHOTO', 'PASSPORT_PHOTO'])
    expect(services).toHaveLength(2)
  })

  it('reuses the service when the first answer was lost and the code now clashes', async () => {
    const { serviceBodies, reqBodies } = setup({
      postService: (body, n, list) => {
        if (n !== 1) return undefined
        // The server saved it, but the answer never arrived.
        list.push({ ...service, id: 50, name: body.name, code: body.code })
        throw new TypeError('network down')
      },
    })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form, 'Passport photo', ['Photo'])
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    await within(form).findByRole('alert')
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(await screen.findByText('Service Passport photo added with 1 document.')).toBeTruthy()
    expect(serviceBodies.map((b) => b.code)).toEqual(['PASSPORT_PHOTO', 'PASSPORT_PHOTO'])
    expect(reqBodies).toEqual([{ document_type_id: 12, allow_multiple: false, is_required: true, sort_order: 10 }])
  })

  it('uses a random code for a name with no Latin letters or digits', async () => {
    const { serviceBodies } = setup()
    renderApp('/jobs/new')
    for (const name of ['आधार अपडेट', 'ఆధార్ అప్‌డేట్']) {
      const form = await openForm()
      await fillForm(form, name)
      await user.click(within(form).getByRole('button', { name: 'Save service' }))
      await screen.findByText(`Service ${name} added with 0 documents.`)
    }
    const codes = serviceBodies.map((b) => b.code as string)
    expect(codes).toHaveLength(2)
    for (const c of codes) expect(c).toMatch(/^SERVICE_[A-Z0-9]{6}$/)
    expect(codes[0]).not.toBe(codes[1])
  })

  it('shows a plain message when no unique code can be found', async () => {
    const { serviceBodies } = setup({ postService: () => jsonResponse(409, { detail: 'A service with this code already exists.' }) })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    expect(await within(form).findByText('Could not save this service. Try a slightly different name.')).toBeTruthy()
    expect(within(form).queryByText(/code already exists/)).toBeNull()
    expect(serviceBodies).toHaveLength(5)
  })

  it('moves focus to the Service list after saving', async () => {
    setup()
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    await screen.findByText(/added with 0 documents/)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Service')))
  })

  it('clears the "added" message when another service is picked', async () => {
    setup()
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await user.click(within(form).getByRole('button', { name: 'Save service' }))
    await screen.findByText(/added with 0 documents/)
    await user.selectOptions(screen.getByLabelText('Service'), 'RC renewal')
    expect(screen.queryByText(/added with 0 documents/)).toBeNull()
  })

  it('cannot save while document types failed to load', async () => {
    const { serviceBodies } = setup({ docTypesFail: true })
    renderApp('/jobs/new')
    const form = await openForm()
    await fillForm(form)
    await within(form).findByText('Could not load.')
    const save = within(form).getByRole('button', { name: 'Save service' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await user.click(save)
    expect(serviceBodies).toHaveLength(0)
  })

  it('counts a half-filled add form as unsaved work', async () => {
    setup()
    renderApp('/jobs/new')
    const form = await openForm()
    await user.type(within(form).getByLabelText('Service name'), 'Draft')
    await user.click(screen.getByRole('link', { name: 'Jobs' }))
    expect(await screen.findByRole('alertdialog', { name: 'Leave this page?' })).toBeTruthy()
  })
})
