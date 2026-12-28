import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'

const user = userEvent.setup({ applyAccept: false })

const report = {
  label: 'Collections',
  note: 'Money received from customers in this period. This is collections, not profit.',
  date_from: '2026-11-01',
  date_to: '2026-11-29',
  count: 3,
  total: '1500.00',
  by_method: [
    { method: 'cash', count: 2, total: '1000.00' },
    { method: 'upi', count: 1, total: '500.00' },
  ],
  by_day: [{ date: '2026-11-28', count: 3, total: '1500.00', by_method: [{ method: 'cash', count: 2, total: '1000.00' }] }],
  by_receiver: [{ received_by: { id: 2, name: 'Ravi Employee' }, count: 3, total: '1500.00' }],
  voided: { count: 1, total: '200.00' },
  voids_in_period: { count: 2, total: '300.00' },
}

const billing = {
  note: 'Jobs created in this period, with what has been paid on them so far.',
  date_from: '2026-12-01',
  date_to: '2026-12-08',
  billed: '7500.00',
  received: '4000.00',
  pending: '3500.00',
  overpaid: '0.00',
  job_count: 5,
  jobs_with_balance: 2,
  by_day: [{ date: '2026-12-08', billed: '7500.00', received: '4000.00', pending: '3500.00', overpaid: '0.00', job_count: 5 }],
}
const billingRoute = { 'GET /api/v1/reports/billing': billing }

beforeEach(() => vi.useRealTimers())
afterEach(() => vi.unstubAllGlobals())

describe('reports page', () => {
  it('shows employees only Exports, with no notice, and never asks for the report', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': employeeUser })
    renderApp('/reports')
    expect(await screen.findByRole('heading', { name: 'Exports' })).toBeTruthy()
    expect(screen.queryByText(/Reports are for admins/)).toBeNull()
    expect(fn.mock.calls.some(([u]) => String(u).includes('collections'))).toBe(false)
    expect(fn.mock.calls.some(([u]) => String(u).includes('billing'))).toBe(false)
    expect(fn.mock.calls.some(([u]) => String(u).includes('profit'))).toBe(false)
  })

  it('shows billed, received and pending with a per-day table and the note', async () => {
    const queries: URLSearchParams[] = []
    stubFetch({
      'GET /api/v1/reports/billing': (url: URL) => {
        queries.push(url.searchParams)
        return jsonResponse(200, billing)
      },
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/reports/collections': report,
    })
    renderApp('/reports?view=collections')
    const card = await screen.findByRole('region', { name: 'Billed vs received' })
    await within(card).findByText(/Billed/, { selector: 'p.billing-summary' })
    expect(card.querySelector('p.billing-summary')?.textContent).toBe('Billed ₹7,500.00 · Received ₹4,000.00 · Pending ₹3,500.00')
    const row = within(card).getByRole('row', { name: /08-12-2026/ })
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['08-12-2026', '5', '₹7,500.00', '₹4,000.00', '₹3,500.00'])
    expect(within(card).getByText(billing.note)).toBeTruthy()
    // the same dates as Collections, and the Collections section is still there and explained
    expect(queries[0].get('date_from')).toMatch(/^\d{4}-\d{2}-01$/)
    expect(screen.getByRole('heading', { name: 'Collections' })).toBeTruthy()
    expect(screen.getByText(/includes old dues paid/)).toBeTruthy()
    // nothing overpaid: no Overpaid text and no column
    expect(within(card).queryByText(/Overpaid/)).toBeNull()
    expect(within(card).queryByRole('columnheader', { name: 'Overpaid' })).toBeNull()
  })

  it('shows Overpaid after Pending, and a column, when something is overpaid', async () => {
    const over = {
      ...billing,
      received: '4300.00',
      overpaid: '300.00',
      by_day: [{ ...billing.by_day[0], received: '4300.00', overpaid: '300.00' }],
    }
    stubFetch({
      'GET /api/v1/reports/billing': over,
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/reports/collections': report,
    })
    renderApp('/reports?view=collections')
    const card = await screen.findByRole('region', { name: 'Billed vs received' })
    await within(card).findByText(/Billed/, { selector: 'p.billing-summary' })
    expect(card.querySelector('p.billing-summary')?.textContent).toBe(
      'Billed ₹7,500.00 · Received ₹4,300.00 · Pending ₹3,500.00 · Overpaid ₹300.00',
    )
    expect(within(card).getByRole('columnheader', { name: 'Overpaid' })).toBeTruthy()
    const row = within(card).getByRole('row', { name: /08-12-2026/ })
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['08-12-2026', '5', '₹7,500.00', '₹4,300.00', '₹3,500.00', '₹300.00'])
  })

  it('shows collections for admins, labelled Collections, never profit', async () => {
    const queries: URLSearchParams[] = []
    stubFetch({
      ...billingRoute,
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/reports/collections': (url: URL) => {
        queries.push(url.searchParams)
        return jsonResponse(200, report)
      },
    })
    renderApp('/reports?view=collections')
    expect(await screen.findByRole('heading', { name: 'Collections' })).toBeTruthy()
    expect(await screen.findByText('₹1,500.00', { selector: '.collected strong' })).toBeTruthy()
    expect(screen.getByText(/This is collections, not profit/)).toBeTruthy()
    expect(screen.getByText('1 (₹200.00)')).toBeTruthy()
    expect(screen.getByText('2 (₹300.00)')).toBeTruthy()
    expect(screen.getByText('Ravi Employee')).toBeTruthy()
    expect(screen.getByText('UPI')).toBeTruthy()
    // on this tab the only place the word appears is the server's own note saying it is not profit
    const text = (screen.getByRole('tabpanel', { name: 'Collections' }).textContent ?? '').toLowerCase().replace(report.note.toLowerCase(), '')
    expect(text).not.toContain('profit')
    // default is this month, starting on the 1st
    expect(queries[0].get('date_from')).toMatch(/^\d{4}-\d{2}-01$/)
    expect(queries[0].get('date_to')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('refuses a period longer than 366 days or outside 2000-2099 without asking the server', async () => {
    const fn = stubFetch({ ...billingRoute, 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/reports/collections': jsonResponse(200, report) })
    renderApp('/reports?view=collections')
    await screen.findByRole('heading', { name: 'Collections' })
    const calls = () => fn.mock.calls.filter(([u]) => String(u).includes('collections')).length
    await screen.findByText('₹1,500.00', { selector: '.collected strong' })
    await user.click(screen.getByRole('button', { name: 'Choose dates' }))
    const before = calls()

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2025-01-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-02' } })
    await user.click(screen.getByRole('button', { name: 'Show' }))
    expect(await screen.findByText(/at most 366 days/)).toBeTruthy()

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '1999-12-31' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-02' } })
    await user.click(screen.getByRole('button', { name: 'Show' }))
    expect(await screen.findByText(/between 2000 and 2099/)).toBeTruthy()

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-10' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-02' } })
    await user.click(screen.getByRole('button', { name: 'Show' }))
    expect(await screen.findByText(/on or after the first day/)).toBeTruthy()
    expect(calls()).toBe(before)

    // exactly 366 days is allowed
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2025-01-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-01' } })
    await user.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(calls()).toBe(before + 1))
  })

  it('shows the server message when it refuses', async () => {
    stubFetch({ ...billingRoute, 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/reports/collections': jsonResponse(422, { detail: 'Choose a period of at most 366 days.' }) })
    renderApp('/reports?view=collections')
    expect(await screen.findByText('Choose a period of at most 366 days.')).toBeTruthy()
  })
})
