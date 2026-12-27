import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { service } from '../test/fixtures'
import { readPollConfig } from '../lib/documentRead'
import { ELECTRICITY_BILL_CODE } from '../lib/serviceTypes'
import { PAYMENT_SITE_URL, accountText, detailText, dueText, searchPollConfig, type ElectricityBill } from '../lib/electricity'

const user = userEvent.setup({ applyAccept: false })
const slow = { ...searchPollConfig }
beforeEach(() => {
  readPollConfig.ms = 10
  readPollConfig.limitMs = 1500
  searchPollConfig.ms = 10
  searchPollConfig.limitMs = slow.limitMs
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const ACCOUNT = '60012345608'
const NO_FIELDS = { name: null, address: null, date_of_birth: null, gender: null }

function makeBill(over: Partial<ElectricityBill> = {}): ElectricityBill {
  return {
    id: 61,
    contract_account: ACCOUNT,
    name: 'ASHA SAMPLE',
    bill_no: '912345608',
    amount: '1250.50',
    bill_date: '2026-12-20',
    due_date: '2027-01-04',
    days_left: 8,
    paid_at: null,
    paid_by_name: null,
    created_by_name: 'Ravi Employee',
    created_at: '2026-12-27T06:00:00Z',
    checked_at: '2026-12-27T06:00:00Z',
    can_remove: true,
    details: [
      { key: 'contract_account', label: 'Contract account no.', kind: 'text', value: ACCOUNT },
      { key: 'name', label: 'Name', kind: 'text', value: 'ASHA SAMPLE' },
      { key: 'due_date', label: 'Due date', kind: 'date', value: '2027-01-04' },
      { key: 'bill_amount', label: 'Bill amount', kind: 'amount', value: '1250.50' },
      { key: 'division', label: 'Division', kind: 'text', value: 'Sample Division' },
    ],
    ...over,
  }
}
const listOf = (items: ElectricityBill[], over = {}) => ({ items, total: items.length, page: 1, page_size: 20, total_pages: items.length ? 1 : 0, ...over })
const readOf = (value: string | null, confidence = 0.95) => ({
  id: 9,
  status: 'done',
  document_type: 'electricity_bill',
  document_type_id: 3,
  fields: NO_FIELDS,
  bill_fields: { contract_account: value ? { value, confidence } : null },
})

/** The server: the search is still going the first time it is asked about. */
function setup(path = '/electricity-bills', extra: Record<string, unknown> = {}, bill = makeBill(), me: object = employeeUser) {
  let asked = 0
  const fn = stubFetch({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/notifications': { items: [], unread: 0, total: 0, page: 1, page_size: 1, total_pages: 0 },
    'GET /api/v1/electricity-bills': listOf([]),
    'GET /api/v1/services': [{ ...service, id: 90, name: 'Electricity Bill', code: ELECTRICITY_BILL_CODE }],
    [`GET /api/v1/electricity-bills/${bill.id}`]: bill,
    'POST /api/v1/document-reads': jsonResponse(202, { id: 9, status: 'pending' }),
    'GET /api/v1/document-reads/9': readOf(ACCOUNT),
    'POST /api/v1/electricity-bills/lookups': jsonResponse(202, { id: 5, status: 'pending', contract_account: ACCOUNT, failure_reason: null, bill: null }),
    'GET /api/v1/electricity-bills/lookups/5': () =>
      jsonResponse(200, { id: 5, status: asked++ ? 'done' : 'pending', contract_account: ACCOUNT, failure_reason: null, bill: asked > 1 ? bill : null }),
    ...extra,
  } as Parameters<typeof stubFetch>[0])
  const view = renderApp(path)
  const calls = (key: string) => fn.mock.calls.filter(([u, init]) => `${(init?.method ?? 'GET').toUpperCase()} ${new URL(String(u), 'http://localhost').pathname}` === key)
  const body = (key: string, n = 0) => JSON.parse(String((calls(key)[n][1] as RequestInit).body))
  return { ...view, fn, calls, body }
}
const LOOKUP = 'POST /api/v1/electricity-bills/lookups'
const upload = async () => {
  await user.upload(await screen.findByLabelText('Choose the photo of the bill'), new File(['x'], 'bill.pdf', { type: 'application/pdf' }))
}
const numberBox = () => screen.getByLabelText('Contract account number') as HTMLInputElement

describe('getting a bill', () => {
  it('reads the number from the photo, searches by itself and shows every detail', async () => {
    const { calls, body } = setup()
    await upload()
    const card = await screen.findByRole('article', { name: 'Bill of ASHA SAMPLE' })
    expect((calls('POST /api/v1/document-reads')[0][1] as RequestInit).body).toBeInstanceOf(FormData)
    expect(((calls('POST /api/v1/document-reads')[0][1] as RequestInit).body as FormData).get('document_type')).toBe('electricity_bill')
    expect(numberBox().value).toBe(ACCOUNT)
    expect(calls(LOOKUP)).toHaveLength(1)
    expect(body(LOOKUP)).toEqual({ contract_account: ACCOUNT })
    expect(within(card).getByText('Due in 8 days')).toBeTruthy()
    expect(within(card).getAllByText('₹1,250.50')).toHaveLength(2)
    expect(within(card).getByText('04-01-2027')).toBeTruthy()
    expect(within(card).getByText('Sample Division')).toBeTruthy()
    expect(screen.getByText('Check that the name is the one on the bill.')).toBeTruthy()
    // The list is asked for again: the new bill is in it.
    await waitFor(() => expect(calls('GET /api/v1/electricity-bills').length).toBeGreaterThan(1))
  })

  it.each([
    ['read poorly', readOf(ACCOUNT, 0.6), ACCOUNT, /Check this number/],
    ['not starting with 600', readOf('12345678901', 0.95), '12345678901', /Check this number/],
    ['not found', readOf(null), '', /could not be read/],
  ])('waits for the person when the number was %s', async (_name, read, shown, message) => {
    const { calls } = setup('/electricity-bills', { 'GET /api/v1/document-reads/9': read })
    await upload()
    expect(await screen.findByText(message)).toBeTruthy()
    expect(numberBox().value).toBe(shown)
    expect(document.activeElement).toBe(numberBox())
    expect(calls(LOOKUP)).toHaveLength(0)
  })

  it('takes a typed number, with digits only, and refuses a short one', async () => {
    const { calls, body } = setup()
    await screen.findByLabelText('Contract account number')
    await user.type(numberBox(), '600 123a')
    expect(numberBox().value).toBe('600123')
    await user.click(screen.getByRole('button', { name: 'Get the bill' }))
    expect(screen.getByRole('alert').textContent).toMatch(/11 digits/)
    expect(calls(LOOKUP)).toHaveLength(0)
    await user.type(numberBox(), '456089999')
    await user.click(screen.getByRole('button', { name: 'Get the bill' }))
    await screen.findByRole('article')
    expect(body(LOOKUP)).toEqual({ contract_account: ACCOUNT })
    expect(screen.queryByText(/Check that the name/)).toBeNull()
  })

  it('says why there is no bill, and can be tried again', async () => {
    const reason = 'The electricity site does not know this contract account number.'
    const { calls } = setup('/electricity-bills', {
      'GET /api/v1/electricity-bills/lookups/5': { id: 5, status: 'failed', contract_account: ACCOUNT, failure_reason: reason, bill: null },
    })
    await upload()
    expect((await screen.findByText(reason)).closest('[role=alert]')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Get the bill' }))
    await waitFor(() => expect(calls(LOOKUP)).toHaveLength(2))
  })

  it('says so when the site is slow', async () => {
    searchPollConfig.limitMs = 30
    setup('/electricity-bills', {
      'GET /api/v1/electricity-bills/lookups/5': { id: 5, status: 'pending', contract_account: ACCOUNT, failure_reason: null, bill: null },
    })
    await upload()
    expect(await screen.findByText(/site is slow/)).toBeTruthy()
  })
})

describe('a bill', () => {
  it('is marked as paid, and not paid again', async () => {
    let now = makeBill()
    const { body } = setup('/electricity-bills/61', {
      'GET /api/v1/electricity-bills/61': () => jsonResponse(200, now),
      'PATCH /api/v1/electricity-bills/61': (_u: URL, init: RequestInit) => {
        now = JSON.parse(String(init.body)).paid ? makeBill({ paid_at: '2026-12-27T07:00:00Z', paid_by_name: 'Ravi Employee' }) : makeBill()
        return jsonResponse(200, now)
      },
    })
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('ASHA SAMPLE')
    await user.click(screen.getByRole('button', { name: 'Mark as paid' }))
    expect(await screen.findByText('27-12-2026 12:30 by Ravi Employee')).toBeTruthy()
    expect(screen.getByText('Paid')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Open the payment site' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Not paid yet' }))
    expect(await screen.findByRole('button', { name: 'Mark as paid' })).toBeTruthy()
    expect([body('PATCH /api/v1/electricity-bills/61', 0), body('PATCH /api/v1/electricity-bills/61', 1)]).toEqual([{ paid: true }, { paid: false }])
  })

  it('opens the payment site with the number copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    setup('/electricity-bills/61')
    const link = await screen.findByRole('link', { name: 'Open the payment site' })
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([PAYMENT_SITE_URL, '_blank', 'noopener noreferrer'])
    link.addEventListener('click', (e) => e.preventDefault())
    await user.click(link)
    expect(await screen.findByText(`${ACCOUNT} copied. Paste it on the site.`)).toBeTruthy()
  })

  it('is removed only after a question', async () => {
    const { calls, router } = setup('/electricity-bills/61', { 'DELETE /api/v1/electricity-bills/61': () => new Response(null, { status: 204 }) })
    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(calls('DELETE /api/v1/electricity-bills/61')).toHaveLength(0)
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/electricity-bills'))
    expect(calls('DELETE /api/v1/electricity-bills/61')).toHaveLength(1)
  })

  it('has no Remove for someone who did not add it', async () => {
    setup('/electricity-bills/61', {}, makeBill({ can_remove: false }))
    await screen.findByRole('button', { name: 'Mark as paid' })
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
  })

  it('is checked on the site again, and opens the next bill of the same number', async () => {
    const next = makeBill({ id: 62, amount: '99.00' })
    const { router } = setup('/electricity-bills/61', {
      'GET /api/v1/electricity-bills/lookups/5': { id: 5, status: 'done', contract_account: ACCOUNT, failure_reason: null, bill: next },
      'GET /api/v1/electricity-bills/62': next,
    })
    await user.click(await screen.findByRole('button', { name: 'Check the site again' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/electricity-bills/62'))
  })
})

describe('the list', () => {
  it('shows the bills to pay first, by tab and search, and who added them to admins', async () => {
    const { calls } = setup('/electricity-bills', { 'GET /api/v1/electricity-bills': listOf([makeBill({ days_left: 3 })]) }, makeBill(), adminUser)
    const row = (await screen.findByRole('link', { name: 'ASHA SAMPLE' })).closest('tr') as HTMLElement
    expect(within(row).getByText('Due in 3 days')).toBeTruthy()
    expect(within(row).getByText('Ravi Employee')).toBeTruthy()
    const asked = () => new URL(String(calls('GET /api/v1/electricity-bills').at(-1)![0]), 'http://localhost').searchParams
    expect(asked().get('state')).toBe('to_pay')
    await user.click(screen.getByRole('tab', { name: 'All' }))
    await waitFor(() => expect(asked().get('state')).toBe('all'))
    await user.type(screen.getByLabelText('Search bills'), 'asha')
    await waitFor(() => expect(asked().get('search')).toBe('asha'))
    expect(asked().get('state')).toBe('all')
  })

  it('does not show employees who added a bill', async () => {
    setup('/electricity-bills', { 'GET /api/v1/electricity-bills': listOf([makeBill()]) })
    await screen.findByRole('link', { name: 'ASHA SAMPLE' })
    expect(screen.queryByRole('columnheader', { name: 'Added by' })).toBeNull()
  })

  it('starts a job with this service chosen, while the service is there', async () => {
    setup()
    expect((await screen.findByRole('link', { name: 'New Electricity Bill job' })).getAttribute('href')).toBe('/jobs/new?service_id=90')
    cleanup()
    setup('/electricity-bills', { 'GET /api/v1/services': [service] })
    await screen.findByText('No bills to pay.')
    expect(screen.queryByRole('link', { name: 'New Electricity Bill job' })).toBeNull()
  })

  it('downloads the open tab as Excel', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { calls } = setup('/electricity-bills?state=all', {
      'GET /api/v1/reports/electricity-bills.xlsx': () =>
        new Response('x', { status: 200, headers: { 'Content-Disposition': 'attachment; filename="electricity-bills-20261227.xlsx"' } }),
    })
    await user.click(await screen.findByRole('button', { name: 'Download Excel' }))
    expect(await screen.findByText('electricity-bills-20261227.xlsx was downloaded.')).toBeTruthy()
    expect(click).toHaveBeenCalledTimes(1)
    click.mockRestore()
    expect(String(calls('GET /api/v1/reports/electricity-bills.xlsx')[0][0])).toContain('state=all')
  })
})

describe('words', () => {
  it('says when a bill is due', () => {
    const at = (days_left: number | null, paid_at: string | null = null) => Object.values(dueText({ days_left, paid_at }))
    expect(at(11)).toEqual(['Due in 11 days', 'neutral'])
    expect(at(10)).toEqual(['Due in 10 days', 'warning'])
    expect(at(5)).toEqual(['Due in 5 days', 'danger'])
    expect(at(1)).toEqual(['Due tomorrow', 'danger'])
    expect(at(0)).toEqual(['Due today', 'danger'])
    expect(at(-1)).toEqual(['Overdue by 1 day', 'danger'])
    expect(at(-9)).toEqual(['Overdue by 9 days', 'danger'])
    expect(at(null)).toEqual(['No due date', 'neutral'])
    expect(at(-9, '2026-12-27T07:00:00Z')).toEqual(['Paid', 'success'])
  })
  it('keeps digits only, and writes money and dates as everywhere', () => {
    expect(accountText('CA 6001-2345 678999')).toBe('60012345678')
    expect(detailText({ key: 'x', label: 'X', kind: 'text', value: '2027-01-04' })).toBe('2027-01-04')
  })
})
