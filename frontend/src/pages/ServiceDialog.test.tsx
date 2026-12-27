import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { category, requirements, service } from '../test/fixtures'

const user = userEvent.setup({ applyAccept: false })
const CODE = 'Code (made from the name, you can change it)'

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const docType = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  code: name.toUpperCase().replace(/ /g, '_'),
  name,
  description: null,
  sensitivity: 'normal',
  needs_verification: true,
  ocr_fields: [],
  vehicle_role: null,
  is_active: true,
  sort_order: id,
  ...over,
})
const types = [docType(11, 'Aadhaar card'), docType(12, 'Photo'), docType(13, 'Old form', { is_active: false })]

interface Opts {
  types?: unknown[]
  categories?: unknown[]
  postService?: (n: number, list: Record<string, unknown>[], created: Record<string, unknown>) => Response | undefined
  postRequirement?: (body: Record<string, unknown>) => Response | undefined
}

function setup(opts: Opts = {}) {
  const serviceBodies: Record<string, unknown>[] = []
  const reqBodies: Record<string, unknown>[] = []
  const created = { ...service, id: 9, name: 'Passport photo', code: 'PASSPORT_PHOTO' }
  const list: Record<string, unknown>[] = [service]
  stubFetch({
    'GET /api/v1/auth/me': adminUser,
    'GET /api/v1/service-categories': opts.categories ?? [category],
    'GET /api/v1/services': () => jsonResponse(200, list),
    'GET /api/v1/document-types': opts.types ?? types,
    'POST /api/v1/services': (_u: URL, init: RequestInit) => {
      serviceBodies.push(JSON.parse(String(init.body)))
      return opts.postService?.(serviceBodies.length, list, created) ?? jsonResponse(201, created)
    },
    'POST /api/v1/services/9/document-requirements': (_u: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      reqBodies.push(body)
      return opts.postRequirement?.(body) ?? jsonResponse(201, { ...requirements[0], id: reqBodies.length })
    },
    'GET /api/v1/services/9': created,
    'GET /api/v1/services/9/document-requirements': [],
  })
  return { serviceBodies, reqBodies }
}

async function openDialog() {
  await user.click(await screen.findByRole('button', { name: 'Add service' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add a service' })
  await within(dialog).findByLabelText('Aadhaar card')
  return dialog
}

async function fill(dialog: HTMLElement, name = 'Passport photo') {
  await user.type(within(dialog).getByLabelText('Name'), name)
  await user.selectOptions(within(dialog).getByLabelText('Category'), '1')
  await user.click(within(dialog).getByLabelText('Varies per job'))
}

describe('Services: add service with documents', () => {
  it('posts the ticked documents one by one, then opens the service page', async () => {
    const { serviceBodies, reqBodies } = setup()
    renderApp('/services')
    const dialog = await openDialog()
    // Only active document types are offered.
    expect(within(dialog).queryByLabelText('Old form')).toBeNull()
    await user.type(within(dialog).getByLabelText('Name'), '  Passport photo (2 copies)  ')
    await user.selectOptions(within(dialog).getByLabelText('Category'), '1')
    await user.type(within(dialog).getByLabelText('Amount (₹)'), '120.50')
    await user.click(within(dialog).getByLabelText('Aadhaar card'))
    await user.click(within(dialog).getByLabelText('Photo'))
    // Required is on by default; the second one is made optional and allows several files.
    expect((within(dialog).getByLabelText('Required: Aadhaar card') as HTMLInputElement).checked).toBe(true)
    await user.click(within(dialog).getByLabelText('Required: Photo'))
    await user.click(within(dialog).getByLabelText('More than one file: Photo'))
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))

    expect(await screen.findByRole('heading', { name: 'Passport photo' })).toBeTruthy()
    expect(serviceBodies).toEqual([
      {
        category_id: 1,
        name: 'Passport photo (2 copies)',
        code: 'PASSPORT_PHOTO_2_COPIES',
        description: null,
        fee_type: 'fixed',
        default_service_fee: '120.50',
        requires_vehicle: false,
        sort_order: 0,
        types: [],
      },
    ])
    expect(reqBodies).toEqual([
      { document_type_id: 11, is_required: true, allow_multiple: false, description: null, sort_order: 10 },
      { document_type_id: 12, is_required: false, allow_multiple: true, description: null, sort_order: 20 },
    ])
  })

  it('makes the code from the name until the admin edits it', async () => {
    const { serviceBodies } = setup()
    renderApp('/services')
    const dialog = await openDialog()
    const code = within(dialog).getByLabelText(CODE) as HTMLInputElement
    await user.type(within(dialog).getByLabelText('Name'), 'RC transfer')
    expect(code.value).toBe('RC_TRANSFER')
    await user.clear(code)
    await user.type(code, 'my-code')
    await user.type(within(dialog).getByLabelText('Name'), ' now')
    expect(code.value).toBe('my-code')
    await user.selectOptions(within(dialog).getByLabelText('Category'), '1')
    await user.click(within(dialog).getByLabelText('Varies per job'))
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    await screen.findByRole('heading', { name: 'Passport photo' })
    expect(serviceBodies[0].code).toBe('my-code')
  })

  it('uses a random visible code for a name with no Latin letters or digits', async () => {
    const { serviceBodies } = setup()
    renderApp('/services')
    const dialog = await openDialog()
    await fill(dialog, 'आధార్')
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    await screen.findByRole('heading', { name: 'Passport photo' })
    expect(serviceBodies[0].code as string).toMatch(/^SERVICE_[A-Z0-9]{6}$/)
  })

  it('after a document fails it names it, keeps the service, and Try again posts only the missing one', async () => {
    let fail = true
    const { serviceBodies, reqBodies } = setup({
      postRequirement: (b) => (b.document_type_id === 12 && fail ? jsonResponse(500, { detail: 'Boom' }) : undefined),
    })
    renderApp('/services')
    const dialog = await openDialog()
    await fill(dialog)
    await user.click(within(dialog).getByLabelText('Aadhaar card'))
    await user.click(within(dialog).getByLabelText('Photo'))
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    const alert = await within(dialog).findByText(/was saved, but these documents were not added/)
    expect(alert.textContent).toMatch(/Photo \(Boom\)/)
    expect(alert.textContent).not.toMatch(/Aadhaar/)
    expect(serviceBodies).toHaveLength(1)
    // The service fields are locked; the document that was saved cannot be unticked.
    expect(within(dialog).getByLabelText('Name').matches(':disabled')).toBe(true)
    expect((within(dialog).getByLabelText(/^Aadhaar card/) as HTMLInputElement).disabled).toBe(true)

    fail = false
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Passport photo' })).toBeTruthy()
    expect(serviceBodies).toHaveLength(1)
    expect(reqBodies.map((b) => b.document_type_id)).toEqual([11, 12, 12])
  })

  it('Close after a failed document does not lose the service or create a second one', async () => {
    const { serviceBodies } = setup({ postRequirement: () => jsonResponse(500, { detail: 'Boom' }) })
    renderApp('/services')
    const dialog = await openDialog()
    await fill(dialog)
    await user.click(within(dialog).getByLabelText('Photo'))
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    await within(dialog).findByText(/was saved, but these documents were not added/)
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(serviceBodies).toHaveLength(1)
  })

  it('does not post documents when the service itself is refused', async () => {
    const { reqBodies } = setup({ postService: () => jsonResponse(409, { detail: 'A service with this code already exists.' }) })
    renderApp('/services')
    const dialog = await openDialog()
    await fill(dialog)
    await user.click(within(dialog).getByLabelText('Photo'))
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    expect(await within(dialog).findByText('A service with this code already exists.')).toBeTruthy()
    expect(reqBodies).toHaveLength(0)
  })

  it('says what to do when there are no document types or no categories yet', async () => {
    setup({ types: [], categories: [] })
    renderApp('/services')
    await user.click(await screen.findByRole('button', { name: 'Add service' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a service' })
    expect(await within(dialog).findByText('No document types yet. Add one on the Document types tab.')).toBeTruthy()
    expect(within(dialog).getByText('No categories yet. Add one on the Categories tab first.')).toBeTruthy()
  })
})

describe('Services: recovering from a lost reply', () => {
  it('reuses the service that an earlier try saved, and still posts the ticked documents', async () => {
    const { serviceBodies, reqBodies } = setup({
      postService: (n, list, created) => {
        if (n !== 1) return jsonResponse(409, { detail: 'A service with this code already exists.' })
        // The server saved it, but the answer never arrived.
        list.push(created)
        throw new TypeError('network down')
      },
    })
    renderApp('/services')
    const dialog = await openDialog()
    await fill(dialog)
    await user.click(within(dialog).getByLabelText('Photo'))
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    await within(dialog).findByRole('alert')
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    expect(await screen.findByRole('heading', { name: 'Passport photo' })).toBeTruthy()
    expect(serviceBodies).toHaveLength(2)
    expect(reqBodies).toEqual([{ document_type_id: 12, is_required: true, allow_multiple: false, description: null, sort_order: 20 }])
  })

  it('does not reuse a switched-off service with that name, and says so at the name field', async () => {
    const { reqBodies } = setup({
      postService: (_n, list, created) => {
        list.push({ ...created, is_active: false })
        return jsonResponse(409, { detail: 'A service with this name already exists.' })
      },
    })
    renderApp('/services')
    const dialog = await openDialog()
    await fill(dialog)
    await user.click(within(dialog).getByLabelText('Photo'))
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    expect(await within(dialog).findByText(/exists but is switched off/)).toBeTruthy()
    expect(reqBodies).toHaveLength(0)
  })

  it('counts a document the server already lists as added when Try again meets a 409', async () => {
    let first = true
    const { reqBodies } = setup({
      postRequirement: (b) => {
        if (b.document_type_id !== 12) return undefined
        if (first) {
          first = false
          return jsonResponse(500, { detail: 'Boom' }) // the server saved it, but this answer is an error
        }
        return jsonResponse(409, { detail: 'This service already lists this document type.' })
      },
    })
    renderApp('/services')
    const dialog = await openDialog()
    await fill(dialog)
    await user.click(within(dialog).getByLabelText('Photo'))
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    await within(dialog).findByText(/was saved, but these documents were not added/)
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Passport photo' })).toBeTruthy()
    expect(reqBodies.map((b) => b.document_type_id)).toEqual([12, 12])
  })

  it('cannot save while the document types failed to load', async () => {
    const { serviceBodies } = setup()
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/service-categories': [category],
      'GET /api/v1/services': [service],
      'GET /api/v1/document-types': jsonResponse(500, { detail: 'Could not load.' }),
    })
    renderApp('/services')
    await user.click(await screen.findByRole('button', { name: 'Add service' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a service' })
    await within(dialog).findByText('Could not load.')
    const save = within(dialog).getByRole('button', { name: 'Add service' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(serviceBodies).toHaveLength(0)
  })
})

describe('Service page: edit and activate', () => {
  function detail(extra: Record<string, unknown> = {}) {
    return stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/services': [service],
      'GET /api/v1/service-categories': [category],
      'GET /api/v1/document-types': types,
      'GET /api/v1/services/3': { ...service, description: 'Renew the registration certificate.', requires_vehicle: true },
      'GET /api/v1/services/3/document-requirements': requirements,
      ...extra,
    })
  }
  const patches = (fn: ReturnType<typeof stubFetch>) =>
    fn.mock.calls
      .filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === '/api/v1/services/3' && (i as RequestInit | undefined)?.method === 'PATCH')
      .map(([, i]) => JSON.parse(String((i as RequestInit).body)))

  it('shows the description and the vehicle flag, with documents needed and Add document', async () => {
    detail()
    renderApp('/services/3')
    expect(await screen.findByText('Renew the registration certificate.')).toBeTruthy()
    expect(screen.getByText(/needs a vehicle/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Documents needed' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add document' })).toBeTruthy()
  })

  it('edits the service in the same dialog', async () => {
    const fn = detail({ 'PATCH /api/v1/services/3': jsonResponse(200, { ...service, name: 'RC renewal 2' }) })
    renderApp('/services/3')
    await user.click(await screen.findByRole('button', { name: 'Edit service' }))
    const dialog = await screen.findByRole('dialog', { name: /Edit service/ })
    // Documents are edited on the page, not in the dialog.
    expect(within(dialog).queryByText('Documents needed')).toBeNull()
    await user.clear(within(dialog).getByLabelText('Name'))
    await user.type(within(dialog).getByLabelText('Name'), 'RC renewal 2')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(fn)).toHaveLength(1))
    expect(patches(fn)[0].name).toBe('RC renewal 2')
    expect((await screen.findByRole('status')).textContent).toMatch(/RC renewal 2 was updated/)
  })

  const typeBoxes = (dialog: HTMLElement, name: string | RegExp) => {
    const group = within(dialog).getByRole('group', { name })
    return {
      name: within(group).getByLabelText('Name of the type') as HTMLInputElement,
      note: within(group).getByLabelText('Short note (optional)') as HTMLInputElement,
      each: within(group).getByRole('checkbox', { name: 'Fee is for each person (asks how many people)' }) as HTMLInputElement,
      choices: within(group).getByLabelText('Choices inside it (optional)') as HTMLTextAreaElement,
      group,
    }
  }
  const typeNames = (dialog: HTMLElement) => within(dialog).getAllByLabelText('Name of the type').map((i) => (i as HTMLInputElement).value)

  it('shows the types and edits them, each in its own boxes', async () => {
    const typed = { ...service, types: [{ name: 'Individual', note: 'One person' }, { name: 'Family', note: null }] }
    const fn = detail({ 'GET /api/v1/services/3': typed, 'PATCH /api/v1/services/3': jsonResponse(200, typed) })
    renderApp('/services/3')
    expect((await screen.findByText('Types:')).closest('p')?.textContent).toBe('Types: Individual, Family')
    await user.click(screen.getByRole('button', { name: 'Edit service' }))
    const dialog = await screen.findByRole('dialog', { name: /Edit service/ })
    expect(typeNames(dialog)).toEqual(['Individual', 'Family'])
    expect(typeBoxes(dialog, 'Individual').note.value).toBe('One person')

    await user.click(within(dialog).getByRole('button', { name: 'Add a type' }))
    const added = typeBoxes(dialog, 'Type 3').name
    await waitFor(() => expect(document.activeElement).toBe(added))
    await user.type(added, 'family')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    expect(await within(dialog).findByText('family is there twice.')).toBeTruthy()
    expect(patches(fn)).toHaveLength(0)

    await user.click(within(dialog).getByRole('button', { name: 'Remove Family' }))
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Add a type' }))
    await user.clear(added)
    await user.type(added, 'Company or Business')
    // An empty row is no type.
    await user.click(within(dialog).getByRole('button', { name: 'Add a type' }))
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(fn)).toHaveLength(1))
    expect(patches(fn)[0].types).toEqual([
      { name: 'Individual', note: 'One person', per_person: false, options: [] },
      { name: 'Company or Business', note: null, per_person: false, options: [] },
    ])
  })

  it('sets a fee for each person and the choices inside a type, which stay with it when it is renamed or moved', async () => {
    const typed = {
      ...service,
      types: [
        { name: 'Family', note: null, per_person: true, options: [] },
        { name: 'Company', note: 'Commercial spaces', per_person: false, options: ['Shop'] },
      ],
    }
    const fn = detail({ 'GET /api/v1/services/3': typed, 'PATCH /api/v1/services/3': jsonResponse(200, typed) })
    renderApp('/services/3')
    await user.click(await screen.findByRole('button', { name: 'Edit service' }))
    const dialog = await screen.findByRole('dialog', { name: /Edit service/ })
    expect(typeBoxes(dialog, 'Family').each.checked).toBe(true)
    const company = typeBoxes(dialog, 'Company')
    expect([company.each.checked, company.choices.value]).toEqual([false, 'Shop'])

    await user.click(company.each)
    await user.type(company.choices, '\nshop')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    expect(await within(dialog).findByText('A choice inside Company is there twice.')).toBeTruthy()
    expect(patches(fn)).toHaveLength(0)
    await user.type(company.choices, ' for staff \n\n')
    await user.type(company.name, ' or Business')
    await user.click(within(typeBoxes(dialog, 'Company or Business').group).getByRole('button', { name: 'Move up' }))
    expect(typeNames(dialog)).toEqual(['Company or Business', 'Family'])
    // The first one has nowhere to go.
    expect(within(dialog).getAllByRole('button', { name: 'Move up' })).toHaveLength(1)

    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(fn)).toHaveLength(1))
    expect(patches(fn)[0].types).toEqual([
      { name: 'Company or Business', note: 'Commercial spaces', per_person: true, options: ['Shop', 'shop for staff'] },
      { name: 'Family', note: null, per_person: true, options: [] },
    ])
  })

  it('deactivates after confirmation and activates again without one', async () => {
    const fn = detail({ 'PATCH /api/v1/services/3': jsonResponse(200, { ...service, is_active: false }) })
    renderApp('/services/3')
    await user.click(await screen.findByRole('button', { name: 'Deactivate service' }))
    const confirm = screen.getByRole('alertdialog')
    expect(patches(fn)).toHaveLength(0)
    await user.click(within(confirm).getByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(patches(fn)).toEqual([{ is_active: false }]))
  })

  it('shows Activate for an inactive service', async () => {
    const fn = detail({
      'GET /api/v1/services/3': { ...service, is_active: false },
      'PATCH /api/v1/services/3': jsonResponse(200, { ...service, is_active: true }),
    })
    renderApp('/services/3')
    await user.click(await screen.findByRole('button', { name: 'Activate service' }))
    await waitFor(() => expect(patches(fn)).toEqual([{ is_active: true }]))
  })
})
