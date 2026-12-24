import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { NOW, makeBonus, makeBonusState, makeOverview, makePerformance, makeStatus, makeTargets } from '../test/performance'

const user = userEvent.setup()

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const asha = makeStatus({ completed: 512, bonus: makeBonusState({ status: 'due', jobs_to_go: 0, calculated_amount: '2120.00' }) })
const ravi = makeStatus({
  user: { id: 3, name: 'Ravi Naik' }, completed_today: 0, completed: 87, place: 2, gold_stars: 0, is_active: false,
  last_finished_at: '2026-12-19T08:15:00Z', pending: 7, overdue: 0, follow_ups_due: 3, bonus: makeBonusState({ jobs_to_go: 413 }),
})
const due = { user: asha.user, month: '2026-12', completed: 512, monthly_target: 500, calculated_amount: '2120.00' }

/** What the address asked for, and the JSON body of each write. */
function setup(routes: Record<string, unknown>, me: object = adminUser) {
  const sent: [string, unknown][] = []
  const fn = stubFetch({ 'GET /api/v1/auth/me': me, ...(routes as Record<string, object>) })
  const calls = () => fn.mock.calls.map(([u, init]) => ({ url: new URL(String(u), 'http://localhost'), method: init?.method ?? 'GET' }))
  return { sent, calls, asked: (path: string) => calls().filter((c) => c.url.pathname === path).map((c) => Object.fromEntries(c.url.searchParams)) }
}
const body = (init: RequestInit) => JSON.parse(String(init.body)) as unknown

describe('employees (admin)', () => {
  it('shows what everyone finished today and this month, what is pending, and the bonus', async () => {
    setup({ 'GET /api/v1/performance/employees': makeOverview([ravi, asha]) })
    renderApp('/employees')
    const table = await screen.findByRole('table', { name: 'Employees in December 2026' })
    const cells = (name: RegExp) => within(within(table).getByRole('row', { name })).getAllByRole('cell').map((c) => c.textContent)
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Employee', 'Today', 'December', 'Pending', 'Overdue', 'Follow-ups due', 'Last finished', 'Bonus',
    ])
    expect(cells(/Asha Rao/)).toEqual(['13 of 20', '512 of 500', '4', '1', '2', '13:45', 'To give'])
    expect(cells(/Ravi Naik/)).toEqual(['0 of 20', '87 of 500', '7', '0', '3', '19-12-2026', '413 jobs to go'])
    // The most completed jobs first, whatever the order they came in.
    const names = within(table).getAllByRole('rowheader')
    expect(names[0].textContent).toContain('Asha Rao')
    expect(within(names[0]).getByText('1st place, gold star')).toBeTruthy()
    expect(within(names[1]).getByText('Not active')).toBeTruthy()
    expect(within(names[1]).getByRole('link', { name: 'Ravi Naik' }).getAttribute('href')).toBe('/employees/3')
    expect(document.querySelector('.performance-line')?.textContent).toBe(
      '13 jobs completed today, 599 jobs in December. Target: 20 jobs a day, 500 a month. Bonus: ₹2,000 for 500 jobs, plus ₹10 for every job above.',
    )
  })

  it('looks back at a month: only what belongs to that month is shown', async () => {
    const past = { completed_today: null }
    const { asked } = setup({
      'GET /api/v1/performance/employees': (url: URL) =>
        jsonResponse(200, url.searchParams.get('month') === '2026-11'
          ? makeOverview([{ ...asha, ...past, bonus: makeBonusState({ status: 'given', bonus: makeBonus({ month: '2026-11', amount: '2500.00' }) }) }, { ...ravi, ...past }], { month: '2026-11', days_left: null })
          : makeOverview([asha, ravi])),
    })
    const { router } = renderApp('/employees')
    await screen.findByRole('table')
    await user.selectOptions(screen.getByLabelText('Month'), 'November 2026')
    const table = await screen.findByRole('table', { name: 'Employees in November 2026' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Employee', 'November', 'Last finished', 'Bonus'])
    expect(within(table).getByText('₹2,500 given')).toBeTruthy()
    expect(within(table).getByText('Not reached')).toBeTruthy()
    expect(within(table).getByRole('link', { name: 'Asha Rao' }).getAttribute('href')).toBe('/employees/2?month=2026-11')
    expect(router.state.location.search).toBe('?month=2026-11')
    expect(asked('/api/v1/performance/employees')).toEqual([{}, { month: '2026-11' }])
    // Back to the running month: nothing in the address.
    await user.selectOptions(screen.getByLabelText('Month'), 'December 2026')
    await waitFor(() => expect(router.state.location.search).toBe(''))
  })

  it('has a clear start: no employees yet, and no bonus amount', async () => {
    setup({
      'GET /api/v1/performance/employees': makeOverview([], { targets: makeTargets({ bonus_amount: null, extra_per_job: null }) }),
      'GET /api/v1/performance/targets': { this_month: makeTargets({ bonus_amount: null, extra_per_job: null }), next_month: null, updated_by: null, updated_at: null },
    })
    renderApp('/employees')
    expect((await screen.findByRole('link', { name: 'Users' })).getAttribute('href')).toBe('/users')
    await user.click(screen.getByRole('button', { name: 'Set the bonus' }))
    expect(await screen.findByRole('dialog', { name: 'Targets and bonus' })).toBeTruthy()
  })

  it('is for admins only', async () => {
    setup({}, employeeUser)
    renderApp('/employees')
    expect(await screen.findByRole('heading', { name: 'Admins only' })).toBeTruthy()
    expect(within(screen.getByRole('navigation', { name: 'Main' })).queryByRole('link', { name: 'Employees' })).toBeNull()
  })
})

describe('giving a bonus', () => {
  const detail = makePerformance({ completed: 513, bonus: makeBonusState({ status: 'due', jobs_to_go: 0, calculated_amount: '2130.00' }), admin: { collected: '48350.00', repeated_jobs: 2, jobs_without_fees: 3 } })
  const list = { 'GET /api/v1/performance/employees': makeOverview([asha, ravi], { bonuses_due: [due] }) }

  it('starts from the amount worked out now, shows what to check first, and records what the admin decides', async () => {
    const posted: unknown[] = []
    const { asked } = setup({
      ...list,
      'GET /api/v1/performance/employees/2': detail,
      'POST /api/v1/performance/employees/2/bonus': (_: URL, init: RequestInit) => {
        posted.push(body(init))
        return jsonResponse(201, makeBonus({ amount: '2500.00' }))
      },
    })
    renderApp('/employees')
    const section = (await screen.findByRole('heading', { name: 'Bonus to give' })).closest('section') as HTMLElement
    expect(section.textContent).toContain('Asha Rao completed 512 jobs in December 2026: ₹2,120')
    await user.click(within(section).getByRole('button', { name: /Give bonus.*Asha Rao/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Bonus for Asha Rao' })
    // One more job was finished since the list was loaded.
    const amount = (await within(dialog).findByLabelText(/Amount/)) as HTMLInputElement
    expect(asked('/api/v1/performance/employees/2')).toEqual([{ month: '2026-12' }])
    expect(amount.value).toBe('2130')
    expect(within(dialog).getByText('₹2,000 + 13 jobs above the target × ₹10 = ₹2,130. You can change it.')).toBeTruthy()
    expect(within(dialog).getByRole('link', { name: '3 jobs without a fee' }).getAttribute('href')).toBe('/employees/2?month=2026-12&check=no_fees#counted-heading')
    expect(within(dialog).getByRole('link', { name: '2 jobs for the same customer and service more than once' }).getAttribute('href')).toBe('/employees/2?month=2026-12&check=repeated#counted-heading')
    expect(within(dialog).getByText('December is not over. Jobs finished later will not raise this bonus.')).toBeTruthy()

    await user.clear(amount)
    await user.type(amount, 'lots')
    await user.click(within(dialog).getByRole('button', { name: 'Give bonus' }))
    expect(within(dialog).getByText('Enter an amount in rupees, for example 2000.')).toBeTruthy()
    expect(posted).toEqual([])

    await user.clear(amount)
    await user.type(amount, '₹2,500')
    await user.type(within(dialog).getByLabelText(/Note/), ' Best month so far. ')
    await user.click(within(dialog).getByRole('button', { name: 'Give bonus' }))
    expect(await screen.findByText('Bonus of ₹2,500 saved for Asha Rao.')).toBeTruthy()
    expect(posted).toEqual([{ month: '2026-12', amount: '2500', note: 'Best month so far.' }])
    expect(screen.queryByRole('dialog')).toBeNull()
    // The list is fetched again, so the bonus is no longer offered.
    await waitFor(() => expect(asked('/api/v1/performance/employees').length).toBe(2))
  })

  it('asks for an amount when none was set, and stays open when the server says no', async () => {
    setup({
      ...list,
      'GET /api/v1/performance/employees/2': makePerformance({
        month: '2026-11', days_left: null, completed: 512, targets: makeTargets({ month: '2026-11', bonus_amount: null, extra_per_job: null }),
        bonus: makeBonusState({ status: 'due', jobs_to_go: 0 }),
      }),
      'POST /api/v1/performance/employees/2/bonus': jsonResponse(409, { detail: 'This bonus was already given.' }),
    })
    renderApp('/employees')
    await user.click(await screen.findByRole('button', { name: /Give bonus.*Asha Rao/ }))
    const amount = (await screen.findByLabelText(/Amount/)) as HTMLInputElement
    expect(amount.value).toBe('')
    expect(screen.getByText('No bonus amount was set for this month, so type it yourself.')).toBeTruthy()
    // The month is over and nothing stands out.
    expect(screen.getByText('No repeated jobs, and every job has a fee.')).toBeTruthy()
    await user.type(amount, '1500')
    await user.click(screen.getByRole('button', { name: 'Give bonus' }))
    expect(await screen.findByText('This bonus was already given.')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Bonus for Asha Rao' })).toBeTruthy()
  })
})

describe('targets and bonus', () => {
  const saved = { this_month: makeTargets({ bonus_amount: null, extra_per_job: null }), next_month: null, updated_by: null, updated_at: null }
  const open = async (targets: object = saved) => {
    const put: unknown[] = []
    setup({
      'GET /api/v1/performance/employees': makeOverview([asha]),
      'GET /api/v1/performance/targets': targets,
      'PUT /api/v1/performance/targets': (_: URL, init: RequestInit) => {
        put.push(body(init))
        return jsonResponse(200, targets)
      },
    })
    renderApp('/employees')
    await user.click(await screen.findByRole('button', { name: 'Targets and bonus' }))
    await screen.findByLabelText(/Jobs a day/)
    return put
  }
  const field = (name: RegExp) => screen.getByLabelText(name) as HTMLInputElement
  const type = async (name: RegExp, text: string) => {
    await user.clear(field(name))
    if (text) await user.type(field(name), text)
  }

  it('saves the targets and the bonus, with the rule worked out in an example', async () => {
    const put = await open()
    expect(field(/Jobs a day/).value).toBe('20')
    expect(field(/Jobs a month/).value).toBe('500')
    expect(screen.queryByText(/^Example/)).toBeNull()
    await type(/Bonus for the month/, '2,000')
    expect(screen.getByText('Example: 500 jobs or more in a month earn ₹2,000.')).toBeTruthy()
    await type(/Extra for each job above/, '10')
    expect(screen.getByText('Example: 520 jobs in a month earn ₹2,000 + 20 × ₹10 = ₹2,200.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Targets and bonus saved.')).toBeTruthy()
    expect(put).toEqual([{ applies_from: 'this_month', daily_target: 20, monthly_target: 500, bonus_amount: '2000', extra_per_job: '10' }])
  })

  it('catches wrong numbers before anything is sent', async () => {
    const put = await open()
    await type(/Jobs a day/, '0')
    await type(/Extra for each job above/, '10')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByText('Enter a whole number from 1 to 1000.')).toBeTruthy()
    expect(screen.getByText('Set the bonus for the month first.')).toBeTruthy()
    await type(/Jobs a day/, '25')
    await type(/Jobs a month/, '20')
    expect(screen.getByText('This cannot be less than the daily target.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(put).toEqual([])
  })

  it('can start next month, and shows what is planned for it', async () => {
    const put = await open({ ...saved, next_month: makeTargets({ month: '2027-01', daily_target: 25, monthly_target: 600 }) })
    expect(screen.getByText('Already planned from January 2027: 25 jobs a day and 600 a month. That stays.')).toBeTruthy()
    await user.click(screen.getByRole('radio', { name: 'January 2027' }))
    expect(field(/Jobs a day/).value).toBe('25')
    expect(field(/Bonus for the month/).value).toBe('2000')
    expect(screen.queryByText(/Already planned/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(put).toEqual([{ applies_from: 'next_month', daily_target: 25, monthly_target: 600, bonus_amount: '2000', extra_per_job: '10' }]))
  })
})
