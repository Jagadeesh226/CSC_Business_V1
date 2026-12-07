import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { customer, customerSummary, page } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'

beforeEach(() => {
  debounceConfig.ms = 5
})
afterEach(() => vi.unstubAllGlobals())

const dueJob = {
  id: 21,
  job_number: 'JOB-0021',
  title: 'RC renewal',
  service_name: 'RC renewal',
  status: 'in_progress',
  created_at: '2026-12-05T04:30:00Z',
  fees_total: '450.00',
  paid: '200.00',
  balance: '250.00',
}
const dueCustomer = { id: 7, name: 'Ravi Kumar', phone_masked: 'XXXXXX3210', total_due: '250.00', job_count: 1, jobs: [dueJob] }
const dues = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  items,
  total: items.length,
  page: 1,
  page_size: 10,
  total_pages: items.length ? 1 : 0,
  customer_count: items.length,
  total_due: items.length ? '1250.00' : '0.00',
  ...extra,
})
const owing = { ...customerSummary, balance_due: '250.00' }
const clear = { ...customerSummary, id: 8, name: 'Meena Devi', balance_due: '0.00' }

describe('pending payments on the customers page', () => {
  const routes = (me: object, d: unknown) => ({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/customers': page([owing, clear]),
    'GET /api/v1/dues': (url: URL) => {
      const id = url.searchParams.get('customer_id')
      return jsonResponse(200, id ? dues([dueCustomer]) : d)
    },
  })

  it('shows the count and total on the button', async () => {
    stubFetch(routes(adminUser, dues([dueCustomer], { customer_count: 3, total_due: '1250.00' })))
    renderApp('/customers')
    expect(await screen.findByRole('button', { name: /Pending payments: 3 customers, ₹1,250\.00/ })).toBeTruthy()
  })

  it('opens a dialog listing customers and their jobs with links', async () => {
    stubFetch(routes(adminUser, dues([dueCustomer])))
    renderApp('/customers')
    await userEvent.click(await screen.findByRole('button', { name: /Pending payments: 1 customer,/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Pending payments' })
    const section = await within(dialog).findByRole('region', { name: 'Pending payment: Ravi Kumar' })
    expect(within(section).getByRole('link', { name: 'Ravi Kumar' }).getAttribute('href')).toBe('/customers/7')
    expect(within(section).getByText('XXXXXX3210', { exact: false })).toBeTruthy()
    expect(within(section).getByRole('link', { name: 'JOB-0021' }).getAttribute('href')).toBe('/jobs/21')
    const row = within(section).getByRole('row', { name: /JOB-0021/ })
    expect(within(row).getByText('RC renewal')).toBeTruthy()
    expect(within(row).getByText('05-12-2026')).toBeTruthy()
    expect(within(row).getByText('₹450.00')).toBeTruthy()
    expect(within(row).getByText('₹200.00')).toBeTruthy()
    expect(within(row).getByText('₹250.00')).toBeTruthy()
  })

  it('searches inside the dialog', async () => {
    const fn = stubFetch(routes(adminUser, dues([dueCustomer])))
    renderApp('/customers')
    await userEvent.click(await screen.findByRole('button', { name: /Pending payments/ }))
    await userEvent.type(await screen.findByLabelText('Search pending payments'), 'Ravi')
    await waitFor(() => expect(fn.mock.calls.some(([u]) => String(u).includes('/dues') && String(u).includes('search=Ravi'))).toBe(true))
  })

  it('says nobody has a payment pending when there are none', async () => {
    stubFetch(routes(adminUser, dues([])))
    renderApp('/customers')
    await userEvent.click(await screen.findByRole('button', { name: /Pending payments/ }))
    expect(await screen.findByText('Nobody has a payment pending.')).toBeTruthy()
  })

  it('shows the eye only for a balance, and the toggle reveals the due jobs', async () => {
    stubFetch(routes(adminUser, dues([dueCustomer])))
    renderApp('/customers')
    const row = await screen.findByRole('row', { name: /Ravi Kumar/ })
    expect(within(row).getByText('₹250.00 due')).toBeTruthy()
    const eye = within(row).getByRole('button', { name: 'Show pending payment for Ravi Kumar' })
    expect(screen.queryByRole('button', { name: 'Show pending payment for Meena Devi' })).toBeNull()
    expect(within(screen.getByRole('row', { name: /Meena Devi/ })).queryByText(/due/)).toBeNull()

    await userEvent.click(eye)
    expect(await screen.findByRole('link', { name: 'JOB-0021' })).toBeTruthy()
    expect(eye.getAttribute('aria-expanded')).toBe('true')
    await userEvent.click(eye)
    expect(screen.queryByRole('link', { name: 'JOB-0021' })).toBeNull()
  })

  it('renders the 450 fee with 200 paid as 250 due', async () => {
    stubFetch(routes(adminUser, dues([dueCustomer])))
    renderApp('/customers')
    await userEvent.click(await screen.findByRole('button', { name: 'Show pending payment for Ravi Kumar' }))
    const jobRow = await screen.findByRole('row', { name: /JOB-0021/ })
    const cells = within(jobRow).getAllByRole('cell').map((c) => c.textContent)
    expect(cells).toContain('₹450.00')
    expect(cells).toContain('₹200.00')
    expect(cells).toContain('₹250.00')
    expect(screen.getByText('₹250.00 due')).toBeTruthy()
  })

  it('works the same for an employee, who only sees what the server returns', async () => {
    stubFetch(routes(employeeUser, dues([dueCustomer], { customer_count: 1, total_due: '250.00' })))
    renderApp('/customers')
    expect(await screen.findByRole('button', { name: /Pending payments: 1 customer, ₹250\.00/ })).toBeTruthy()
    await userEvent.click(await screen.findByRole('button', { name: 'Show pending payment for Ravi Kumar' }))
    expect(await screen.findByRole('link', { name: 'JOB-0021' })).toBeTruthy()
  })
})

describe('customer detail balance due', () => {
  const base = { 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/dues': dues([dueCustomer]) }

  it('lists the due jobs when there is a balance', async () => {
    stubFetch({ ...base, 'GET /api/v1/customers/7': { ...customer, balance_due: '250.00' } })
    renderApp('/customers/7')
    const section = await screen.findByRole('region', { name: 'Balance due' })
    expect(await within(section).findByRole('link', { name: 'JOB-0021' })).toBeTruthy()
    expect(within(section).getByRole('link', { name: 'JOB-0021' }).getAttribute('href')).toBe('/jobs/21')
    expect(within(section).getAllByText('₹250.00').length).toBeGreaterThan(0)
  })

  it('shows nothing when the balance is zero', async () => {
    const fn = stubFetch({ ...base, 'GET /api/v1/customers/7': { ...customer, balance_due: '0.00' } })
    renderApp('/customers/7')
    await screen.findByRole('heading', { name: 'Details' })
    expect(screen.queryByText('Balance due')).toBeNull()
    expect(fn.mock.calls.some(([u]) => String(u).includes('/dues'))).toBe(false)
  })
})
