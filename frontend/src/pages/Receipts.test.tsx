import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { page } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'

const user = userEvent.setup({ applyAccept: false })

const item = {
  id: 61,
  receipt_number: 'RCP-2026-000001',
  status: 'issued',
  issued_at: '2026-11-28T06:00:00Z',
  job_id: 21,
  job_number: 'J-0021',
  customer_id: 7,
  customer_name: 'Ravi Kumar',
  amount: '400.00',
  method: 'upi',
  service_name: 'RC renewal',
  balance_after: '600.00',
}
const cancelledItem = { ...item, id: 62, receipt_number: 'RCP-2026-000002', status: 'cancelled' }

const detail = (over: Record<string, unknown> = {}) => ({
  id: 61,
  receipt_number: 'RCP-2026-000001',
  status: 'issued',
  payment_id: 51,
  job_id: 21,
  customer_id: 7,
  issued_at: '2026-11-28T06:00:00Z',
  issued_by: { id: 2, name: 'Ravi Employee' },
  cancelled_at: null,
  cancel_reason: null,
  print_count: 0,
  amount_in_words: 'Rupees Four Hundred Only',
  snapshot: {
    customer: { id: 7, name: 'Ravi Kumar', phone: '9876543210' },
    job: { id: 21, job_number: 'J-0021', title: 'RC renewal', service_name: 'RC renewal' },
    fees: [{ fee_type: 'expense', label: 'Expense', description: 'Service charge', amount: '1000.00' }],
    fees_total: '1000.00',
    paid_before: '0.00',
    amount: '400.00',
    balance_after: '600.00',
    method: 'upi',
    reference_number: 'UTR123',
    received_by: 'Ravi Employee',
  },
  ...over,
})

beforeEach(() => {
  debounceConfig.ms = 5
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

describe('receipts list', () => {
  it('opens the receipt when the row is clicked anywhere', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/receipts': page([item]) })
    const { router } = renderApp('/receipts')
    const row = await screen.findByRole('row', { name: /RCP-2026-000001/ })
    await user.click(within(row).getByText('Ravi Kumar'))
    expect(router.state.location.pathname).toBe('/receipts/61')
  })

  it('sends filters and paging, keeps them in the URL, and shows cancelled receipts', async () => {
    const queries: URLSearchParams[] = []
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/receipts': (url: URL) => {
        queries.push(url.searchParams)
        return jsonResponse(200, page([item, cancelledItem], { total: 45, total_pages: 3 }))
      },
    })
    const { router } = renderApp('/receipts')
    const row = await screen.findByRole('row', { name: /RCP-2026-000002/ })
    expect(within(row).getByText('Cancelled')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'RCP-2026-000001' }).getAttribute('href')).toBe('/receipts/61')
    expect(screen.getAllByText('Ravi Kumar').length).toBe(2)
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Service', 'Customer', 'Amount', 'Balance', 'Type', 'Status'])
    // Service, balance and type are what the list is about; receipt number, date and job number are small.
    const first = screen.getByRole('row', { name: /RCP-2026-000001/ })
    const cells = within(first).getAllByRole('cell').map((c) => c.textContent)
    expect(cells[0]).toContain('RC renewal')
    expect(cells[0]).toContain('RCP-2026-000001')
    expect(cells[0]).toContain('Job J-0021')
    expect(cells[3]).toBe('₹600.00')
    expect(cells[4]).toBe('UPI')

    expect([...(screen.getByLabelText('Type') as HTMLSelectElement).options].map((o) => o.text).slice(1)).toEqual(['Cash', 'UPI', 'Card'])
    await user.selectOptions(screen.getByLabelText('Type'), 'upi')
    await user.selectOptions(screen.getByLabelText('Status'), 'cancelled')
    await user.type(screen.getByLabelText('Issued from'), '2026-11-01')
    await user.type(screen.getByLabelText('Issued to'), '2026-11-30')
    await user.type(screen.getByLabelText('Search receipts'), 'RCP-2026')
    await waitFor(() => {
      const last = queries[queries.length - 1]
      expect(last.get('method')).toBe('upi')
      expect(last.get('status')).toBe('cancelled')
      expect(last.get('date_from')).toBe('2026-11-01')
      expect(last.get('date_to')).toBe('2026-11-30')
      expect(last.get('search')).toBe('RCP-2026')
    })
    expect(router.state.location.search).not.toContain('RCP-2026')
    expect(new URLSearchParams(router.state.location.search).get('method')).toBe('upi')

    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(queries[queries.length - 1].get('page')).toBe('2'))
  })

  it('ignores unknown method and status values in the URL', async () => {
    const queries: URLSearchParams[] = []
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/receipts': (url: URL) => {
        queries.push(url.searchParams)
        return jsonResponse(200, page([]))
      },
    })
    renderApp('/receipts?method=bitcoin&status=weird')
    await screen.findByText('Receipts are created when a payment is recorded on a job.')
    expect(queries[0].get('method')).toBeNull()
    expect(queries[0].get('status')).toBeNull()
  })

  it('still shows the type of a payment saved before, when more types were possible', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/receipts': page([{ ...item, method: 'bank_transfer' }]) })
    renderApp('/receipts')
    expect(await screen.findByRole('cell', { name: 'Bank transfer' })).toBeTruthy()
  })

  it('does not search when the date range is backwards', async () => {
    const queries: URLSearchParams[] = []
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/receipts': (url: URL) => {
        queries.push(url.searchParams)
        return jsonResponse(200, page([]))
      },
    })
    renderApp('/receipts?date_from=2026-11-30&date_to=2026-11-01')
    expect(await screen.findByText(/"from" date must be on or before/)).toBeTruthy()
    expect(queries.length).toBe(0)
  })
})

describe('payments by the person who issued them', () => {
  const gone = { ...employeeUser, id: 3, name: 'Meena Left', email: 'meena@example.com', is_active: false }
  const byRavi = { ...item, issued_by: { id: 2, name: 'Ravi Employee' } }
  const byAdmin = { ...item, id: 63, receipt_number: 'RCP-2026-000003', issued_by: { id: 1, name: 'Asha Admin' } }

  function setup(me: object) {
    const queries: URLSearchParams[] = []
    const fn = stubFetch({
      'GET /api/v1/auth/me': me,
      'GET /api/v1/users': page([adminUser, employeeUser, gone]),
      'GET /api/v1/receipts': (url: URL) => {
        queries.push(url.searchParams)
        const who = url.searchParams.get('issued_by')
        return jsonResponse(200, page([byAdmin, byRavi].filter((r) => !who || String(r.issued_by.id) === who)))
      },
    })
    const asked = (path: string) => fn.mock.calls.some(([u]) => String(u).includes(path))
    return { last: () => queries[queries.length - 1], asked }
  }

  it('an admin picks an employee and sees only what that employee issued', async () => {
    const { last } = setup(adminUser)
    const { router } = renderApp('/receipts?page=2')
    const ravis = await screen.findByRole('row', { name: /RCP-2026-000001/ })
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Service', 'Customer', 'Amount', 'Balance', 'Type', 'Issued by', 'Status'])
    expect(within(ravis).getAllByRole('cell')[5].textContent).toBe('Ravi Employee')
    expect(within(screen.getByRole('row', { name: /RCP-2026-000003/ })).getAllByRole('cell')[5].textContent).toBe('Asha Admin')
    expect(last().get('issued_by')).toBeNull()

    // Everyone can be picked, people who left too: their payments are still there.
    const issuedBy = screen.getByLabelText('Issued by')
    await waitFor(() => expect(within(issuedBy).getAllByRole('option').map((o) => o.textContent)).toEqual(['Anyone', 'Asha Admin', 'Ravi Employee', 'Meena Left (inactive)']))
    await user.selectOptions(issuedBy, 'Ravi Employee')
    await waitFor(() => expect(screen.queryByRole('row', { name: /RCP-2026-000003/ })).toBeNull())
    expect(screen.getByRole('row', { name: /RCP-2026-000001/ })).toBeTruthy()
    expect(last().get('issued_by')).toBe('2')
    // A new choice starts at the first page, and stays when the page is opened again.
    expect(last().get('page')).toBe('1')
    expect(router.state.location.search).toBe('?issued_by=2')

    // Together with the other filters.
    await user.selectOptions(screen.getByLabelText('Type'), 'upi')
    await waitFor(() => expect(last().get('method')).toBe('upi'))
    expect(last().get('issued_by')).toBe('2')

    await user.selectOptions(issuedBy, 'Meena Left (inactive)')
    expect(await screen.findByText('No receipts match these filters.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByRole('row', { name: /RCP-2026-000003/ })).toBeTruthy()
    expect(last().get('issued_by')).toBeNull()
    expect((issuedBy as HTMLSelectElement).value).toBe('')
  })

  it('an odd value in the address is ignored, and an unknown person still shows as chosen', async () => {
    const { last } = setup(adminUser)
    const { unmount } = renderApp('/receipts?issued_by=ravi')
    await screen.findByRole('row', { name: /RCP-2026-000001/ })
    expect(last().get('issued_by')).toBeNull()
    unmount()

    renderApp('/receipts?issued_by=99')
    expect(await screen.findByText('No receipts match these filters.')).toBeTruthy()
    expect(last().get('issued_by')).toBe('99')
    const issuedBy = screen.getByLabelText('Issued by') as HTMLSelectElement
    expect(issuedBy.selectedOptions[0].textContent).toBe('User 99')
  })

  it('an employee has neither the choice nor the column', async () => {
    const { last, asked } = setup(employeeUser)
    renderApp('/receipts?issued_by=1')
    await screen.findByRole('row', { name: /RCP-2026-000001/ })
    expect(screen.queryByLabelText('Issued by')).toBeNull()
    expect(screen.queryByRole('columnheader', { name: 'Issued by' })).toBeNull()
    expect(last().get('issued_by')).toBeNull()
    expect(asked('/api/v1/users')).toBe(false)
  })
})

describe('receipt detail and printing', () => {
  let revoked: string[]
  beforeEach(() => {
    revoked = []
    let n = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => `blob:fake-${++n}`), revokeObjectURL: vi.fn((u: string) => revoked.push(u)) }))
  })

  it('shows the snapshot, links to job and customer, and does not print on load', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/receipts/61': detail() })
    renderApp('/receipts/61')
    expect(await screen.findByRole('heading', { name: 'Receipt RCP-2026-000001' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Ravi Kumar' }).getAttribute('href')).toBe('/customers/7')
    expect(screen.getByRole('link', { name: 'J-0021' }).getAttribute('href')).toBe('/jobs/21')
    expect(screen.getByText('Rupees Four Hundred Only')).toBeTruthy()
    expect(screen.getByText('₹600.00')).toBeTruthy()
    expect(screen.getByText('UTR123')).toBeTruthy()
    expect(fn.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'POST')).toBe(false)
  })

  it('labels new receipt fees from the snapshot label and old ones readably', async () => {
    const base = detail()
    const fees = [
      { fee_type: 'expense', label: 'Expense', description: 'Typing', amount: '100.00' },
      { fee_type: 'department', label: 'Department', description: 'Stamp', amount: '50.00' },
      { fee_type: 'service', description: 'Old service', amount: '200.00' },
      { fee_type: 'third_party', description: 'Old courier', amount: '30.00' },
      { fee_type: 'department', description: 'Old govt', amount: '20.00' },
    ]
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/receipts/61': detail({ snapshot: { ...base.snapshot, fees } }) })
    renderApp('/receipts/61')
    const row = async (d: string) => (await screen.findByText(d)).closest('tr') as HTMLElement
    expect(within(await row('Typing')).getByText('Expense')).toBeTruthy()
    expect(within(await row('Stamp')).getByText('Department')).toBeTruthy()
    expect(within(await row('Old service')).getByText('Service charge')).toBeTruthy()
    expect(within(await row('Old courier')).getByText('Third-party fee')).toBeTruthy()
    expect(within(await row('Old govt')).getByText('Department')).toBeTruthy()
  })

  it('prints only on click, posts to the print URL, and revokes the object URL', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/receipts/61': detail(),
      'POST /api/v1/receipts/61/print': () => new Response('%PDF-1.4', { status: 200, headers: { 'Content-Type': 'application/pdf' } }),
    })
    const { unmount } = renderApp('/receipts/61')
    await user.click(await screen.findByRole('button', { name: /Print receipt/ }))
    expect(await screen.findByTitle('Receipt RCP-2026-000001 PDF')).toBeTruthy()
    const prints = fn.mock.calls.filter(([u]) => String(u).endsWith('/receipts/61/print'))
    expect(prints.length).toBe(1)
    expect((prints[0][1] as RequestInit).method).toBe('POST')
    expect(((prints[0][1] as RequestInit).headers as Record<string, string>)['X-CSRF-Token']).toBe('tok')

    await user.click(screen.getByRole('button', { name: /Print another copy/ }))
    await waitFor(() => expect(revoked).toContain('blob:fake-1'))
    unmount()
    expect(revoked).toContain('blob:fake-2')
  })

  it('says a receipt printed before will print as a duplicate', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/receipts/61': detail({ print_count: 2 }) })
    renderApp('/receipts/61')
    expect(await screen.findByText(/next print will say DUPLICATE COPY/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Print another copy/ })).toBeTruthy()
  })

  it('refreshes the receipt after printing and calls the first print the original', async () => {
    let gets = 0
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/receipts/61': () => jsonResponse(200, detail({ print_count: gets++ > 0 ? 1 : 0 })),
      'POST /api/v1/receipts/61/print': () => new Response('%PDF', { status: 200 }),
    })
    renderApp('/receipts/61')
    await user.click(await screen.findByRole('button', { name: /Print receipt/ }))
    expect(await screen.findByText('Original receipt ready to print.')).toBeTruthy()
    await waitFor(() => expect(gets).toBeGreaterThan(1))
  })

  it('aborts a print in flight when leaving, and keeps no object URL', async () => {
    let signal: AbortSignal | null | undefined
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/receipts/61': detail(),
      'POST /api/v1/receipts/61/print': (_u: URL, init: RequestInit) => {
        signal = init.signal
        return new Promise<Response>(() => {})
      },
    })
    const { unmount } = renderApp('/receipts/61')
    await user.click(await screen.findByRole('button', { name: /Print receipt/ }))
    await waitFor(() => expect(signal).toBeTruthy())
    unmount()
    expect(signal?.aborted).toBe(true)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('shows CANCELLED clearly with the reason', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/receipts/61': detail({ status: 'cancelled', cancelled_at: '2026-11-29T06:00:00Z', cancel_reason: 'Wrong amount' }),
    })
    renderApp('/receipts/61')
    expect(await screen.findByText('CANCELLED')).toBeTruthy()
    expect(screen.getByText(/Reason: Wrong amount/)).toBeTruthy()
  })

  it('shows a not-found page on 404', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/receipts/61': jsonResponse(404, { detail: 'Receipt not found.' }) })
    renderApp('/receipts/61')
    expect(await screen.findByRole('heading', { name: 'Receipt not found' })).toBeTruthy()
  })

  it('shows a print error from the server', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/receipts/61': detail(),
      'POST /api/v1/receipts/61/print': jsonResponse(404, { detail: 'Receipt not found.' }),
    })
    renderApp('/receipts/61')
    await user.click(await screen.findByRole('button', { name: /Print receipt/ }))
    expect(await screen.findByText('Receipt not found.')).toBeTruthy()
  })
})

describe('customer receipts tab', () => {
  it('links receipt numbers to the receipt page', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers/7': { id: 7, name: 'Ravi Kumar', phone: '9876543210', email: null, address: null, notes: null, created_at: '2026-11-01T00:00:00Z' },
      'GET /api/v1/receipts': page([item, cancelledItem]),
    })
    renderApp('/customers/7?tab=receipts')
    const link = await screen.findByRole('link', { name: 'RCP-2026-000001' })
    expect(link.getAttribute('href')).toBe('/receipts/61')
    expect(screen.getByRole('link', { name: 'RCP-2026-000002' }).getAttribute('href')).toBe('/receipts/62')
  })
})
