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
  status: 'pending',
  created_at: '2026-12-05T04:30:00Z',
  fees_total: '450.00',
  paid: '200.00',
  balance: '250.00',
}
const dueCustomer = { id: 7, name: 'Ravi Kumar', phone_masked: '9876543210', total_due: '250.00', job_count: 1, jobs: [dueJob] }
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
const cellsOf = (row: HTMLElement) => within(row).getAllByRole('cell').map((c) => c.textContent)
const owing = { ...customerSummary, phone_masked: '9876543210', balance_due: '250.00' }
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

  it('shows the total on the pill, and reads out how many customers owe it', async () => {
    stubFetch(routes(adminUser, dues([dueCustomer], { customer_count: 3, total_due: '1250.00' })))
    renderApp('/customers')
    const pill = await screen.findByRole('button', { name: 'Pending payments: ₹1,250.00 from 3 customers' })
    expect(pill.className).toContain('pending-pill-due')
  })

  it('says none, without the terracotta tint, when nobody owes money', async () => {
    stubFetch(routes(adminUser, dues([])))
    renderApp('/customers')
    const pill = await screen.findByRole('button', { name: 'Pending payments: none' })
    expect(pill.className).not.toContain('pending-pill-due')
  })

  it('opens a dialog listing customers and their jobs with links', async () => {
    stubFetch(routes(adminUser, dues([dueCustomer])))
    renderApp('/customers')
    await userEvent.click(await screen.findByRole('button', { name: /Pending payments: ₹1,250\.00 from 1 customer$/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Pending payments' })
    const section = await within(dialog).findByRole('region', { name: 'Pending payment: Ravi Kumar' })
    expect(within(section).getByRole('link', { name: 'Ravi Kumar' }).getAttribute('href')).toBe('/customers/7')
    expect(within(section).getByText('9876543210', { exact: false })).toBeTruthy()
    expect(within(section).getByRole('link', { name: 'JOB-0021' }).getAttribute('href')).toBe('/jobs/21')
    const row = within(section).getByRole('row', { name: /JOB-0021/ })
    expect(cellsOf(row)).toEqual(['JOB-0021', 'RC renewal', '05-12-2026', '₹450.00', '₹200.00', '₹250.00'])
  })

  it('searches inside the dialog', async () => {
    const fn = stubFetch(routes(adminUser, dues([dueCustomer])))
    renderApp('/customers')
    await userEvent.click(await screen.findByRole('button', { name: /Pending payments/ }))
    await userEvent.type(await screen.findByLabelText('Search pending payments'), 'Ravi')
    await waitFor(() => expect(fn.mock.calls.some(([u]) => String(u).includes('/dues') && String(u).includes('search=Ravi'))).toBe(true))
  })

  it('goes back to the last page when the current page no longer exists', async () => {
    let shrunk = false
    stubFetch({
      ...routes(adminUser, dues([dueCustomer])),
      'GET /api/v1/dues': (url: URL) => {
        if (url.searchParams.get('page') === '2') {
          shrunk = true
          return jsonResponse(200, dues([], { page: 2, total_pages: 1, total: 1 }))
        }
        return jsonResponse(200, shrunk ? dues([dueCustomer], { total_pages: 1, total: 1 }) : dues([dueCustomer], { total_pages: 2, total: 11 }))
      },
    })
    renderApp('/customers')
    await userEvent.click(await screen.findByRole('button', { name: /Pending payments/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Pending payments' })
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Next' }))
    expect(await within(dialog).findByText(/Page 1 of 1/)).toBeTruthy()
    expect(within(dialog).queryByText(/Page 2 of 1/)).toBeNull()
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
    expect(within(row).getByText('₹250.00').className).toContain('money-due')
    expect(within(screen.getByRole('row', { name: /Meena Devi/ })).getByText('₹0.00').className).toContain('money-clear')
    const eye = within(row).getByRole('button', { name: 'Show pending payment for Ravi Kumar' })
    expect(screen.queryByRole('button', { name: 'Show pending payment for Meena Devi' })).toBeNull()

    await userEvent.click(eye)
    expect(await screen.findByRole('link', { name: 'JOB-0021' })).toBeTruthy()
    expect(eye.getAttribute('aria-expanded')).toBe('true')
    expect(eye.getAttribute('aria-label')).toBe('Hide pending payment for Ravi Kumar')
    const controlled = document.getElementById(eye.getAttribute('aria-controls') ?? '')
    expect(controlled?.textContent).toContain('JOB-0021')
    await userEvent.click(eye)
    expect(eye.getAttribute('aria-label')).toBe('Show pending payment for Ravi Kumar')
    expect(screen.queryByRole('link', { name: 'JOB-0021' })).toBeNull()
  })

  it('renders the 450 fee with 200 paid as 250 due', async () => {
    stubFetch(routes(adminUser, dues([dueCustomer])))
    renderApp('/customers')
    await userEvent.click(await screen.findByRole('button', { name: 'Show pending payment for Ravi Kumar' }))
    const jobRow = await screen.findByRole('row', { name: /JOB-0021/ })
    expect(cellsOf(jobRow)).toEqual(['JOB-0021', 'RC renewal', '05-12-2026', '₹450.00', '₹200.00', '₹250.00'])
    expect(within(screen.getAllByRole('row', { name: /Ravi Kumar/ })[0]).getByText('₹250.00').className).toContain('money-due')
  })

  it('works the same for an employee, who only sees what the server returns', async () => {
    stubFetch(routes(employeeUser, dues([dueCustomer], { customer_count: 1, total_due: '250.00' })))
    renderApp('/customers')
    expect(await screen.findByRole('button', { name: 'Pending payments: ₹250.00 from 1 customer' })).toBeTruthy()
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
