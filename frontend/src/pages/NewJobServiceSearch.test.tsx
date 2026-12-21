import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, renderApp, serviceBox, stubFetch } from '../test/utils'
import { customerSummary, makeChecklist, makeJob, noFees, page, service } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'
import { groupServices } from '../lib/serviceSearch'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  debounceConfig.ms = 5
})
afterEach(() => vi.unstubAllGlobals())

const transport = { id: 1, name: 'Transport', code: 'TRN', tab: 'departments' as const }
const police = { id: 2, name: 'Police', code: 'POL', tab: 'departments' as const }
const tax = { id: 3, name: 'Income Tax', code: 'IT', tab: 'departments' as const }
// The server sends the most used first; the box keeps that order inside each department.
const services = [
  { ...service, id: 3, name: 'RC renewal', code: 'RC', category: transport },
  { ...service, id: 4, name: 'Police Form/Tenant Verification', code: 'PTV', category: police },
  { ...service, id: 5, name: 'ITR filing', code: 'ITR', category: tax },
  { ...service, id: 6, name: 'Vehicle transfer', code: 'VT', category: transport },
  { ...service, id: 7, name: 'Character certificate', code: 'PCC', category: police },
]
const categories = [police, transport, tax].map((c, i) => ({ ...c, description: null, is_active: true, sort_order: i, logo_version: null, recent_job_count: 0 }))

function setup() {
  const state = { posted: undefined as undefined | Record<string, unknown> }
  stubFetch({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/services': services,
    'GET /api/v1/service-categories': categories,
    'GET /api/v1/customers': page([customerSummary]),
    'POST /api/v1/jobs': (_u: URL, init: RequestInit) => {
      state.posted = JSON.parse(String(init.body))
      return jsonResponse(201, makeJob())
    },
    'GET /api/v1/jobs/21': makeJob(),
    'GET /api/v1/jobs': page([]),
    'GET /api/v1/jobs/21/checklist': makeChecklist(),
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/jobs/21/fees': noFees,
    'GET /api/v1/users': page([employeeUser]),
  })
  return state
}

const optionNames = () => screen.queryAllByRole('option').map((o) => o.textContent)
const groupNames = () =>
  within(screen.getByRole('listbox', { name: 'Services' }))
    .queryAllByRole('group')
    .map((g) => g.getAttribute('aria-labelledby'))
    .map((id) => document.getElementById(id ?? '')?.textContent)

describe('groupServices', () => {
  const order = new Map(categories.map((c, i) => [c.id, i]))
  const names = (term: string) => groupServices(services, order, term).map((g) => `${g.name}: ${g.items.map((s) => s.name).join(', ')}`)

  it('lists everything by department, in the catalogue order, keeping the popular order inside', () => {
    expect(names('')).toEqual(['Police: Police Form/Tenant Verification, Character certificate', 'Transport: RC renewal, Vehicle transfer', 'Income Tax: ITR filing'])
  })

  it('matches inside words, any case, by service name, department name or code', () => {
    expect(names('tenant')).toEqual(['Police: Police Form/Tenant Verification'])
    expect(names('TENANT verif')).toEqual(['Police: Police Form/Tenant Verification'])
    expect(names('income')).toEqual(['Income Tax: ITR filing'])
    expect(names('pcc')).toEqual(['Police: Character certificate'])
    expect(names('newal')).toEqual(['Transport: RC renewal'])
    expect(names('passport')).toEqual([])
  })
})

describe('New job: the service search box', () => {
  it('is a combobox that shows every service grouped by department when opened', async () => {
    setup()
    renderApp('/jobs/new')
    const box = await serviceBox()
    expect(box.getAttribute('aria-expanded')).toBe('false')
    await user.click(box)
    expect(box.getAttribute('aria-expanded')).toBe('true')
    expect(box.getAttribute('aria-controls')).toBe(screen.getByRole('listbox', { name: 'Services' }).id)
    expect(groupNames()).toEqual(['Police', 'Transport', 'Income Tax'])
    expect(optionNames()).toHaveLength(5)
  })

  it('filters as the employee types, by service, department or code', async () => {
    setup()
    renderApp('/jobs/new')
    const box = await serviceBox()
    await user.type(box, 'tenant')
    expect(optionNames()).toEqual(['Police Form/Tenant Verification'])
    await user.clear(box)
    await user.type(box, 'transport')
    expect(optionNames()).toEqual(['RC renewal', 'Vehicle transfer'])
    await user.clear(box)
    await user.type(box, 'zzz')
    expect(optionNames()).toEqual([])
    expect(screen.getAllByText('No service matches "zzz".').length).toBeGreaterThan(0)
  })

  it('moves with the arrow keys, picks with Enter and closes with Escape', async () => {
    setup()
    renderApp('/jobs/new')
    const box = await serviceBox()
    box.focus()
    await user.keyboard('{ArrowDown}')
    expect(box.getAttribute('aria-expanded')).toBe('true')
    const first = screen.getByRole('option', { name: 'Police Form/Tenant Verification' })
    expect(box.getAttribute('aria-activedescendant')).toBe(first.id)
    expect(first.getAttribute('aria-selected')).toBe('true')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    const third = screen.getByRole('option', { name: 'RC renewal' })
    expect(box.getAttribute('aria-activedescendant')).toBe(third.id)
    await user.keyboard('{ArrowUp}')
    expect(box.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'Character certificate' }).id)
    await user.keyboard('{Enter}')
    expect(box.value).toBe('Character certificate')
    expect(box.getAttribute('aria-expanded')).toBe('false')
    expect(box.getAttribute('aria-activedescendant')).toBeNull()

    // Escape closes without changing the choice, and puts the name back.
    await user.type(box, 'itr')
    expect(optionNames()).toEqual(['ITR filing'])
    await user.keyboard('{Escape}')
    expect(box.getAttribute('aria-expanded')).toBe('false')
    expect(box.value).toBe('Character certificate')
  })

  it('opens the full list from the arrow button, and picks with a click', async () => {
    setup()
    renderApp('/jobs/new')
    const box = await serviceBox()
    await user.click(screen.getByRole('button', { name: 'Browse all services' }))
    expect(optionNames()).toHaveLength(5)
    await user.click(screen.getByRole('option', { name: 'ITR filing' }))
    expect(box.value).toBe('ITR filing')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('stays open when a department title or the gap between groups is pressed', async () => {
    setup()
    renderApp('/jobs/new')
    const box = await serviceBox()
    await user.click(box)
    const list = screen.getByRole('listbox', { name: 'Services' })
    const title = list.querySelector('.combo-group-title') as HTMLElement
    await user.click(title)
    expect(box.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(box)
    await user.click(list.closest('.combo-popup') as HTMLElement)
    expect(box.getAttribute('aria-expanded')).toBe('true')
    expect(optionNames()).toHaveLength(5)
    // Pressing outside still closes it.
    await user.click(screen.getByRole('heading', { name: 'New job' }))
    expect(box.getAttribute('aria-expanded')).toBe('false')
  })

  it('creates the job with the service that was searched for and chosen', async () => {
    const state = setup()
    renderApp('/jobs/new')
    const box = await serviceBox()
    await user.type(box, 'tenant')
    await user.keyboard('{ArrowDown}{Enter}')
    expect(box.value).toBe('Police Form/Tenant Verification')
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Use existing customer/ }))
    expect((screen.getByLabelText('Job title') as HTMLInputElement).value).toBe('Police Form/Tenant Verification')
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await waitFor(() => expect(state.posted).toBeDefined())
    expect(state.posted?.service_id).toBe(4)
  })
})
