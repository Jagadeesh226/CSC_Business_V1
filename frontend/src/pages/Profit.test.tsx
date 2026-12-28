import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import type { CostRead, ProfitReport } from '../lib/types'

// 28 December 2026, 1 pm in India.
beforeEach(() => void vi.useFakeTimers({ now: new Date('2026-12-28T07:30:00Z'), toFake: ['Date'] }))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const day = (date: string, collected: string, profit: string) => ({
  date,
  collected,
  department_fees: '0.00',
  gross_profit: collected,
  salaries: '1000.00',
  incentives: '0.00',
  other_costs: '0.00',
  profit,
})
const internet: CostRead = {
  id: 7,
  name: 'Internet',
  kind: 'monthly',
  amount: '1000.00',
  date: null,
  from_month: '2026-10',
  until_month: null,
  created_by: { id: 1, name: 'Asha Admin' },
  created_at: '2026-12-01T10:00:00Z',
}
const report: ProfitReport = {
  date_from: '2026-12-01',
  date_to: '2026-12-28',
  counted_to: '2026-12-28',
  payment_count: 4,
  collected: '46200.00',
  department_fees: '11200.00',
  gross_profit: '35000.00',
  salaries: '27000.00',
  incentives: '0.00',
  other_costs: '903.23',
  profit: '7096.77',
  by_day: [day('2026-12-27', '0.00', '-1000.00'), day('2026-12-28', '9000.50', '8000.50')],
  by_employee: [{ user: { id: 2, name: 'Ravi Employee' }, days: 28, salary: '27000.00', incentives: '0.00' }],
  salary_missing: [],
  costs: [{ cost: internet, amount: '903.23' }],
}

/** The page with a report that can change, and what was asked and sent. */
function open(first: Partial<ProfitReport> = {}, path = '/reports') {
  const state = { report: { ...report, ...first }, asked: [] as string[], sent: [] as [string, string, unknown][] }
  const write = (url: URL, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : null
    state.sent.push([init.method ?? '', url.pathname, body])
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    return jsonResponse(201, { ...internet, date: null, from_month: null, until_month: null, ...body, id: 8 })
  }
  stubFetch({
    'GET /api/v1/auth/me': adminUser,
    'GET /api/v1/reports/profit': (url: URL) => {
      state.asked.push(`${url.searchParams.get('date_from')} ${url.searchParams.get('date_to')}`)
      return jsonResponse(200, state.report)
    },
    'POST /api/v1/costs': write,
    'PUT /api/v1/costs/7': write,
    'DELETE /api/v1/costs/7': write,
  })
  renderApp(path)
  return state
}

const statement = async () => {
  const card = await screen.findByRole('region', { name: /December 2026/ })
  return [...card.querySelectorAll('.profit-steps > div')].map((row) => [row.querySelector('dt')?.textContent, row.querySelector('.profit-amount')?.textContent])
}

describe('the profit page', () => {
  it('opens on this month and shows how the profit is worked out', async () => {
    const page = open()
    expect(await statement()).toEqual([
      ['Collected', '₹46,200'],
      ['Department fees', '−₹11,200'],
      ['Gross profit', '₹35,000'],
      ['Salaries', '−₹27,000'],
      ['Other costs', '−₹903.23'],
      ['Profit', '₹7,096.77'],
    ])
    expect(page.asked).toEqual(['2026-12-01 2026-12-28'])
    expect(screen.getByRole('button', { name: 'This month' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(screen.getByRole('region', { name: 'Salaries' })).getByText('28 days')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Other costs' })).getByText('₹1,000 a month, from October 2026')).toBeTruthy()
  })

  it('says it plainly when there is a loss, a day still to come, or a salary missing', async () => {
    open({ profit: '-500.50', other_costs: '8500.50', date_to: '2026-12-31', salary_missing: [{ user: { id: 3, name: 'Meena New' }, months: ['2026-12'] }] })
    expect((await statement()).at(-1)).toEqual(['Loss', '₹500.50'])
    expect(screen.getByText('Counted until today, 28-12-2026.')).toBeTruthy()
    expect(screen.getByText(/No salary is set for Meena New in December/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Set the salary' }).getAttribute('href')).toBe('/employees?month=2026-12')
  })

  it('changes the period with one click, and keeps it on the other tab', async () => {
    const page = open()
    await statement()
    await userEvent.click(screen.getByRole('button', { name: 'Last month' }))
    await waitFor(() => expect(page.asked.at(-1)).toBe('2026-11-01 2026-11-30'))
    await userEvent.click(screen.getByRole('button', { name: 'Choose dates' }))
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-10' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-12' } })
    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(page.asked.at(-1)).toBe('2026-12-10 2026-12-12'))
    await userEvent.click(screen.getByRole('tab', { name: 'Exports' }))
    expect(screen.queryByRole('button', { name: 'Last month' })).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: 'Profit' }))
    expect(screen.getByRole('button', { name: 'Choose dates' }).getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('2026-12-10')
  })

  it('has a column for each day that can be read with the keyboard, and the same numbers in a table', async () => {
    open()
    const chart = await screen.findByRole('group', { name: 'Profit each day' })
    const columns = within(chart).getAllByRole('button')
    expect(columns.map((c) => c.getAttribute('aria-label'))).toEqual(['Sun 27 December: loss ₹1,000', 'Mon 28 December: profit ₹8,000.50'])
    expect(columns.map((c) => c.tabIndex)).toEqual([-1, 0])
    columns[1].focus()
    await userEvent.keyboard('{ArrowLeft}')
    expect(document.activeElement).toBe(columns[0])
    expect(document.querySelector('.profitchart-tip')?.textContent).toBe('Sun 27 DecemberCollected ₹0Taken off ₹1,000Loss ₹1,000')
    const row = within(screen.getByRole('table', { name: 'Profit each day' })).getByRole('row', { name: /27-12-2026/ })
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['27-12-2026', '₹0', '₹0', '₹1,000', '₹0', '−₹1,000'])
  })
})

describe('other costs', () => {
  const box = (name: RegExp | string) => screen.getByLabelText(name)

  it('adds one that counts once, and the profit follows', async () => {
    const page = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Add cost' }))
    const dialog = screen.getByRole('dialog', { name: 'Add a cost' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add cost' }))
    expect(within(dialog).getByText('Say what it is for.')).toBeTruthy()
    expect(within(dialog).getByText(/Enter an amount/)).toBeTruthy()
    expect(page.sent).toEqual([])
    await userEvent.type(box(/What is it for/), 'Electricity')
    await userEvent.type(box(/^Amount/), '₹3,100.50')
    expect((box(/^Date/) as HTMLInputElement).value).toBe('2026-12-28')
    page.report = { ...page.report, profit: '3996.27' }
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add cost' }))
    expect(await screen.findByText('Cost added.')).toBeTruthy()
    expect(page.sent).toEqual([['POST', '/api/v1/costs', { name: 'Electricity', kind: 'once', amount: '3100.50', date: '2026-12-28' }]])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(page.asked).toHaveLength(2)
  })

  it('says when a cost counts outside the days on the screen, and takes no day to come', async () => {
    const page = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Add cost' }))
    await userEvent.type(box(/What is it for/), 'Rent')
    await userEvent.type(box(/^Amount/), '10')
    const dialog = screen.getByRole('dialog')
    fireEvent.change(box(/^Date/), { target: { value: '2026-12-29' } })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add cost' }))
    expect(within(dialog).getByText('Choose today or an earlier day.')).toBeTruthy()
    fireEvent.change(box(/^Date/), { target: { value: '2026-11-05' } })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add cost' }))
    expect(await screen.findByText('Cost added. It counts on 05-11-2026.')).toBeTruthy()
    expect(page.sent).toHaveLength(1)
  })

  it('ends a monthly cost, or removes it after asking', async () => {
    const page = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Internet' }))
    let dialog = screen.getByRole('dialog', { name: 'Edit Internet' })
    // Months before the first one cannot be the last.
    expect(within(box('Last month')).getAllByRole('option').map((o) => o.textContent)).toEqual(['It goes on', 'October 2026', 'November 2026', 'December 2026'])
    await userEvent.selectOptions(box('Last month'), '2026-11')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Cost saved.')).toBeTruthy()
    expect(page.sent).toEqual([['PUT', '/api/v1/costs/7', { name: 'Internet', kind: 'monthly', amount: '1000', from_month: '2026-10', until_month: '2026-11' }]])

    await userEvent.click(screen.getByRole('button', { name: 'Edit Internet' }))
    dialog = screen.getByRole('dialog', { name: 'Edit Internet' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    expect(page.sent).toHaveLength(1)
    expect(within(dialog).getByText(/It stops counting, also in past months/)).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Yes, remove' }))
    expect(await screen.findByText('Cost removed.')).toBeTruthy()
    expect(page.sent.at(-1)).toEqual(['DELETE', '/api/v1/costs/7', null])
  })
})
