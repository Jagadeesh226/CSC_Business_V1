import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { category, service } from '../test/fixtures'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const withLogo = { ...category, logo_version: 3 }
const png = (name = 'logo.png', type = 'image/png', size = 100) => {
  const f = new File(['x'], name, { type })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

function setup(extra: Record<string, unknown> = {}, cat: object = withLogo) {
  return stubFetch({
    'GET /api/v1/auth/me': adminUser,
    'GET /api/v1/service-categories': [cat],
    'GET /api/v1/services': [service],
    'GET /api/v1/document-types': [],
    ...extra,
  })
}

async function openCategoryDialog() {
  await user.click(await screen.findByRole('tab', { name: 'Categories' }))
  await user.click(await screen.findByRole('button', { name: /Edit.*Transport/ }))
  return screen.findByRole('dialog', { name: 'Edit category Transport' })
}

describe('Category form: shown under', () => {
  it('sends the chosen tab when adding a category', async () => {
    const bodies: Record<string, unknown>[] = []
    setup({
      'POST /api/v1/service-categories': (_u: URL, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)))
        return jsonResponse(201, { ...category, id: 5, name: 'Driving' })
      },
    })
    renderApp('/services?tab=categories')
    await user.click(await screen.findByRole('button', { name: 'Add category' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a category' })
    const select = within(dialog).getByLabelText('Shown under') as HTMLSelectElement
    expect(select.value).toBe('departments')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Departments', 'RTO Vahan', 'RTO Sarthi', 'Vehicles tab: Vehicle Insurance'])
    await user.type(within(dialog).getByLabelText('Name'), 'Driving')
    await user.type(within(dialog).getByLabelText('Code'), 'DRIVING')
    await user.selectOptions(select, 'rto_sarthi')
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0].tab).toBe('rto_sarthi')
  })

  it('adds a Vehicle Insurance category and lists it under that tab', async () => {
    const bodies: Record<string, unknown>[] = []
    const insurance = { ...category, id: 7, name: 'Motor insurance', code: 'MOTOR', tab: 'vehicle_insurance' }
    setup(
      {
        'POST /api/v1/service-categories': (_u: URL, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return jsonResponse(201, insurance)
        },
      },
      insurance,
    )
    renderApp('/services?tab=categories')
    const row = (await screen.findByText('Motor insurance')).closest('tr') as HTMLElement
    expect(within(row).getByText('Vehicle Insurance')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Add category' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a category' })
    await user.type(within(dialog).getByLabelText('Name'), 'Two-wheeler cover')
    await user.type(within(dialog).getByLabelText('Code'), 'TWO_WHEELER')
    await user.selectOptions(within(dialog).getByLabelText('Shown under'), 'vehicle_insurance')
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0].tab).toBe('vehicle_insurance')
  })

  it('shows the current tab when editing and saves a change', async () => {
    const bodies: Record<string, unknown>[] = []
    setup({
      'PATCH /api/v1/service-categories/1': (_u: URL, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)))
        return jsonResponse(200, withLogo)
      },
    })
    renderApp('/services?tab=categories')
    const dialog = await openCategoryDialog()
    const select = within(dialog).getByLabelText('Shown under') as HTMLSelectElement
    expect(select.value).toBe('departments')
    await user.selectOptions(select, 'rto_vahan')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0].tab).toBe('rto_vahan')
  })
})

describe('Category logo picker', () => {
  it('uploads a picture as multipart and shows the new one', async () => {
    let sent: FormData | undefined
    setup({
      'PUT /api/v1/service-categories/1/logo': (_u: URL, init: RequestInit) => {
        sent = init.body as FormData
        return jsonResponse(200, { ...withLogo, logo_version: 9 })
      },
    })
    renderApp('/services?tab=categories')
    const dialog = await openCategoryDialog()
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('/api/v1/service-categories/1/logo?v=3')
    expect(within(dialog).getByText('Picture set')).toBeTruthy()
    expect(dialog.textContent).toContain('Pictures are saved straight away')
    await user.upload(within(dialog).getByLabelText('Picture (optional)'), png())
    expect(await within(dialog).findByText('Picture saved.')).toBeTruthy()
    expect((sent?.get('file') as File).name).toBe('logo.png')
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('/api/v1/service-categories/1/logo?v=9')
  })

  it('removes the picture and falls back to initials', async () => {
    const fn = setup({ 'DELETE /api/v1/service-categories/1/logo': new Response(null, { status: 204 }) })
    renderApp('/services?tab=categories')
    const dialog = await openCategoryDialog()
    await user.click(within(dialog).getByRole('button', { name: 'Remove picture' }))
    expect(await within(dialog).findByText('Picture removed.')).toBeTruthy()
    expect(dialog.querySelector('img')).toBeNull()
    expect(within(dialog).getByText('No picture')).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'Remove picture' })).toBeNull()
    expect(fn.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'DELETE')).toBe(true)
  })

  it('explains a 413 and a 422 in plain words', async () => {
    let status = 413
    setup({ 'PUT /api/v1/service-categories/1/logo': () => jsonResponse(status, { detail: 'raw server text' }) })
    renderApp('/services?tab=categories')
    const dialog = await openCategoryDialog()
    await user.upload(within(dialog).getByLabelText('Picture (optional)'), png())
    expect((await within(dialog).findByRole('alert')).textContent).toContain('too big')
    status = 422
    await user.upload(within(dialog).getByLabelText('Picture (optional)'), png())
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain("can't be used as a picture"))
  })

  it('refuses a wrong type or a file over 2 MB without sending anything', async () => {
    const fn = setup()
    renderApp('/services?tab=categories')
    const dialog = await openCategoryDialog()
    await user.upload(within(dialog).getByLabelText('Picture (optional)'), png('a.gif', 'image/gif'))
    expect((await within(dialog).findByRole('alert')).textContent).toContain('PNG, JPEG or WebP')
    await user.upload(within(dialog).getByLabelText('Picture (optional)'), png('big.png', 'image/png', 3 * 1024 * 1024))
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('too big'))
    expect(fn.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')).toBe(false)
  })

  it('offers no picture upload while adding, only after the category exists', async () => {
    setup()
    renderApp('/services?tab=categories')
    await user.click(await screen.findByRole('button', { name: 'Add category' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a category' })
    expect(within(dialog).queryByLabelText('Picture (optional)')).toBeNull()
  })
})

describe('Service logo picker', () => {
  it('uploads from the service edit dialog', async () => {
    setup({ 'PUT /api/v1/services/3/logo': jsonResponse(200, { ...service, logo_version: 2 }), 'GET /api/v1/services/3': service, 'GET /api/v1/services/3/document-requirements': [] })
    renderApp('/services')
    await user.click(await screen.findByRole('button', { name: /Edit.*RC renewal/ }))
    const dialog = await screen.findByRole('dialog', { name: /Edit service/ })
    await user.upload(within(dialog).getByLabelText('Picture (optional)'), png())
    expect(await within(dialog).findByText('Picture saved.')).toBeTruthy()
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('/api/v1/services/3/logo?v=2')
  })
})

describe('Admin only', () => {
  it('keeps the catalogue (and its picture controls) away from employees', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/dashboard': { }, 'GET /api/v1/work-queue': { } })
    renderApp('/services')
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Service catalogue' })).toBeNull())
    expect(screen.queryByLabelText('Picture (optional)')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add category' })).toBeNull()
  })
})
