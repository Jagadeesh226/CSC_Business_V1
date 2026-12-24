import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeJob } from '../test/fixtures'
import { NOW, makeBoard, makeBonus, makeBonusState, makePerformance } from '../test/performance'
import type { EmployeePerformance } from '../lib/types'

const user = userEvent.setup()

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const paid = makeJob({ status: 'completed', vehicle: { id: 5, registration_number: 'GA01AB1234' }, payment_summary: { fees_total: '500.00', paid: '500.00', balance: '0.00', state: 'paid' } })
const jobs = (total: number, repeated: boolean | null) => ({
  items: [
    { job: paid, counted_at: '2026-12-12T06:12:00Z', repeated },
    { job: makeJob({ id: 22, job_number: 'J-0022', title: 'PAN card' }), counted_at: '2026-12-11T06:12:00Z', repeated: repeated === null ? null : false },
  ],
  total, page: 1, page_size: 20, total_pages: 1,
})

function setup(detail: EmployeePerformance | Response, { me = adminUser as object, more = {} as Record<string, object>, total = 412 } = {}) {
  const id = me === adminUser ? 2 : employeeUser.id
  const fn = stubFetch({
    'GET /api/v1/auth/me': me,
    [`GET /api/v1/performance/employees/${id}`]: detail,
    [`GET /api/v1/performance/employees/${id}/jobs`]: jobs(total, me === adminUser ? true : null),
    ...more,
  })
  const queries = (path: string) =>
    fn.mock.calls.map(([u]) => new URL(String(u), 'http://localhost')).filter((u) => u.pathname.endsWith(path)).map((u) => Object.fromEntries(u.searchParams))
  return { queries, posted: (path: string) => fn.mock.calls.filter(([u, init]) => String(u).endsWith(path) && init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body))) }
}
const facts = () => Object.fromEntries([...document.querySelectorAll('.facts > div')].map((d) => [d.querySelector('dt')?.textContent, d.querySelector('dd')?.textContent]))
const chart = () => screen.getByRole('group', { name: /Completed jobs each day/ })

describe('one employee (admin)', () => {
  it('shows today, the month, the bonus, open work and money', async () => {
    setup(makePerformance({ open_again: 1, admin: { collected: '48350.00', repeated_jobs: 2, jobs_without_fees: 0 } }))
    renderApp('/employees/2')
    expect(await screen.findByRole('heading', { level: 1, name: 'Asha Rao' })).toBeTruthy()
    expect(document.querySelector('.own-place')?.textContent).toContain('1st in December')
    const card = screen.getByRole('region', { name: 'Targets and bonus in December 2026' })
    expect(card.textContent).toContain('13 of 20 jobs7 to go')
    expect(card.textContent).toContain('412 of 500 jobs88 to go')
    expect(card.textContent).toContain('8 days left, today included.')
    expect(card.textContent).toContain('88 jobs to go₹2,000 for 500 jobs, plus ₹10 for every job above.')
    // One mark per job of the day's target.
    expect(card.querySelectorAll('.meter-marks > span')).toHaveLength(20)
    expect(card.querySelectorAll('.meter-marks > [data-done]')).toHaveLength(13)
    expect(facts()).toEqual({
      Pending: '4', Overdue: '1', 'Follow-ups due': '2', 'Days on target': '9 of 20 worked', 'Opened again': '1 job, not counted', 'Money collected': '₹48,350.00',
    })
    expect(screen.getByRole('link', { name: 'All employees' }).getAttribute('href')).toBe('/employees')
    const row = await screen.findByRole('row', { name: /J-0021/ })
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['J-0021', 'RC renewalGA01AB1234Repeated', 'Ravi Kumar', '12-12-2026 11:42', 'Paid'])
  })

  it('lists the jobs of a day chosen in the chart, with the keyboard too', async () => {
    const { queries } = setup(makePerformance())
    const { router } = renderApp('/employees/2')
    await screen.findByRole('row', { name: /J-0021/ })
    const days = within(chart()).getAllByRole('button')
    // Every day so far, and one stop for the Tab key: today.
    expect(days).toHaveLength(24)
    expect(days.filter((d) => d.tabIndex === 0).map((d) => d.getAttribute('aria-label'))).toEqual(['Thu 24 December: 15 jobs'])
    expect(chart().querySelector('.daychart-count')?.textContent).toBe('23') // the best day

    days[23].focus()
    await user.keyboard('{Home}{ArrowLeft}')
    expect(document.activeElement).toBe(days[0])
    for (let i = 0; i < 11; i++) await user.keyboard('{ArrowRight}')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Sat 12 December: 23 jobs')
    expect(document.querySelector('.daychart-tip')?.textContent).toBe('23 jobsSat 12 December')
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('heading', { name: 'Completed jobs, Sat 12 December' })).toBeTruthy()
    expect(days[11].getAttribute('aria-pressed')).toBe('true')
    expect(router.state.location.search).toBe('?day=2026-12-12')
    await waitFor(() => expect(queries('/jobs').at(-1)).toMatchObject({ month: '2026-12', day: '2026-12-12' }))

    await user.click(screen.getByRole('button', { name: 'Show the whole month' }))
    expect(screen.getByRole('heading', { name: 'Completed jobs' })).toBeTruthy()
    await waitFor(() => expect(queries('/jobs').at(-1)).not.toHaveProperty('day'))
  })

  it('picks out repeated jobs and jobs without a fee, also from the link in the bonus dialog', async () => {
    const { queries } = setup(
      makePerformance({ completed: 512, bonus: makeBonusState({ status: 'due', jobs_to_go: 0, calculated_amount: '2120.00' }), admin: { collected: '0.00', repeated_jobs: 2, jobs_without_fees: 3 } }),
    )
    const { router } = renderApp('/employees/2')
    await user.click(await screen.findByRole('button', { name: 'Give bonus' }))
    await user.click(await screen.findByRole('link', { name: '3 jobs without a fee' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'No fee (3)' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(queries('/jobs').at(-1)).toMatchObject({ check: 'no_fees' }))
    // The list itself is in view and next for the keyboard.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Completed jobs' })))
    await user.click(screen.getByRole('button', { name: 'Repeated (2)' }))
    await waitFor(() => expect(queries('/jobs').at(-1)).toMatchObject({ check: 'repeated' }))
    expect(router.state.location.search).toBe('?month=2026-12&check=repeated')
  })

  it('looks back at a month that is over', async () => {
    const past = makePerformance({ month: '2026-11', days_left: null, completed_today: null, days: [{ day: '2026-11-02', completed: 21 }], bonus: makeBonusState() })
    const { queries } = setup(past)
    renderApp('/employees/2?month=2026-11')
    const card = await screen.findByRole('region', { name: 'Targets and bonus in November 2026' })
    expect(within(card).getAllByRole('heading').map((h) => h.textContent)).toEqual(['November', 'Bonus'])
    expect(card.textContent).toContain('412 of 500 jobs88 short')
    expect(card.textContent).toContain('Not reached in November')
    expect(Object.keys(facts())).toEqual(['Days on target', 'Money collected'])
    expect(queries('/employees/2')[0]).toEqual({ month: '2026-11' })
  })

  it('undoes a bonus with a reason', async () => {
    const given = makePerformance({ completed: 512, bonus: makeBonusState({ status: 'given', jobs_to_go: 0, calculated_amount: '2120.00', bonus: makeBonus({ note: 'Best month so far.' }) }) })
    const { posted } = setup(given, { more: { 'POST /api/v1/performance/bonuses/9/cancel': makeBonus({ cancelled_at: '2026-12-24T09:30:00Z' }) } })
    renderApp('/employees/2')
    const card = await screen.findByRole('region', { name: /Targets and bonus/ })
    expect(card.textContent).toContain('₹2,120 givenOn 24-12-2026 by Asha Admin, for 512 jobs.Best month so far.')
    await user.click(within(card).getByRole('button', { name: 'Undo' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Undo this bonus' })
    await user.type(within(dialog).getByLabelText(/Why/), 'Wrong amount.')
    await user.click(within(dialog).getByRole('button', { name: 'Undo bonus' }))
    expect(await screen.findByText('The bonus for December 2026 was undone.')).toBeTruthy()
    expect(posted('/cancel')).toEqual([{ reason: 'Wrong amount.' }])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('gives a bonus that is due', async () => {
    const dueNow = makePerformance({ completed: 512, bonus: makeBonusState({ status: 'due', jobs_to_go: 0, calculated_amount: '2120.00' }) })
    const { posted } = setup(dueNow, { more: { 'POST /api/v1/performance/employees/2/bonus': () => jsonResponse(201, makeBonus()) } as Record<string, object> })
    renderApp('/employees/2')
    await user.click(await screen.findByRole('button', { name: 'Give bonus' }))
    const dialog = await screen.findByRole('dialog', { name: 'Bonus for Asha Rao' })
    await user.click(await within(dialog).findByRole('button', { name: 'Give bonus' }))
    expect(await screen.findByText('Bonus of ₹2,120 saved for Asha Rao.')).toBeTruthy()
    expect(posted('/bonus')).toEqual([{ month: '2026-12', amount: '2120', note: null }])
  })

  it('says when there is no such employee', async () => {
    setup(jsonResponse(404, { detail: 'Employee not found.' }))
    renderApp('/employees/2')
    expect(await screen.findByRole('heading', { name: 'Employee not found' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to employees' }).getAttribute('href')).toBe('/employees')
  })
})

describe("an employee's own page", () => {
  const own = makePerformance({ user: { id: 2, name: 'Ravi Employee' }, place: 2, admin: null })

  it('shows their numbers without the admin parts', async () => {
    setup(own, { me: employeeUser })
    renderApp('/leaderboard/me')
    expect(await screen.findByRole('heading', { level: 1, name: 'My jobs' })).toBeTruthy()
    expect(await screen.findByText('2nd in December')).toBeTruthy()
    await screen.findByRole('row', { name: /J-0021/ })
    expect(facts()).not.toHaveProperty('Money collected')
    expect(screen.queryByText('Repeated')).toBeNull()
    expect(screen.queryByRole('button', { name: /Repeated|No fee|Give bonus|Undo/ })).toBeNull()
    expect(within(document.getElementById('main') as HTMLElement).getByRole('link', { name: 'Leaderboard' }).getAttribute('href')).toBe('/leaderboard')
    expect(screen.queryByText(/handed to someone else/)).toBeNull()
  })

  it('explains an earned bonus, and jobs that count but are no longer theirs to open', async () => {
    setup({ ...own, completed: 512, bonus: makeBonusState({ status: 'due', jobs_to_go: 0, calculated_amount: '2120.00' }) }, { me: employeeUser, total: 508 })
    renderApp('/leaderboard/me')
    expect(await screen.findByText('You reached the target. An admin will give it.')).toBeTruthy()
    expect(screen.getByText('₹2,120')).toBeTruthy()
    expect(await screen.findByText('4 more jobs count for you. They were handed to someone else later.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Give bonus' })).toBeNull()
  })

  it('fetches the list again when a job is finished meanwhile, and never calls that job handed over', async () => {
    let done = 412
    let list: (r: Response) => void = () => {}
    const { queries } = setup(own, {
      me: employeeUser,
      more: {
        'GET /api/v1/performance/employees/2': () => jsonResponse(200, { ...own, completed: done }),
        'GET /api/v1/performance/employees/2/jobs': () => (done === 412 ? jsonResponse(200, jobs(412, null)) : new Promise((resolve) => (list = resolve))),
      },
    })
    const { client } = renderApp('/leaderboard/me')
    await screen.findByRole('row', { name: /J-0021/ })
    done = 413
    // The page asks for the numbers again every minute.
    void client.invalidateQueries({ queryKey: ['performance', 'employee', 2, 'now'] })
    expect(await screen.findByText('413')).toBeTruthy()
    await waitFor(() => expect(queries('/jobs')).toHaveLength(2))
    expect(screen.queryByText(/handed to someone else/)).toBeNull()
    list(jsonResponse(200, jobs(413, null)))
    await waitFor(() => expect(document.querySelector('.counted')?.hasAttribute('data-stale')).toBe(false))
    expect(screen.queryByText(/handed to someone else/)).toBeNull()
  })

  it('sends an admin, who is not on the board, to the leaderboard', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/performance/leaderboard': makeBoard([]) })
    const { router } = renderApp('/leaderboard/me')
    expect(await screen.findByText('No employees yet.')).toBeTruthy()
    expect(router.state.location.pathname).toBe('/leaderboard')
  })
})
