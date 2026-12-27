import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { EARNED, NOW, makeBonusState, makeOverview, makePay, makePayState, makePerformance, makeStatus, makeTargets } from '../test/performance'

const user = userEvent.setup()

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const reached = makeBonusState({ status: 'due', jobs_to_go: 0, calculated_amount: '500.00' })
const earned = makePayState({ bonus: '500.00', total: '15500.00', bonus_items: EARNED })
const asha = makeStatus({ completed: 512, bonus: reached, pay: earned })
const ravi = makeStatus({
  user: { id: 3, name: 'Ravi Naik' }, completed_today: 0, completed: 87, place: 2, gold_stars: 0, is_active: false,
  last_finished_at: '2026-12-19T08:15:00Z', pending: 7, overdue: 0, follow_ups_due: 3, bonus: makeBonusState({ jobs_to_go: 413 }),
  pay: makePayState({ salary: null, total: '0.00' }),
})

/** What the address asked for, and the JSON body of each write. */
function setup(routes: Record<string, unknown>, me: object = adminUser) {
  const sent: [string, unknown][] = []
  const fn = stubFetch({ 'GET /api/v1/auth/me': me, ...(routes as Record<string, object>) })
  const calls = () => fn.mock.calls.map(([u, init]) => ({ url: new URL(String(u), 'http://localhost'), method: init?.method ?? 'GET' }))
  return { sent, calls, asked: (path: string) => calls().filter((c) => c.url.pathname === path).map((c) => Object.fromEntries(c.url.searchParams)) }
}
const body = (init: RequestInit) => JSON.parse(String(init.body)) as unknown
const department = (id: number, name: string) => ({ id, name, code: name.toUpperCase(), description: null, is_active: true, sort_order: id, tab: 'departments' })
const departments = [department(4, 'Police'), department(5, 'Health'), department(6, 'Transport')]
const parts = (dialog: HTMLElement) => within(within(dialog).getByRole('list', { name: 'How the additional incentive is worked out' })).getAllByRole('listitem').map((l) => l.textContent)

describe('employees (admin)', () => {
  it('shows what everyone finished today and this month, what is pending, and what to pay', async () => {
    setup({ 'GET /api/v1/performance/employees': makeOverview([ravi, asha]) })
    renderApp('/employees')
    const table = await screen.findByRole('table', { name: 'Employees in December 2026' })
    const cells = (name: RegExp) => within(within(table).getByRole('row', { name })).getAllByRole('cell').map((c) => c.textContent)
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Employee', 'Today', 'December', 'Pending', 'Overdue', 'Follow-ups due', 'Last finished', 'Salary', 'Additional incentive', 'To pay',
    ])
    expect(cells(/Asha Rao/)).toEqual(['13 of 20', '512 of 500', '4', '1', '2', '13:45', '₹15,000 (change the salary of Asha Rao)', '₹500 so far', '₹15,500Pay Asha Rao'])
    expect(cells(/Ravi Naik/)).toEqual(['0 of 20', '87 of 500', '7', '0', '3', '19-12-2026', 'Set salary of Ravi Naik', '-', 'Pay Ravi Naik'])
    // The most completed jobs first, whatever the order they came in.
    const names = within(table).getAllByRole('rowheader')
    expect(names[0].textContent).toContain('Asha Rao')
    expect(within(names[0]).getByText('1st place, gold star')).toBeTruthy()
    expect(within(names[1]).getByText('Not active')).toBeTruthy()
    expect(within(names[1]).getByRole('link', { name: 'Ravi Naik' }).getAttribute('href')).toBe('/employees/3')
    expect(document.querySelector('.performance-line')?.textContent).toBe(
      '13 jobs completed today, 599 jobs in December. Target: 20 jobs a day, 500 a month.',
    )
    expect(document.querySelector('.pay-total')?.textContent).toBe('December: ₹15,500 to pay, ₹0 paid.')
  })

  it('looks back at a month: only what belongs to that month is shown', async () => {
    const past = { completed_today: null }
    const { asked } = setup({
      'GET /api/v1/performance/employees': (url: URL) =>
        jsonResponse(200, url.searchParams.get('month') === '2026-11'
          ? makeOverview([{ ...asha, ...past, pay: makePayState({ paid: makePay({ month: '2026-11' }) }) }, { ...ravi, ...past }], { month: '2026-11', days_left: null })
          : makeOverview([asha, ravi])),
    })
    const { router } = renderApp('/employees')
    await screen.findByRole('table')
    await user.selectOptions(screen.getByLabelText('Month'), 'November 2026')
    const table = await screen.findByRole('table', { name: 'Employees in November 2026' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Employee', 'November', 'Last finished', 'Salary', 'Additional incentive', 'To pay'])
    expect(within(table).getByText('Paid ₹15,750')).toBeTruthy()
    expect(within(table).queryByRole('button', { name: 'Pay Asha Rao' })).toBeNull()
    expect(within(table).queryByText(/so far/)).toBeNull()
    expect(within(table).getByRole('link', { name: 'Asha Rao' }).getAttribute('href')).toBe('/employees/2?month=2026-11')
    expect(router.state.location.search).toBe('?month=2026-11')
    expect(asked('/api/v1/performance/employees')).toEqual([{}, { month: '2026-11' }])
    // Back to the running month: nothing in the address.
    await user.selectOptions(screen.getByLabelText('Month'), 'December 2026')
    await waitFor(() => expect(router.state.location.search).toBe(''))
  })

  it('has a clear start: no employees yet, and no amounts', async () => {
    setup({
      'GET /api/v1/performance/employees': makeOverview([], { targets: makeTargets({ job_amounts: [] }) }),
      'GET /api/v1/service-categories': departments,
      'GET /api/v1/performance/targets': { this_month: makeTargets({ job_amounts: [] }), next_month: null, updated_by: null, updated_at: null },
    })
    renderApp('/employees')
    expect((await screen.findByRole('link', { name: 'Users' })).getAttribute('href')).toBe('/users')
    await user.click(screen.getByRole('button', { name: 'Set the amounts' }))
    expect(await screen.findByRole('dialog', { name: 'Targets and additional incentive' })).toBeTruthy()
  })

  it('is for admins only', async () => {
    setup({}, employeeUser)
    renderApp('/employees')
    expect(await screen.findByRole('heading', { name: 'Admins only' })).toBeTruthy()
    expect(within(screen.getByRole('navigation', { name: 'Main' })).queryByRole('link', { name: 'Employees' })).toBeNull()
  })
})

describe('salary', () => {
  it('is entered in the row, from the month shown on', async () => {
    let salary: string | null = null
    const put: unknown[] = []
    setup({
      'GET /api/v1/performance/employees': () => jsonResponse(200, makeOverview([{ ...ravi, pay: makePayState({ salary, total: salary ?? '0.00' }) }])),
      'PUT /api/v1/performance/employees/3/salary': (_: URL, init: RequestInit) => {
        put.push(body(init))
        salary = '14000.00'
        return jsonResponse(200, makePayState({ salary, total: salary }))
      },
    })
    const { router } = renderApp('/employees')
    await user.click(await screen.findByRole('button', { name: 'Set salary of Ravi Naik' }))
    const dialog = screen.getByRole('dialog', { name: 'Salary of Ravi Naik' })
    expect(within(dialog).getByText('From December 2026 on, until you change it.')).toBeTruthy()
    const amount = within(dialog).getByLabelText(/Monthly salary/)
    await user.type(amount, 'lots{Enter}')
    expect(within(dialog).getByText('Enter an amount in rupees, for example 2000.')).toBeTruthy()
    expect(put).toEqual([])
    await user.clear(amount)
    await user.type(amount, '₹14,000{Enter}')
    expect(await screen.findByText('Salary of Ravi Naik saved.')).toBeTruthy()
    expect(put).toEqual([{ month: '2026-12', amount: '14000' }])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: '₹14,000 (change the salary of Ravi Naik)' })).toBeTruthy()
    // The button in the row did not open the row.
    expect(router.state.location.pathname).toBe('/employees')
  })
})

describe('paying at the end of the month', () => {
  const detail = makePerformance({
    completed: 512, bonus: reached, pay: earned,
    admin: { collected: '48350.00', repeated_jobs: 2, jobs_without_fees: 3 },
  })
  const list = { 'GET /api/v1/performance/employees': makeOverview([asha, ravi]) }

  it('opens from the button in the row, adds everything up, and records it with the words', async () => {
    const posted: unknown[] = []
    const { asked } = setup({
      ...list,
      'GET /api/v1/performance/employees/2': detail,
      'POST /api/v1/performance/employees/2/pay': (_: URL, init: RequestInit) => {
        posted.push(body(init))
        return jsonResponse(201, makePay())
      },
    })
    const { router } = renderApp('/employees')
    await user.click(await screen.findByRole('button', { name: 'Pay Asha Rao' }))
    expect(router.state.location.pathname).toBe('/employees')
    const dialog = await screen.findByRole('dialog', { name: 'Asha Rao, December 2026' })
    const extra = await within(dialog).findByLabelText('Extra money')
    const lines = () => [...dialog.querySelectorAll('.slip-line')].map((l) => l.textContent)
    expect(lines()).toEqual(['Salary₹15,000Change the salary', 'To pay₹15,500'])
    expect((within(dialog).getByLabelText('Additional incentive') as HTMLInputElement).value).toBe('500')
    expect(within(dialog).getByText('512 of 500 jobs: target reached')).toBeTruthy()
    // How it was worked out, and which department was left out.
    expect(parts(dialog)).toEqual(['Police, 80 jobs × ₹5₹400', 'Health, 40 jobs × ₹2.50₹100', 'Transport, 12 jobs: no amount set₹0'])
    expect(within(dialog).getByRole('link', { name: '3 jobs without a fee' }).getAttribute('href')).toBe('/employees/2?month=2026-12&check=no_fees#counted-heading')
    expect(within(dialog).getByRole('link', { name: '2 jobs for the same customer and service more than once' })).toBeTruthy()
    expect(within(dialog).getByText('December is not over yet.')).toBeTruthy()
    expect(dialog.textContent).toContain('Of the employees, only Asha Rao sees it.')

    await user.type(extra, 'some')
    await user.click(within(dialog).getByRole('button', { name: 'Mark ₹15,500 as paid' }))
    expect(within(dialog).getByText('Enter an amount in rupees, for example 2000.')).toBeTruthy()
    expect(posted).toEqual([])
    await user.clear(extra)
    await user.type(extra, '250.50')
    expect(lines().at(-1)).toBe('To pay₹15,750.50')
    await user.type(within(dialog).getByLabelText(/Compliment/), ' Very kind. ')
    // Tab fills in the suggested words; the overdue job is what stands out.
    await user.click(within(dialog).getByLabelText(/Improvement needed/))
    await user.keyboard('{Tab}')
    await user.click(within(dialog).getByRole('button', { name: 'Mark ₹15,750.50 as paid' }))
    expect(await screen.findByText('₹15,750 for December 2026 saved as paid to Asha Rao.')).toBeTruthy()
    expect(posted).toEqual([{ month: '2026-12', extra: '250.50', compliment: 'Very kind.', improvement: 'Finish the overdue jobs first.', total: '15750.50' }])
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(asked('/api/v1/performance/employees').length).toBe(2))
  })

  it('stays open when the server says no, with the words still there', async () => {
    setup({
      ...list,
      'GET /api/v1/performance/employees/2': detail,
      'POST /api/v1/performance/employees/2/pay': jsonResponse(409, { detail: 'The amount changed to ₹15,000 in the meantime. Check it again.' }),
    })
    renderApp('/employees')
    await user.click(await screen.findByRole('button', { name: 'Pay Asha Rao' }))
    const words = (await screen.findByLabelText(/Compliment/)) as HTMLTextAreaElement
    await user.type(words, 'Thank you.')
    await user.click(screen.getByRole('button', { name: 'Mark ₹15,500 as paid' }))
    expect(await screen.findByText('The amount changed to ₹15,000 in the meantime. Check it again.')).toBeTruthy()
    expect(words.value).toBe('Thank you.')
  })

  it('lets the admin change the amount that was worked out, and go back to it', async () => {
    const posted: unknown[] = []
    setup({
      ...list,
      'GET /api/v1/performance/employees/2': detail,
      'POST /api/v1/performance/employees/2/pay': (_: URL, init: RequestInit) => {
        posted.push(body(init))
        return jsonResponse(201, makePay({ bonus: '650.00', extra: '0.00', total: '15650.00' }))
      },
    })
    renderApp('/employees')
    await user.click(await screen.findByRole('button', { name: 'Pay Asha Rao' }))
    const dialog = await screen.findByRole('dialog', { name: 'Asha Rao, December 2026' })
    const amount = (await within(dialog).findByLabelText('Additional incentive')) as HTMLInputElement
    expect(within(dialog).queryByRole('button', { name: 'Back to ₹500' })).toBeNull()
    await user.clear(amount)
    expect(within(dialog).getByRole('button', { name: 'Mark ₹15,000 as paid' })).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Back to ₹500' }))
    expect(amount.value).toBe('500')
    await user.clear(amount)
    await user.type(amount, 'more')
    await user.click(within(dialog).getByRole('button', { name: /as paid/ }))
    expect(within(dialog).getByText('Enter an amount in rupees, for example 2000.')).toBeTruthy()
    expect(posted).toEqual([])
    await user.clear(amount)
    await user.type(amount, '650')
    await user.click(within(dialog).getByRole('button', { name: 'Mark ₹15,650 as paid' }))
    await waitFor(() => expect(posted).toEqual([{ month: '2026-12', bonus: '650', extra: '0', compliment: null, improvement: null, total: '15650.00' }]))
  })

  it('can be given for a month that earned nothing, with the jobs worth checking shown', async () => {
    setup({ ...list, 'GET /api/v1/performance/employees/2': { ...detail, completed: 12, pay: makePayState() } })
    renderApp('/employees')
    await user.click(await screen.findByRole('button', { name: 'Pay Asha Rao' }))
    const dialog = await screen.findByRole('dialog', { name: 'Asha Rao, December 2026' })
    const amount = await within(dialog).findByLabelText('Additional incentive')
    expect(within(dialog).queryByRole('link', { name: '3 jobs without a fee' })).toBeNull()
    await user.clear(amount)
    await user.type(amount, '200')
    expect(within(dialog).getByRole('button', { name: 'Mark ₹15,200 as paid' })).toBeTruthy()
    expect(within(dialog).getByRole('link', { name: '3 jobs without a fee' })).toBeTruthy()
  })

  it('asks for the salary first when there is none', async () => {
    let salary: string | null = null
    setup({
      ...list,
      'GET /api/v1/performance/employees/3': () =>
        jsonResponse(200, makePerformance({ ...ravi, targets: makeTargets({ job_amounts: [] }), pay: makePayState({ salary, total: salary ?? '0.00' }) })),
      'PUT /api/v1/performance/employees/3/salary': () => {
        salary = '14000.00'
        return jsonResponse(200, makePayState({ salary, total: salary }))
      },
    })
    renderApp('/employees')
    await user.click(await screen.findByRole('button', { name: 'Pay Ravi Naik' }))
    const dialog = await screen.findByRole('dialog', { name: 'Ravi Naik, December 2026' })
    await user.type(await within(dialog).findByLabelText(/Monthly salary/), '14000')
    expect(within(dialog).queryByRole('button', { name: /as paid/ })).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Save salary' }))
    expect(await within(dialog).findByRole('button', { name: 'Mark ₹14,000 as paid' })).toBeTruthy()
    expect(within(dialog).getByText('No amounts are set for this month.')).toBeTruthy()
    expect(within(dialog).queryByRole('list', { name: /worked out/ })).toBeNull()
  })

  it('says which months are over and not paid, and opens them', async () => {
    const wait = (id: number, name: string, month: string) => ({ user: { id, name }, month, salary: '15000.00', bonus: '0.00', total: '15000.00', bonus_missing: false })
    const { asked } = setup({
      'GET /api/v1/performance/employees': (url: URL) => {
        const pays_due = [wait(2, 'Asha Rao', '2026-10'), wait(2, 'Asha Rao', '2026-11'), wait(3, 'Ravi Naik', '2026-11')]
        return jsonResponse(200, url.searchParams.get('month') ? makeOverview([asha], { month: '2026-11', days_left: null, pays_due }) : makeOverview([asha], { pays_due }))
      },
    })
    renderApp('/employees')
    const waiting = (await screen.findByRole('heading', { name: 'Not paid yet' })).closest('section') as HTMLElement
    const rows = () => within(waiting).getAllByRole('listitem').map((l) => l.textContent)
    expect(rows()).toEqual(['October 2026: Asha RaoPay October', 'November 2026: Asha Rao and Ravi NaikPay November'])
    await user.click(within(waiting).getByRole('button', { name: 'Pay November' }))
    await screen.findByRole('table', { name: 'Employees in November 2026' })
    expect(asked('/api/v1/performance/employees').at(-1)).toEqual({ month: '2026-11' })
    // The month on screen has its Pay buttons in the rows.
    expect(rows()).toEqual(['October 2026: Asha RaoPay October'])
  })

  it('shows when more was earned after somebody was paid', async () => {
    const early = makePayState({ bonus: '500.00', total: '15500.00', bonus_missing: true, paid: makePay({ bonus: '0.00', extra: '0.00', total: '15000.00', completed_jobs: 498 }) })
    setup({ 'GET /api/v1/performance/employees': makeOverview([{ ...asha, pay: early }]) })
    renderApp('/employees')
    expect(await screen.findByText('More to pay')).toBeTruthy()
    expect(screen.getByText('Paid ₹15,000')).toBeTruthy()
  })
})

describe('targets and additional incentive', () => {
  const saved = { this_month: makeTargets({ job_amounts: [] }), next_month: null, updated_by: null, updated_at: null }
  const open = async (targets: object = saved) => {
    const put: unknown[] = []
    setup({
      'GET /api/v1/performance/employees': makeOverview([asha]),
      'GET /api/v1/performance/targets': targets,
      'GET /api/v1/service-categories': departments,
      'PUT /api/v1/performance/targets': (_: URL, init: RequestInit) => {
        put.push(body(init))
        return jsonResponse(200, targets)
      },
    })
    renderApp('/employees')
    await user.click(await screen.findByRole('button', { name: 'Targets and additional incentive' }))
    await screen.findByLabelText(/Jobs a day/)
    await screen.findByRole('option', { name: 'Transport' })
    return put
  }
  const field = (name: RegExp) => screen.getByLabelText(name, { selector: 'input' }) as HTMLInputElement
  const type = async (name: RegExp, text: string) => {
    await user.clear(field(name))
    if (text) await user.type(field(name), text)
  }
  const choose = (name: string) => user.selectOptions(screen.getByLabelText('Department'), name)
  const list = () => screen.queryByRole('list', { name: 'Amount for each job' })
  const set = () => within(list() as HTMLElement).getAllByRole('listitem').map((l) => l.textContent)

  it('sets an amount for each department, chosen from a list', async () => {
    const put = await open()
    expect(field(/Jobs a day/).value).toBe('20')
    expect(field(/Jobs a month/).value).toBe('500')
    // First the department, then its amount.
    expect(field(/Amount for each job/).disabled).toBe(true)
    expect(list()).toBeNull()
    await choose('Police')
    await type(/Amount for each job/, '₹5')
    expect(screen.getByText('20 Police jobs in a day: 20 × ₹5 = ₹100.')).toBeTruthy()
    expect(screen.getByText('A day below 20 earns nothing, unless the month reaches 500 jobs. Then every job earns.')).toBeTruthy()
    await choose('Transport')
    expect(field(/Amount for each job/).value).toBe('')
    await type(/Amount for each job/, '2.50')
    expect(set()).toEqual(['Police₹5Change PoliceRemove Police', 'Transport₹2.50Change TransportRemove Transport'])
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Targets and additional incentive saved.')).toBeTruthy()
    expect(put).toEqual([
      { applies_from: 'this_month', daily_target: 20, monthly_target: 500, job_amounts: [{ category_id: 4, amount: '5' }, { category_id: 6, amount: '2.50' }] },
    ])
  })

  it('changes and removes what was set, also of a department that is not in use any more', async () => {
    const old = { category: { id: 9, name: 'Old office', code: 'OLD', tab: 'departments' as const }, amount: '7.00' }
    const put = await open({ ...saved, this_month: makeTargets({ job_amounts: [...(makeTargets().job_amounts ?? []), old] }) })
    expect(set()).toEqual(['Police₹5Change PoliceRemove Police', 'Health₹2.50Change HealthRemove Health', 'Old office₹7Change Old officeRemove Old office'])
    await user.click(screen.getByRole('button', { name: 'Change Health' }))
    expect((screen.getByLabelText('Department') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Health')
    expect(field(/Amount for each job/).value).toBe('2.50')
    await type(/Amount for each job/, '3')
    await user.click(screen.getByRole('button', { name: 'Remove Police' }))
    expect(set()).toEqual(['Health₹3Change HealthRemove Health', 'Old office₹7Change Old officeRemove Old office'])
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(put).toEqual([{ applies_from: 'this_month', daily_target: 20, monthly_target: 500, job_amounts: [{ category_id: 5, amount: '3' }, { category_id: 9, amount: '7' }] }]),
    )
  })

  it('catches wrong numbers before anything is sent, and shows the department that is wrong', async () => {
    const put = await open()
    await type(/Jobs a day/, '0')
    await choose('Police')
    await type(/Amount for each job/, 'five')
    await choose('Health')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByText('Enter a whole number from 1 to 1000.')).toBeTruthy()
    expect((screen.getByLabelText('Department') as HTMLSelectElement).value).toBe('4')
    expect(screen.getByText('Enter an amount in rupees, for example 2000.')).toBeTruthy()
    await type(/Amount for each job/, '5')
    await type(/Jobs a day/, '25')
    await type(/Jobs a month/, '20')
    expect(screen.getByText('This cannot be less than the daily target.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(put).toEqual([])
  })

  it('can start next month, and shows what is planned for it', async () => {
    const put = await open({ ...saved, next_month: makeTargets({ month: '2027-01', daily_target: 25, monthly_target: 600 }) })
    expect(screen.getByText('Already planned from January 2027: 25 jobs a day and 600 a month. That stays.')).toBeTruthy()
    expect(list()).toBeNull()
    await user.click(screen.getByRole('radio', { name: 'January 2027' }))
    expect(field(/Jobs a day/).value).toBe('25')
    expect(set()).toHaveLength(2)
    expect(screen.queryByText(/Already planned/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(put).toEqual([{ applies_from: 'next_month', daily_target: 25, monthly_target: 600, job_amounts: [{ category_id: 4, amount: '5' }, { category_id: 5, amount: '2.50' }] }]),
    )
  })
})
