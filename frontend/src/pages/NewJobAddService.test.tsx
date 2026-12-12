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

function setup(opts: { me?: object; services?: () => unknown[] } = {}) {
  stubFetch({
    'GET /api/v1/auth/me': opts.me ?? adminUser,
    'GET /api/v1/services': () => jsonResponse(200, opts.services?.() ?? [service]),
    'GET /api/v1/service-categories': [category],
    'GET /api/v1/customers': page([customerSummary]),
    'GET /api/v1/vehicles': page([]),
    'GET /api/v1/jobs/21': makeJob(),
    'GET /api/v1/jobs': page([]),
    'GET /api/v1/jobs/21/checklist': makeChecklist(),
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/jobs/21/fees': noFees,
    'GET /api/v1/users': page([employeeUser, adminUser]),
    'POST /api/v1/auth/logout': jsonResponse(200, {}),
  })
}

const CATALOGUE_LINK = /Add it in the Service catalogue\./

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
    await screen.findByLabelText('Customer name or phone number')
    expect(screen.queryByRole('button', { name: 'Add a new service' })).toBeNull()
  })
})

describe('New job: services are added in the Service catalogue only', () => {
  it('no longer offers "Add a new service" to an admin, and links to the catalogue instead', async () => {
    setup()
    renderApp('/jobs/new')
    await screen.findByLabelText('Service')
    await screen.findByLabelText('Customer name or phone number')
    expect(screen.queryByRole('button', { name: 'Add a new service' })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Add a new service' })).toBeNull()
    const link = screen.getByRole('link', { name: CATALOGUE_LINK })
    expect(link.textContent).toContain('(opens in a new tab)')
    expect(link.getAttribute('href')).toBe('/services')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(screen.getByText(/Service not listed\?/)).toBeTruthy()
  })

  it('shows an employee no catalogue link', async () => {
    setup({ me: employeeUser })
    renderApp('/jobs/new')
    await screen.findByLabelText('Service')
    expect(screen.queryByRole('link', { name: /Add it in the Service catalogue/ })).toBeNull()
  })

  it('shows a service added in another tab when this tab is shown again, without losing the form', async () => {
    const list: unknown[] = [service]
    setup({ services: () => [...list] })
    renderApp('/jobs/new')
    const select = (await screen.findByLabelText('Service')) as HTMLSelectElement
    await user.type(await screen.findByLabelText('Customer name or phone number'), '98765 43210')
    await user.selectOptions(select, 'RC renewal')
    await user.type(screen.getByLabelText('Notes (optional)'), 'keep me')
    expect(within(select).queryByRole('option', { name: 'Udyam registration' })).toBeNull()

    // The admin adds a service in the catalogue tab, then comes back to this one.
    list.push({ ...service, id: 8, name: 'Udyam registration', code: 'UDYAM' })
    window.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(within(select).getByRole('option', { name: 'Udyam registration' })).toBeTruthy())
    expect(select.value).toBe('3')
    expect((screen.getByLabelText('Customer name or phone number') as HTMLInputElement).value).toBe('98765 43210')
    expect((screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement).value).toBe('keep me')
  })
})
