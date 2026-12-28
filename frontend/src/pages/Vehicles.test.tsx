import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { customer, makeVehicle, page } from '../test/fixtures'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

/** Request URLs for one method and path. */
function urls(fn: ReturnType<typeof stubFetch>, method: string, path: string): URL[] {
  return fn.mock.calls
    .filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === path && ((i as RequestInit | undefined)?.method ?? 'GET') === method)
    .map(([u]) => new URL(String(u), 'http://localhost'))
}

describe('vehicle list', () => {
  const list = (items = [makeVehicle()], extra: Record<string, unknown> = {}) => page(items, { page_size: 20, ...extra })

  it('lists vehicles with the full chassis and engine numbers, links to the vehicle and the customer', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/vehicles': list() })
    renderApp('/vehicles')
    const row = (await screen.findByRole('link', { name: 'KA01AB1234' })).closest('tr') as HTMLElement
    expect(screen.getByRole('link', { name: 'KA01AB1234' }).getAttribute('href')).toBe('/vehicles/5')
    expect(within(row).getByRole('link', { name: 'Ravi Kumar' }).getAttribute('href')).toBe('/customers/7')
    expect(within(row).getByText('MA3EXAMPLE654321')).toBeTruthy()
    expect(within(row).getByText('ENG998877')).toBeTruthy()
    expect(within(row).getByText(/Insurance: 20-12-2026/)).toBeTruthy()
    // nothing to reveal and nothing described as masked
    expect(screen.queryByRole('button', { name: /Reveal/ })).toBeNull()
    expect(document.body.textContent).not.toMatch(/masked/i)
  })

  it('sends filters and paging, keeps them in the URL, and keeps the typed search out of it', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicles': () => jsonResponse(200, list([makeVehicle()], { total: 45, total_pages: 3 })),
    })
    const { router } = renderApp('/vehicles')
    await screen.findByRole('link', { name: 'KA01AB1234' })

    await user.selectOptions(screen.getByLabelText('Category'), 'commercial')
    await waitFor(() => expect(urls(fn, 'GET', '/api/v1/vehicles').some((u) => u.searchParams.get('category') === 'commercial')).toBe(true))
    expect(router.state.location.search).toContain('category=commercial')

    await user.click(screen.getByRole('checkbox', { name: /inactive/i }))
    await waitFor(() => expect(urls(fn, 'GET', '/api/v1/vehicles').some((u) => u.searchParams.get('is_active') === 'false')).toBe(true))
    expect(router.state.location.search).toContain('inactive=1')

    await user.type(screen.getByLabelText('Search vehicles'), 'KA01')
    await waitFor(() => expect(urls(fn, 'GET', '/api/v1/vehicles').some((u) => u.searchParams.get('search') === 'KA01')).toBe(true))
    expect(router.state.location.search).not.toContain('KA01')
    expect(router.state.location.search).not.toContain('search')

    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(urls(fn, 'GET', '/api/v1/vehicles').some((u) => u.searchParams.get('page') === '2')).toBe(true))
    expect(router.state.location.search).toContain('page=2')
    const last = urls(fn, 'GET', '/api/v1/vehicles').at(-1)!
    expect(last.searchParams.get('category')).toBe('commercial')
    expect(last.searchParams.get('search')).toBe('KA01')
    expect(last.searchParams.get('page_size')).toBe('20')
  })

  it('restores filters from the URL', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/vehicles': list() })
    renderApp('/vehicles?category=two_wheeler&page=2&assigned_to=2')
    await screen.findByRole('link', { name: 'KA01AB1234' })
    const first = urls(fn, 'GET', '/api/v1/vehicles')[0]
    expect(first.searchParams.get('category')).toBe('two_wheeler')
    expect(first.searchParams.get('page')).toBe('2')
    expect(first.searchParams.get('assigned_to')).toBe('2')
    expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe('two_wheeler')
  })

  it('shows empty and error states', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/vehicles': list([]) })
    renderApp('/vehicles')
    expect(await screen.findByText(/No vehicles yet/)).toBeTruthy()
    vi.unstubAllGlobals()
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/vehicles': jsonResponse(500, { detail: 'Boom' }) })
    renderApp('/vehicles')
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0)
  })
})

describe('expiries list', () => {
  const body = (items: unknown[]) => ({
    as_of: '2026-11-29',
    counts: { expired: 2, '0_7': 1, '8_15': 0, '16_30': 3, over_30: 4 },
    ...page(items),
  })
  const item = (over: Record<string, unknown> = {}) => ({
    vehicle_id: 5,
    registration_number: 'KA01AB1234',
    customer_id: 7,
    customer_name: 'Ravi Kumar',
    expiry_type: 'insurance',
    valid_until: '2026-12-02',
    days_left: 3,
    bucket: '0_7',
    whatsapp_link: 'https://wa.me/919876543210?text=Hi',
    ...over,
  })

  it('shows buckets with counts, sends filters, links to the vehicle', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicle-expiries': body([
        item(),
        item({ vehicle_id: 6, registration_number: 'MH12XY0001', valid_until: '2026-11-20', days_left: -9, bucket: 'expired', whatsapp_link: null }),
      ]),
    })
    const { router } = renderApp('/vehicles?view=expiries')
    const list = await screen.findByRole('list', { name: 'Count per time left' })
    expect(within(list).getByText('Expired').previousSibling?.textContent).toBe('2')
    expect(within(list).getByText('16 to 30 days').previousSibling?.textContent).toBe('3')
    expect(screen.getByRole('link', { name: 'KA01AB1234' }).getAttribute('href')).toBe('/vehicles/5')
    expect(screen.getByText(/already passed are listed as expired and do not send a new reminder/)).toBeTruthy()
    expect(screen.getByText(/expired 9 days ago/)).toBeTruthy()

    await user.selectOptions(screen.getByLabelText('Time left'), 'expired')
    await user.selectOptions(screen.getByLabelText('Document'), 'pucc')
    await waitFor(() => {
      const last = urls(fn, 'GET', '/api/v1/vehicle-expiries').at(-1)!
      expect(last.searchParams.get('bucket')).toBe('expired')
      expect(last.searchParams.get('expiry_type')).toBe('pucc')
    })
    expect(router.state.location.search).toContain('bucket=expired')
    expect(router.state.location.search).toContain('view=expiries')
  })

  it('shows a WhatsApp link only when the server gave one, opening in a new tab safely', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicle-expiries': body([item(), item({ vehicle_id: 6, registration_number: 'MH12XY0001', whatsapp_link: null })]),
    })
    renderApp('/vehicles?view=expiries')
    await screen.findByRole('link', { name: 'KA01AB1234' })
    const links = screen.getAllByRole('link', { name: /Open WhatsApp/ })
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute('href')).toBe('https://wa.me/919876543210?text=Hi')
    expect(links[0].getAttribute('target')).toBe('_blank')
    expect(links[0].getAttribute('rel')).toBe('noopener noreferrer')
    expect(screen.getByText(/no valid Indian mobile number/)).toBeTruthy()
    expect(links[0].textContent).toContain('KA01AB1234')
  })
})

describe('vehicles Excel', () => {
  let clicked: { download: string; href: string }[]
  let revoked: string[]
  let clickSpy: { mockRestore: () => void }
  beforeEach(() => {
    clicked = []
    revoked = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:xlsx-1'), revokeObjectURL: vi.fn((u: string) => revoked.push(u)) }))
    clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ download: this.download, href: this.href })
    })
  })
  afterEach(() => clickSpy.mockRestore())

  const xlsx = (name?: string) => () =>
    new Response('PK', { status: 200, headers: name ? { 'Content-Disposition': `attachment; filename="${name}"` } : {} })

  it('downloads only on click, without WhatsApp unless asked, using the server file name', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/vehicles': page([]), 'GET /api/v1/reports/vehicles.xlsx': xlsx('vehicles-2026-11-29.xlsx') })
    renderApp('/vehicles')
    await screen.findByText(/No vehicles yet/)
    expect(urls(fn, 'GET', '/api/v1/reports/vehicles.xlsx')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Download vehicles Excel' }))
    expect(await screen.findByText(/vehicles-2026-11-29\.xlsx was downloaded/)).toBeTruthy()
    const first = urls(fn, 'GET', '/api/v1/reports/vehicles.xlsx')
    expect(first).toHaveLength(1)
    expect(first[0].searchParams.get('include_whatsapp')).toBe('false')
    expect(clicked).toEqual([{ download: 'vehicles-2026-11-29.xlsx', href: 'blob:xlsx-1' }])
    await waitFor(() => expect(revoked).toContain('blob:xlsx-1'))

    await user.click(screen.getByRole('checkbox', { name: /Include the WhatsApp link column/ }))
    await user.click(screen.getByRole('button', { name: 'Download vehicles Excel' }))
    await waitFor(() => expect(urls(fn, 'GET', '/api/v1/reports/vehicles.xlsx')).toHaveLength(2))
    expect(urls(fn, 'GET', '/api/v1/reports/vehicles.xlsx')[1].searchParams.get('include_whatsapp')).toBe('true')
  })

  it('falls back to vehicles.xlsx and shows a refusal', async () => {
    let n = 0
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicles': page([]),
      'GET /api/v1/reports/vehicles.xlsx': () => (n++ === 0 ? xlsx()() : jsonResponse(422, { detail: 'Too many rows; filter further.' })),
    })
    renderApp('/vehicles')
    await user.click(await screen.findByRole('button', { name: 'Download vehicles Excel' }))
    expect(await screen.findByText(/vehicles\.xlsx was downloaded/)).toBeTruthy()
    expect(clicked[0].download).toBe('vehicles.xlsx')
    await user.click(screen.getByRole('button', { name: 'Download vehicles Excel' }))
    expect(await screen.findByText('Too many rows; filter further.')).toBeTruthy()
    expect(clicked).toHaveLength(1)
  })
})

describe('add a vehicle from the customer page', () => {
  it('posts the details, then opens the new vehicle; vehicle rows link to it', async () => {
    const created = makeVehicle({ id: 9, registration_number: 'KA09ZZ9999' })
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/vehicles': page([makeVehicle()]),
      'POST /api/v1/vehicles': jsonResponse(201, created),
      'GET /api/v1/vehicles/9': created,
      'GET /api/v1/reminders': page([]),
    })
    renderApp('/customers/7?tab=vehicles')
    expect((await screen.findByRole('link', { name: 'KA01AB1234' })).getAttribute('href')).toBe('/vehicles/5')
    await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
    const dialog = await screen.findByRole('dialog', { name: /Add vehicle for Ravi Kumar/ })
    // The mobile number is the customer's already, so nobody types it again.
    expect((within(dialog).getByLabelText('Mobile number for reminders (optional)') as HTMLInputElement).value).toBe(customer.phone)
    await user.click(within(dialog).getByRole('button', { name: 'Add vehicle' }))
    // empty form: errors tied to fields, nothing sent
    expect(within(dialog).getByText('Enter the registration number.')).toBeTruthy()
    expect(within(dialog).getByLabelText('Registration number').getAttribute('aria-invalid')).toBe('true')
    expect(urls(fn, 'POST', '/api/v1/vehicles')).toHaveLength(0)

    await user.type(within(dialog).getByLabelText('Registration number'), 'ka09 zz 9999')
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'two_wheeler')
    await user.type(within(dialog).getByLabelText('Chassis number (optional)'), 'MA3EXAMPLE654321')
    await user.click(within(dialog).getByRole('button', { name: 'Add vehicle' }))
    expect(await screen.findByRole('heading', { name: 'KA09ZZ9999' })).toBeTruthy()
    const post = fn.mock.calls.find(([u, i]) => String(u) === '/api/v1/vehicles' && (i as RequestInit).method === 'POST')!
    expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({
      customer_id: 7,
      registration_number: 'KA09 ZZ 9999',
      category: 'two_wheeler',
      chassis_number: 'MA3EXAMPLE654321',
    })
  })

  it('closes with a click outside it, and asks first when something was typed', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/vehicles': page([]),
    })
    renderApp('/customers/7?tab=vehicles')
    const outside = () => document.querySelector('.dialog-backdrop') as HTMLElement
    const add = async () => {
      await user.click(await screen.findByRole('button', { name: 'Add vehicle' }))
      return within(await screen.findByRole('dialog', { name: /Add vehicle for Ravi Kumar/ }))
    }
    // The mobile number filled in by itself is not something the employee typed.
    await add()
    await user.click(outside())
    expect(screen.queryByRole('dialog')).toBeNull()

    const dialog = await add()
    await user.type(dialog.getByLabelText('Registration number'), 'ka09')
    await user.click(outside())
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect((dialog.getByLabelText('Registration number') as HTMLInputElement).value).toBe('KA09')
    await user.click(outside())
    await user.click(screen.getByRole('button', { name: 'Close without saving' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(urls(fn, 'POST', '/api/v1/vehicles')).toHaveLength(0)
  })

  it('shows the server message when the registration number is already used', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/vehicles': page([]),
      'POST /api/v1/vehicles': jsonResponse(409, { detail: 'A vehicle with this registration number already exists.' }),
    })
    renderApp('/customers/7?tab=vehicles')
    await user.click(await screen.findByRole('button', { name: 'Add vehicle' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Registration number'), 'KA01AB1234')
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'commercial')
    await user.click(within(dialog).getByRole('button', { name: 'Add vehicle' }))
    const error = await within(dialog).findByText('A vehicle with this registration number already exists.')
    expect(within(dialog).getByLabelText('Registration number').getAttribute('aria-describedby')).toContain(error.id)
  })
})

describe('WhatsApp link on the expiries list', () => {
  const row = (over: Record<string, unknown>) => ({
    vehicle_id: 5, registration_number: 'KA01AB1234', customer_id: 7, customer_name: 'Ravi Kumar', assigned_to: null, expiry_type: 'insurance',
    valid_until: '2027-02-04', days_left: 67, bucket: 'over_30', whatsapp_link: null, ...over,
  })
  it('explains that reminders have not started for a date more than 20 days away, not a missing number', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicle-expiries': { items: [row({}), row({ vehicle_id: 6, registration_number: 'MH12XY0001', days_left: 10, bucket: '8_15' })], total: 2, page: 1, page_size: 20, total_pages: 1, counts: {} },
    })
    renderApp('/vehicles?view=expiries')
    const far = (await screen.findByRole('link', { name: 'KA01AB1234' })).closest('tr') as HTMLElement
    expect(within(far).getByText('No link yet: reminders start 20 days before the date.')).toBeTruthy()
    expect(within(far).queryByText(/no valid Indian mobile/)).toBeNull()
    const near = screen.getByRole('link', { name: 'MH12XY0001' }).closest('tr') as HTMLElement
    expect(within(near).getByText(/no valid Indian mobile number/)).toBeTruthy()
  })

  it('says reminders have not started for a date 25 days away (the first reminder is at 20 days)', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicle-expiries': { items: [row({ days_left: 25, bucket: '16_30' })], total: 1, page: 1, page_size: 20, total_pages: 1, counts: {} },
    })
    renderApp('/vehicles?view=expiries')
    const r = (await screen.findByRole('link', { name: 'KA01AB1234' })).closest('tr') as HTMLElement
    expect(within(r).getByText('No link yet: reminders start 20 days before the date.')).toBeTruthy()
    expect(within(r).queryByText(/no valid Indian mobile/)).toBeNull()
  })
})

describe('filters in the address', () => {
  it('ignores values it does not know instead of sending them', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/vehicles': page([makeVehicle()], { page_size: 20 }), 'GET /api/v1/users': page([adminUser]) })
    renderApp('/vehicles?category=foo&assigned_to=abc')
    await screen.findByRole('link', { name: 'KA01AB1234' })
    const q = urls(fn, 'GET', '/api/v1/vehicles').at(-1)!
    expect(q.searchParams.has('category')).toBe(false)
    expect(q.searchParams.has('assigned_to')).toBe(false)
    expect(urls(fn, 'GET', '/api/v1/vehicles').some((u) => String(u).includes('NaN'))).toBe(false)
  })

  it('still sends known values', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/vehicles': page([makeVehicle()], { page_size: 20 }), 'GET /api/v1/users': page([adminUser]) })
    renderApp('/vehicles?category=commercial&assigned_to=2')
    await screen.findByRole('link', { name: 'KA01AB1234' })
    const q = urls(fn, 'GET', '/api/v1/vehicles').at(-1)!
    expect(q.searchParams.get('category')).toBe('commercial')
    expect(q.searchParams.get('assigned_to')).toBe('2')
  })

  it('ignores an unknown expiry bucket or type', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicle-expiries': { items: [], total: 0, page: 1, page_size: 20, total_pages: 0, counts: {} },
    })
    renderApp('/vehicles?view=expiries&bucket=x&type=y')
    await screen.findByText(/Employees are reminded/)
    await waitFor(() => expect(urls(fn, 'GET', '/api/v1/vehicle-expiries').length).toBeGreaterThan(0))
    const q = urls(fn, 'GET', '/api/v1/vehicle-expiries').at(-1)!
    expect(q.searchParams.has('bucket')).toBe(false)
    expect(q.searchParams.has('expiry_type')).toBe(false)
  })
})
