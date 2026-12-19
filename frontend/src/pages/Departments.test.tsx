import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { category, customerSummary, page, service } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
  debounceConfig.ms = 5
})
afterEach(() => vi.unstubAllGlobals())

const tax = { ...category, id: 1, name: 'Income Tax', logo_version: 4 }
const banking = { ...category, id: 2, name: 'Banking', logo_version: null }
const taxServices = [
  { ...service, id: 31, name: 'ITR filing', category: { id: 1, name: 'Income Tax', code: 'IT', tab: 'departments' }, logo_version: 2, default_service_fee: '500.00' },
  { ...service, id: 32, name: 'PAN card', category: { id: 1, name: 'Income Tax', code: 'IT', tab: 'departments' }, fee_type: 'variable', default_service_fee: null },
]

function setup(me: object = employeeUser, extra: Record<string, unknown> = {}) {
  return stubFetch({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/service-categories': [tax, banking],
    'GET /api/v1/services': (url: URL) =>
      jsonResponse(
        200,
        url.searchParams.get('category_id') === '1'
          ? taxServices
          : [...taxServices, { ...service, id: 41, name: 'Account opening', category: { id: 2, name: 'Banking', code: 'BK', tab: 'departments' } }],
      ),
    'GET /api/v1/customers': page([customerSummary]),
    'GET /api/v1/vehicles': page([]),
    ...extra,
  })
}

const calls = (fn: ReturnType<typeof setup>, path: string) =>
  fn.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost')).filter((u) => u.pathname === path)

describe('Departments grid', () => {
  it('asks for active departments only, most used first, and keeps the server order', async () => {
    const fn = setup()
    renderApp('/departments')
    await screen.findByRole('link', { name: /Banking/ })
    const links = Array.from(document.querySelectorAll('.dept-grid a'))
    // The fixed Vehicle Insurance & RTO tile always comes after the departments.
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/departments/1', '/departments/2', '/vehicles'])
    const q = calls(fn, '/api/v1/service-categories')[0].searchParams
    expect(q.get('tab')).toBe('departments')
    expect(q.get('active')).toBe('true')
    expect(q.get('sort')).toBe('popular')
  })

  it('shows the logo when there is one and the initials when there is not, with the service count', async () => {
    setup()
    renderApp('/departments')
    const taxCard = await screen.findByRole('link', { name: /Income Tax/ })
    const img = taxCard.querySelector('img')
    expect(img?.getAttribute('src')).toBe('/api/v1/service-categories/1/logo?v=4')
    expect(img?.getAttribute('alt')).toBe('')
    expect(taxCard.textContent).toContain('2 services')
    const bankCard = screen.getByRole('link', { name: /Banking/ })
    expect(bankCard.querySelector('img')).toBeNull()
    expect(bankCard.textContent).toContain('B')
    expect(bankCard.textContent).toContain('1 service')
  })

  it('shows a department description under its name, each department in its own accent colour', async () => {
    setup(employeeUser, { 'GET /api/v1/service-categories': [{ ...tax, description: 'Returns and PAN' }, banking] })
    renderApp('/departments')
    const taxCard = await screen.findByRole('link', { name: /Income Tax/ })
    expect(within(taxCard).getByText('Returns and PAN')).toBeTruthy()
    const bankCard = screen.getByRole('link', { name: /Banking/ })
    expect(bankCard.querySelector('.dept-meta')).toBeNull()
    // The colour comes from a class (accent-1 ... accent-8) whose values live in tokens.css.
    const accent = (el: HTMLElement) => Array.from(el.classList).find((c) => /^accent-[1-8]$/.test(c))
    expect(accent(taxCard)).toBeDefined()
    expect(accent(bankCard)).toBeDefined()
    expect(accent(taxCard)).not.toBe(accent(bankCard))
    // A department logo is drawn as a round picture; departments without one show initials.
    expect(taxCard.querySelector('.logo')?.className).toContain('logo-has-img')
    expect(bankCard.querySelector('.logo')?.className).not.toContain('logo-has-img')
  })

  it('only asks for the departments tab, so vehicle categories are never listed', async () => {
    const fn = setup()
    renderApp('/departments')
    await screen.findByRole('link', { name: /Banking/ })
    expect(calls(fn, '/api/v1/services')[0].searchParams.get('tab')).toBe('departments')
    expect(calls(fn, '/api/v1/services')[0].searchParams.get('active')).toBe('true')
  })

  it('shows an error with Retry, and no "0 services", when the services request fails', async () => {
    let fail = true
    setup(employeeUser, {
      'GET /api/v1/services': () => (fail ? jsonResponse(500, { detail: 'boom' }) : jsonResponse(200, taxServices)),
    })
    renderApp('/departments')
    await screen.findByRole('link', { name: /Banking/ })
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('0 services')).toBeNull()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('2 services')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says so when there are no departments, and still offers the Vehicle Insurance & RTO tile', async () => {
    setup(employeeUser, { 'GET /api/v1/service-categories': [] })
    renderApp('/departments')
    expect(await screen.findByText('No departments yet.')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Vehicle Insurance & RTO/ }).getAttribute('href')).toBe('/vehicles')
  })
})

describe('Departments: the Vehicle Insurance & RTO tile', () => {
  it('is the last tile, looks like a department tile with an icon, and is not a category', async () => {
    const fn = setup()
    renderApp('/departments')
    await screen.findByRole('link', { name: /Banking/ })
    const items = Array.from(document.querySelectorAll('.dept-grid > li'))
    const tile = within(items[items.length - 1] as HTMLElement).getByRole('link')
    expect(tile.textContent).toContain('Vehicle Insurance & RTO')
    expect(within(tile).getByText('RTO Vahan, RTO Sarthi and vehicle insurance').className).toBe('dept-meta')
    expect(tile.className).toContain('dept-card')
    expect(tile.className).toContain('tile-compact')
    expect(tile.querySelector('[data-icon="insurance"]')).not.toBeNull()
    expect(tile.querySelector('img')).toBeNull()
    // Not asked for from the server: only the departments tab is fetched.
    expect(calls(fn, '/api/v1/service-categories').every((u) => u.searchParams.get('tab') === 'departments')).toBe(true)
  })

  it.each([
    ['an employee', employeeUser],
    ['an admin', adminUser],
  ])('is shown to %s and opens the Vehicles tab with its service panels from the keyboard', async (_who, me) => {
    setup(me, {
      'GET /api/v1/services': (url: URL) =>
        jsonResponse(200, url.searchParams.get('tab') === 'departments' ? taxServices : []),
      'GET /api/v1/service-categories': (url: URL) => jsonResponse(200, url.searchParams.get('tab') === 'departments' ? [tax, banking] : []),
    })
    renderApp('/departments')
    const tile = await screen.findByRole('link', { name: /Vehicle Insurance & RTO/ })
    tile.focus()
    expect(document.activeElement).toBe(tile)
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('heading', { name: 'Vehicles & Expiries' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'RTO Vahan' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'RTO Sarthi' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Vehicle Insurance' })).toBeTruthy()
  })
})

describe('Department page', () => {
  it('lists active services most used first with fee, and goes back to Departments', async () => {
    const fn = setup()
    renderApp('/departments/1')
    expect(await screen.findByRole('heading', { name: 'Income Tax' })).toBeTruthy()
    const itr = await screen.findByRole('link', { name: /ITR filing/ })
    expect(itr.getAttribute('href')).toBe('/jobs/new?service_id=31')
    expect(itr.textContent).toContain('500.00')
    expect(itr.querySelector('img')?.getAttribute('src')).toBe('/api/v1/services/31/logo?v=2')
    const pan = screen.getByRole('link', { name: /PAN card/ })
    expect(pan.querySelector('img')).toBeNull()
    expect(pan.textContent).toContain('PC')
    const q = calls(fn, '/api/v1/services')[0].searchParams
    expect(q.get('category_id')).toBe('1')
    expect(q.get('active')).toBe('true')
    expect(q.get('sort')).toBe('popular')
    expect(screen.getByRole('link', { name: 'Back to Departments' }).getAttribute('href')).toBe('/departments')
  })

  it('shows not found for a department that is not in the list', async () => {
    setup()
    renderApp('/departments/99')
    expect(await screen.findByText(/not found|can't find|does not exist/i)).toBeTruthy()
  })

  it('opens New Job with the service already chosen', async () => {
    setup(employeeUser, { 'GET /api/v1/services/31': taxServices[0] })
    const { router } = renderApp('/departments/1')
    await user.click(await screen.findByRole('link', { name: /ITR filing/ }))
    expect(router.state.location.pathname + router.state.location.search).toBe('/jobs/new?service_id=31')
    const select = (await screen.findByLabelText('Service')) as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('31'))
  })
})

describe('New job reads service_id from the URL', () => {
  it('preselects an active service and lets the employee change it', async () => {
    setup(employeeUser, { 'GET /api/v1/services/31': taxServices[0] })
    renderApp('/jobs/new?service_id=31')
    const select = (await screen.findByLabelText('Service')) as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('31'))
    await user.selectOptions(select, '32')
    expect(select.value).toBe('32')
  })

  it('does not preselect a switched-off service, and says so', async () => {
    setup(employeeUser, { 'GET /api/v1/services/31': { ...taxServices[0], is_active: false } })
    renderApp('/jobs/new?service_id=31')
    const select = (await screen.findByLabelText('Service')) as HTMLSelectElement
    await screen.findByLabelText('Customer name or phone number')
    expect(await screen.findByText('That service is switched off — choose another.')).toBeTruthy()
    expect(select.value).toBe('')
  })

  it('shows an error with Retry when the service cannot be loaded', async () => {
    let fail = true
    setup(employeeUser, { 'GET /api/v1/services/31': () => (fail ? jsonResponse(500, { detail: 'boom' }) : jsonResponse(200, taxServices[0])) })
    renderApp('/jobs/new?service_id=31')
    const select = (await screen.findByLabelText('Service')) as HTMLSelectElement
    expect(await screen.findByRole('alert')).toBeTruthy()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(select.value).toBe('31'))
  })

  it('makes no request for a service_id that is not a whole positive number', async () => {
    const fn = setup(employeeUser)
    renderApp('/jobs/new?service_id=1.5')
    await screen.findByLabelText('Service')
    expect(calls(fn, '/api/v1/services/1.5')).toHaveLength(0)
    expect(calls(fn, '/api/v1/services/1')).toHaveLength(0)
  })

  it('counts clearing a preselected service as an unsaved change', async () => {
    setup(employeeUser, { 'GET /api/v1/services/31': taxServices[0] })
    renderApp('/jobs/new?service_id=31')
    const select = (await screen.findByLabelText('Service')) as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('31'))
    const before = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(before)
    expect(before.defaultPrevented).toBe(false)
    await user.selectOptions(select, '')
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(true)
  })

  it('asks for the most used services first in the picker', async () => {
    const fn = setup(employeeUser)
    renderApp('/jobs/new')
    await screen.findByLabelText('Service')
    expect(calls(fn, '/api/v1/services')[0].searchParams.get('sort')).toBe('popular')
  })
})

describe('Departments tab in the navigation', () => {
  it('is shown to employees and admins', async () => {
    for (const me of [employeeUser, adminUser]) {
      setup(me)
      const { unmount } = renderApp('/departments')
      const nav = await screen.findByRole('navigation', { name: 'Main' })
      const link = within(nav).getByRole('link', { name: 'Departments' })
      expect(link.getAttribute('href')).toBe('/departments')
      unmount()
    }
  })
})
