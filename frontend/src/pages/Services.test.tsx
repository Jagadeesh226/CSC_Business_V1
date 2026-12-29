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

type Fetch = ReturnType<typeof stubFetch>
const calls = (fn: Fetch, method: string, path: string) =>
  fn.mock.calls
    .filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === path && ((i as RequestInit | undefined)?.method ?? 'GET') === method)
    .map(([u, i]) => ({ url: new URL(String(u), 'http://localhost'), init: (i ?? {}) as RequestInit }))
const body = (c: { init: RequestInit }) => JSON.parse(String(c.init.body))

const inactiveCategory = { ...category, id: 2, name: 'Old things', code: 'OLD', is_active: false }
const variableService = { ...service, id: 4, name: 'Typing', code: 'TYPING', fee_type: 'variable' as const, default_service_fee: null }
const docTypes = [
  { id: 11, code: 'AADHAAR', name: 'Aadhaar card', description: null, sensitivity: 'sensitive', needs_verification: true, ocr_fields: [{ key: 'name', label: 'Name', sensitive: false }], vehicle_role: null, is_active: true, sort_order: 1 },
  { id: 12, code: 'PAN', name: 'PAN card', description: null, sensitivity: 'sensitive', needs_verification: true, ocr_fields: [], vehicle_role: null, is_active: true, sort_order: 2 },
  { id: 13, code: 'RC', name: 'Registration certificate', description: null, sensitivity: 'normal', needs_verification: true, ocr_fields: [{ key: 'registration_number', label: 'Registration number', sensitive: false }], vehicle_role: 'registration_certificate', is_active: false, sort_order: 3 },
]

function setup(extra: Record<string, unknown> = {}) {
  return stubFetch({
    'GET /api/v1/auth/me': adminUser,
    'GET /api/v1/service-categories': [category, inactiveCategory],
    'GET /api/v1/services': [service, variableService],
    'GET /api/v1/document-types': docTypes,
    'GET /api/v1/services/3': service,
    'GET /api/v1/services/3/document-requirements': requirements,
    ...extra,
  })
}

describe('services and categories', () => {
  it('lists services and filters by category and status from the URL', async () => {
    setup({
      'GET /api/v1/services': [
        service,
        variableService,
        { ...service, id: 5, name: 'Elsewhere', category: { id: 2, name: 'Old things', code: 'OLD' } },
        { ...service, id: 6, name: 'Retired', is_active: false },
      ],
    })
    renderApp('/services?category=1&active=true')
    const table = await screen.findByRole('table', { name: 'Services' })
    expect(within(table).getByRole('link', { name: 'RC renewal' }).getAttribute('href')).toBe('/services/3')
    expect(within(table).getByText('Fixed ₹250.00')).toBeTruthy()
    expect(within(table).getByText('Varies per job')).toBeTruthy()
    expect(within(table).queryByText('Elsewhere')).toBeNull() // other category
    expect(within(table).queryByText('Retired')).toBeNull() // inactive
  })

  it('ignores a bad tab in the URL', async () => {
    setup()
    renderApp('/services?tab=hacked&active=zzz')
    expect(await screen.findByRole('table', { name: 'Services' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Services', selected: true })).toBeTruthy()
  })

  it('requires a default fee for a fixed-fee service and sends the right body', async () => {
    const fn = setup({
      'POST /api/v1/services': jsonResponse(201, { ...service, id: 9, name: 'New one', code: 'NEW-ONE' }),
      'GET /api/v1/services/9': { ...service, id: 9, name: 'New one', code: 'NEW-ONE' },
      'GET /api/v1/services/9/document-requirements': [],
    })
    renderApp('/services')
    await user.click(await screen.findByRole('button', { name: 'Add service' }))
    const dialog = screen.getByRole('dialog', { name: 'Add a service' })
    await user.type(within(dialog).getByLabelText('Name'), 'New one')
    await user.clear(within(dialog).getByLabelText(CODE))
    await user.type(within(dialog).getByLabelText(CODE), 'new-one')
    await user.selectOptions(within(dialog).getByLabelText('Category'), '1')
    // Fixed is the default: no fee, nothing sent.
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    expect(await within(dialog).findByText(/A fixed service fee needs an amount/)).toBeTruthy()
    expect(calls(fn, 'POST', '/api/v1/services')).toHaveLength(0)
    await user.type(within(dialog).getByLabelText('Amount (₹)'), '12.345')
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    expect(await within(dialog).findByText(/A fixed service fee needs an amount/)).toBeTruthy()
    await user.clear(within(dialog).getByLabelText('Amount (₹)'))
    await user.type(within(dialog).getByLabelText('Amount (₹)'), '300.50')
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/services')).toHaveLength(1))
    expect(body(calls(fn, 'POST', '/api/v1/services')[0])).toEqual({
      category_id: 1,
      name: 'New one',
      code: 'new-one',
      description: null,
      fee_type: 'fixed',
      default_service_fee: '300.50',
      requires_vehicle: false,
      sort_order: 0,
      types: [],
    })
    // The new service opens on its own page, so the admin sees its documents.
    expect(await screen.findByRole('heading', { name: 'New one' })).toBeTruthy()
  })

  it('does not ask for a fee on a variable service and sends none', async () => {
    const fn = setup({ 'POST /api/v1/services': jsonResponse(201, variableService) })
    renderApp('/services')
    await user.click(await screen.findByRole('button', { name: 'Add service' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Typing')
    await user.selectOptions(within(dialog).getByLabelText('Category'), '1')
    await user.click(within(dialog).getByLabelText('Varies per job'))
    expect(within(dialog).queryByLabelText('Amount (₹)')).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/services')).toHaveLength(1))
    const sent = body(calls(fn, 'POST', '/api/v1/services')[0])
    expect(sent.fee_type).toBe('variable')
    expect(sent.default_service_fee).toBeNull()
  })

  it('offers only active categories for a new service, and shows a taken code at the code field', async () => {
    setup({ 'POST /api/v1/services': jsonResponse(409, { detail: 'A service with this code already exists.' }) })
    renderApp('/services')
    await user.click(await screen.findByRole('button', { name: 'Add service' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByRole('option', { name: /Old things/ })).toBeNull()
    await user.type(within(dialog).getByLabelText('Name'), 'X')
    await user.clear(within(dialog).getByLabelText(CODE))
    await user.type(within(dialog).getByLabelText(CODE), 'RC')
    await user.selectOptions(within(dialog).getByLabelText('Category'), '1')
    await user.type(within(dialog).getByLabelText('Amount (₹)'), '10')
    await user.click(within(dialog).getByRole('button', { name: 'Add service' }))
    expect(await within(dialog).findByText('A service with this code already exists.')).toBeTruthy()
    expect(within(dialog).getByLabelText(CODE).getAttribute('aria-invalid')).toBe('true')
  })

  it('edits a service and activates an inactive one', async () => {
    const fn = setup({
      'PATCH /api/v1/services/3': jsonResponse(200, { ...service, default_service_fee: '275.00' }),
      'PATCH /api/v1/services/4': jsonResponse(200, { ...variableService, is_active: true }),
      'GET /api/v1/services': [service, { ...variableService, is_active: false }],
    })
    renderApp('/services')
    await user.click(await screen.findByRole('button', { name: /Edit: RC renewal/ }))
    const dialog = screen.getByRole('dialog')
    const fee = within(dialog).getByLabelText('Amount (₹)') as HTMLInputElement
    expect(fee.value).toBe('250.00')
    await user.clear(fee)
    await user.type(fee, '275')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls(fn, 'PATCH', '/api/v1/services/3')).toHaveLength(1))
    expect(body(calls(fn, 'PATCH', '/api/v1/services/3')[0]).default_service_fee).toBe('275')
    await user.click(await screen.findByRole('button', { name: /Activate: Typing/ }))
    await waitFor(() => expect(calls(fn, 'PATCH', '/api/v1/services/4')).toHaveLength(1))
    expect(body(calls(fn, 'PATCH', '/api/v1/services/4')[0])).toEqual({ is_active: true })
  })

  it('deactivates a category after confirmation instead of deleting it', async () => {
    const fn = setup({ 'PATCH /api/v1/service-categories/1': jsonResponse(200, { ...category, is_active: false }) })
    renderApp('/services?tab=categories')
    await user.click(await screen.findByRole('button', { name: /Deactivate: Transport/ }))
    const dialog = screen.getByRole('alertdialog', { name: 'Deactivate Transport?' })
    expect(calls(fn, 'PATCH', '/api/v1/service-categories/1')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(calls(fn, 'PATCH', '/api/v1/service-categories/1')).toHaveLength(1))
    expect(body(calls(fn, 'PATCH', '/api/v1/service-categories/1')[0])).toEqual({ is_active: false })
    expect(calls(fn, 'POST', '/api/v1/service-categories')).toHaveLength(0)
    expect((await screen.findByRole('status')).textContent).toMatch(/Transport is deactivated/)
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull()
  })

  it('warns that active services stay active when their category is deactivated', async () => {
    setup({ 'GET /api/v1/services': [service, variableService, { ...service, id: 8, name: 'Retired', is_active: false }, { ...service, id: 9, name: 'Elsewhere', category: { id: 2, name: 'Old things', code: 'OLD' } }] })
    renderApp('/services?tab=categories')
    await user.click(await screen.findByRole('button', { name: /Deactivate: Transport/ }))
    expect(screen.getByRole('alertdialog').textContent).toContain("its 2 active services stay active but can't be edited until the category is active again, or deactivate them first.")
  })

  it('uses the singular when only one service stays active', async () => {
    setup({ 'GET /api/v1/services': [service] })
    renderApp('/services?tab=categories')
    await user.click(await screen.findByRole('button', { name: /Deactivate: Transport/ }))
    expect(screen.getByRole('alertdialog').textContent).toContain("its 1 active service stays active but can't be edited until the category is active again, or deactivate it first.")
  })

  it('says "its services" when the services could not be counted', async () => {
    setup({ 'GET /api/v1/services': jsonResponse(500, { detail: 'down' }) })
    renderApp('/services?tab=categories')
    await user.click(await screen.findByRole('button', { name: /Deactivate: Transport/ }))
    expect(screen.getByRole('alertdialog').textContent).toContain("its services stay active but can't be edited")
  })

  it('shows a taken category code at the Code field', async () => {
    setup({ 'POST /api/v1/service-categories': jsonResponse(409, { detail: 'A category with this code already exists.' }) })
    renderApp('/services?tab=categories')
    await user.click(await screen.findByRole('button', { name: 'Add category' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Fresh')
    await user.type(within(dialog).getByLabelText('Code'), 'TRN')
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }))
    await within(dialog).findByText('A category with this code already exists.')
    expect(within(dialog).getByLabelText('Code').getAttribute('aria-invalid')).toBe('true')
    expect(within(dialog).getByLabelText('Name').getAttribute('aria-invalid')).toBeNull()
  })

  it('shows the server reason when a category cannot be reactivated', async () => {
    setup({ 'PATCH /api/v1/service-categories/2': jsonResponse(422, { detail: 'Not allowed right now.' }) })
    renderApp('/services?tab=categories')
    await user.click(await screen.findByRole('button', { name: /Activate: Old things/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Not allowed right now\./)
  })

  it('adds a category with an upper-case code rule and a duplicate name message', async () => {
    const fn = setup({ 'POST /api/v1/service-categories': jsonResponse(409, { detail: 'A category with this name already exists.' }) })
    renderApp('/services?tab=categories')
    await user.click(await screen.findByRole('button', { name: 'Add category' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Transport')
    await user.type(within(dialog).getByLabelText('Code'), 'x')
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }))
    expect(await within(dialog).findByText(/Use 2 to 50 letters/)).toBeTruthy()
    expect(calls(fn, 'POST', '/api/v1/service-categories')).toHaveLength(0)
    await user.clear(within(dialog).getByLabelText('Code'))
    await user.type(within(dialog).getByLabelText('Code'), 'TRN2')
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }))
    expect(await within(dialog).findByText('A category with this name already exists.')).toBeTruthy()
  })
})

describe('document types', () => {
  it('offers every vehicle role with its label', async () => {
    setup({})
    renderApp('/services?tab=document-types')
    await user.click(await screen.findByRole('button', { name: 'Add document type' }))
    const select = within(screen.getByRole('dialog')).getByLabelText('Vehicle role') as HTMLSelectElement
    expect(within(select).getAllByRole('option').map((o) => [o.getAttribute('value'), o.textContent])).toEqual([
      ['', 'None'],
      ['registration_certificate', 'Registration certificate'],
      ['vehicle_status_screenshot', 'Vehicle status screenshot'],
      ['insurance', 'Insurance policy'],
      ['puc', 'PUC certificate'],
      ['permit', 'Permit'],
      ['fitness', 'Fitness certificate'],
      ['tax_receipt', 'Tax receipt'],
    ])
  })

  it.each([
    ['insurance', ['registration_number', 'insurance_valid_until']],
    ['puc', ['registration_number', 'pucc_valid_until']],
    ['permit', ['registration_number', 'permit_valid_until', 'national_permit_valid_until']],
    ['fitness', ['registration_number', 'fitness_valid_until']],
    ['tax_receipt', ['registration_number', 'tax_valid_until']],
    ['vehicle_status_screenshot', ['registration_number']],
  ])('choosing the %s role adds the fields it needs, and needs the number for every role', async (role, keys) => {
    const fn = setup({ 'POST /api/v1/document-types': jsonResponse(201, docTypes[0]) })
    renderApp('/services?tab=document-types')
    await user.click(await screen.findByRole('button', { name: 'Add document type' }))
    const dialog = screen.getByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Vehicle role'), role)
    keys.forEach((k, i) => expect((within(dialog).getByLabelText(`Field ${i + 1} key`) as HTMLInputElement).value).toBe(k))
    expect(within(dialog).queryByLabelText(`Field ${keys.length + 1} key`)).toBeNull()
    // Changing the role does not add a field twice, and an admin can still take the number away: then the rule is checked.
    await user.selectOptions(within(dialog).getByLabelText('Vehicle role'), role)
    expect(within(dialog).queryByLabelText(`Field ${keys.length + 1} key`)).toBeNull()
    await user.type(within(dialog).getByLabelText('Name'), 'Doc')
    await user.type(within(dialog).getByLabelText('Code'), 'DOC')
    await user.click(within(dialog).getByRole('button', { name: 'Remove field 1' }))
    await user.click(within(dialog).getByRole('button', { name: 'Add document type' }))
    expect(await within(dialog).findByText(/needs a field with the key registration_number/)).toBeTruthy()
    expect(calls(fn, 'POST', '/api/v1/document-types')).toHaveLength(0)
  })

  it('adds no second box for a date the type already asks for', async () => {
    setup({ 'POST /api/v1/document-types': jsonResponse(201, docTypes[0]) })
    renderApp('/services?tab=document-types')
    await user.click(await screen.findByRole('button', { name: 'Add document type' }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Add field' }))
    await user.type(within(dialog).getByLabelText('Field 1 key'), 'valid_until')
    await user.selectOptions(within(dialog).getByLabelText('Vehicle role'), 'insurance')
    expect((within(dialog).getByLabelText('Field 2 key') as HTMLInputElement).value).toBe('registration_number')
    expect(within(dialog).queryByLabelText('Field 3 key')).toBeNull()
  })

  it('checks OCR fields and the registration certificate rule before sending', async () => {
    const fn = setup({ 'POST /api/v1/document-types': jsonResponse(201, docTypes[0]) })
    renderApp('/services?tab=document-types')
    await user.click(await screen.findByRole('button', { name: 'Add document type' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Licence')
    await user.type(within(dialog).getByLabelText('Code'), 'DL')
    await user.selectOptions(within(dialog).getByLabelText('Vehicle role'), 'registration_certificate')
    // Choosing the role adds the registration_number field by itself.
    expect((within(dialog).getByLabelText('Field 1 key') as HTMLInputElement).value).toBe('registration_number')
    // Take it away again: the rule is still checked.
    await user.click(within(dialog).getByRole('button', { name: 'Remove field 1' }))
    await user.click(within(dialog).getByRole('button', { name: 'Add field' }))
    await user.type(within(dialog).getByLabelText('Field 1 key'), 'Bad Key')
    await user.type(within(dialog).getByLabelText('Field 1 label'), 'Number')
    await user.click(within(dialog).getByRole('button', { name: 'Add document type' }))
    expect(await within(dialog).findByText(/Use lower-case letters, digits and underscores/)).toBeTruthy()
    expect(within(dialog).getByText(/needs a field with the key registration_number/)).toBeTruthy()
    expect(calls(fn, 'POST', '/api/v1/document-types')).toHaveLength(0)
    await user.clear(within(dialog).getByLabelText('Field 1 key'))
    await user.type(within(dialog).getByLabelText('Field 1 key'), 'registration_number')
    await user.click(within(dialog).getByRole('checkbox', { name: /Hide the value/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Add document type' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/document-types')).toHaveLength(1))
    expect(body(calls(fn, 'POST', '/api/v1/document-types')[0])).toEqual({
      name: 'Licence',
      code: 'DL',
      description: null,
      sensitivity: 'normal',
      needs_verification: true,
      vehicle_role: 'registration_certificate',
      sort_order: 0,
      ocr_fields: [{ key: 'registration_number', label: 'Number', sensitive: true }],
    })
  })
})

describe('document types: needs checking', () => {
  const hint = 'Untick for photos or signatures: they count as done once uploaded.'
  const editHint = `${hint} Changes apply to new jobs only.`

  it('is ticked by default on create and sends needs_verification false once unticked', async () => {
    const fn = setup({ 'POST /api/v1/document-types': jsonResponse(201, docTypes[0]) })
    renderApp('/services?tab=document-types')
    await user.click(await screen.findByRole('button', { name: 'Add document type' }))
    const dialog = screen.getByRole('dialog')
    const box = within(dialog).getByRole('checkbox', { name: 'Needs checking' }) as HTMLInputElement
    expect(box.checked).toBe(true)
    expect(within(dialog).getByText(hint)).toBeTruthy()
    await user.type(within(dialog).getByLabelText('Name'), 'Passport-size photo')
    await user.type(within(dialog).getByLabelText('Code'), 'PHOTO')
    await user.click(box)
    await user.click(within(dialog).getByRole('button', { name: 'Add document type' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/document-types')).toHaveLength(1))
    expect(body(calls(fn, 'POST', '/api/v1/document-types')[0]).needs_verification).toBe(false)
  })

  it('shows the saved value on edit and sends the changed value', async () => {
    const photo = { ...docTypes[1], id: 14, code: 'PHOTO', name: 'Passport-size photo', needs_verification: false }
    const fn = setup({
      'GET /api/v1/document-types': [docTypes[0], photo],
      'PATCH /api/v1/document-types/14': jsonResponse(200, { ...photo, needs_verification: true }),
    })
    renderApp('/services?tab=document-types')
    const row = await screen.findByRole('row', { name: /Passport-size photo/ })
    expect(within(row).getByText('No')).toBeTruthy()
    await user.click(within(row).getByRole('button', { name: /Edit/ }))
    const dialog = await screen.findByRole('dialog')
    const box = within(dialog).getByRole('checkbox', { name: 'Needs checking' }) as HTMLInputElement
    expect(box.checked).toBe(false)
    expect(within(dialog).getByText(editHint)).toBeTruthy()
    await user.click(box)
    await user.click(within(dialog).getByRole('button', { name: /^Save/ }))
    await waitFor(() => expect(calls(fn, 'PATCH', '/api/v1/document-types/14')).toHaveLength(1))
    expect(body(calls(fn, 'PATCH', '/api/v1/document-types/14')[0]).needs_verification).toBe(true)
  })
})

describe('document types: types that OCR reads', () => {
  const locked = 'Types that OCR reads always need checking.'

  it('keeps the checkbox ticked and disabled once the type has OCR fields or a vehicle role, and sends true', async () => {
    const fn = setup({ 'POST /api/v1/document-types': jsonResponse(201, docTypes[0]) })
    renderApp('/services?tab=document-types')
    await user.click(await screen.findByRole('button', { name: 'Add document type' }))
    const dialog = screen.getByRole('dialog')
    const box = within(dialog).getByRole('checkbox', { name: 'Needs checking' }) as HTMLInputElement
    expect(box.disabled).toBe(false)
    await user.type(within(dialog).getByLabelText('Name'), 'Licence')
    await user.type(within(dialog).getByLabelText('Code'), 'DL')
    await user.click(box) // unticked
    expect(box.checked).toBe(false)
    await user.click(within(dialog).getByRole('button', { name: 'Add field' }))
    expect(box.disabled).toBe(true)
    expect(box.checked).toBe(true)
    expect(within(dialog).getByText(locked)).toBeTruthy()
    await user.type(within(dialog).getByLabelText('Field 1 key'), 'number')
    await user.type(within(dialog).getByLabelText('Field 1 label'), 'Number')
    await user.click(within(dialog).getByRole('button', { name: 'Add document type' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/document-types')).toHaveLength(1))
    expect(body(calls(fn, 'POST', '/api/v1/document-types')[0]).needs_verification).toBe(true)
  })

  it('is disabled for a type with a vehicle role', async () => {
    setup()
    renderApp('/services?tab=document-types')
    await user.click(await screen.findByRole('button', { name: 'Add document type' }))
    const dialog = screen.getByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Vehicle role'), 'registration_certificate')
    expect((within(dialog).getByRole('checkbox', { name: 'Needs checking' }) as HTMLInputElement).disabled).toBe(true)
  })

  it('shows the server refusal', async () => {
    setup({ 'POST /api/v1/document-types': jsonResponse(422, { detail: 'Only document types that OCR does not read can skip checking.' }) })
    renderApp('/services?tab=document-types')
    await user.click(await screen.findByRole('button', { name: 'Add document type' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Photo')
    await user.type(within(dialog).getByLabelText('Code'), 'PHOTO')
    await user.click(within(dialog).getByRole('checkbox', { name: 'Needs checking' }))
    await user.click(within(dialog).getByRole('button', { name: 'Add document type' }))
    expect(await within(dialog).findByText(/Only document types that OCR does not read can skip checking/)).toBeTruthy()
  })
})

describe('service documents', () => {
  it('lists the requirements with required or optional and the status', async () => {
    setup({
      'GET /api/v1/services/3/document-requirements': [
        ...requirements,
        { ...requirements[0], id: 2, document_type: { id: 12, code: 'PAN', name: 'PAN card', sensitivity: 'sensitive' }, is_required: false, is_active: false, sort_order: 2 },
      ],
    })
    renderApp('/services/3')
    const table = await screen.findByRole('table', { name: /Documents needed for RC renewal/ })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(within(rows[0]).getByText('Required')).toBeTruthy()
    expect(within(rows[1]).getByText('Optional')).toBeTruthy()
    expect(within(rows[1]).getByText('Inactive')).toBeTruthy()
  })

  it('adds a requirement, offering only active types that are not listed yet', async () => {
    const fn = setup({
      'POST /api/v1/services/3/document-requirements': jsonResponse(201, { ...requirements[0], id: 5, document_type: { id: 12, code: 'PAN', name: 'PAN card', sensitivity: 'sensitive' }, is_required: false, sort_order: 4 }),
    })
    renderApp('/services/3')
    await user.click(await screen.findByRole('button', { name: 'Add document' }))
    const dialog = screen.getByRole('dialog')
    const options = within(dialog).getAllByRole('option').map((o) => o.textContent)
    expect(options).toEqual(['Choose a document type', 'PAN card']) // Aadhaar is listed, the RC type is inactive
    await user.click(within(dialog).getByRole('button', { name: 'Add document' }))
    expect(await within(dialog).findByText('Choose a document type.')).toBeTruthy()
    await user.selectOptions(within(dialog).getByLabelText('Document type'), '12')
    await user.click(within(dialog).getByRole('checkbox', { name: /Required/ }))
    await user.clear(within(dialog).getByLabelText('Sort order'))
    await user.type(within(dialog).getByLabelText('Sort order'), '4')
    await user.click(within(dialog).getByRole('button', { name: 'Add document' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/services/3/document-requirements')).toHaveLength(1))
    expect(body(calls(fn, 'POST', '/api/v1/services/3/document-requirements')[0])).toEqual({
      document_type_id: 12,
      is_required: false,
      allow_multiple: false,
      description: null,
      sort_order: 4,
    })
    const notice = await screen.findByRole('status')
    expect(notice.textContent).toMatch(/PAN card was added to RC renewal/)
    expect(document.activeElement).toBe(notice)
  })

  it('edits a requirement and deactivates it after confirmation', async () => {
    const fn = setup({
      'PATCH /api/v1/services/3/document-requirements/1': jsonResponse(200, { ...requirements[0], is_required: false }),
    })
    renderApp('/services/3')
    await user.click(await screen.findByRole('button', { name: /Edit: Aadhaar card/ }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByLabelText('Document type')).toBeNull()
    await user.click(within(dialog).getByRole('checkbox', { name: /Required/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls(fn, 'PATCH', '/api/v1/services/3/document-requirements/1')).toHaveLength(1))
    expect(body(calls(fn, 'PATCH', '/api/v1/services/3/document-requirements/1')[0])).toEqual({ is_required: false, allow_multiple: false, description: null, sort_order: 1 })

    await user.click(await screen.findByRole('button', { name: /Deactivate: Aadhaar card/ }))
    const confirm = screen.getByRole('alertdialog')
    expect(confirm.textContent).toMatch(/Existing jobs keep their checklist/)
    await user.click(within(confirm).getByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(calls(fn, 'PATCH', '/api/v1/services/3/document-requirements/1')).toHaveLength(2))
    expect(body(calls(fn, 'PATCH', '/api/v1/services/3/document-requirements/1')[1])).toEqual({ is_active: false })
  })

  it('shows the not-found page when the service does not exist', async () => {
    setup({ 'GET /api/v1/services/77': jsonResponse(404, { detail: 'Service not found.' }), 'GET /api/v1/services/77/document-requirements': jsonResponse(404, { detail: 'Service not found.' }) })
    renderApp('/services/77')
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('shows a refused activation as an alert on the page', async () => {
    setup({
      'GET /api/v1/services/3/document-requirements': [{ ...requirements[0], is_active: false }],
      'PATCH /api/v1/services/3/document-requirements/1': jsonResponse(422, { detail: 'The document type is inactive.' }),
    })
    renderApp('/services/3')
    await user.click(await screen.findByRole('button', { name: /Activate: Aadhaar card/ }))
    expect((await screen.findByRole('alert')).textContent).toBe('The document type is inactive.')
  })

  it('shows not found for a bad service id without asking the server', async () => {
    const fn = setup()
    renderApp('/services/abc')
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy()
    expect(calls(fn, 'GET', '/api/v1/services/abc')).toHaveLength(0)
  })
})
