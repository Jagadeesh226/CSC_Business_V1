import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { adminUser, emptyDashboard, emptyQueue, employeeUser, renderApp, stubFetch } from '../test/utils'
import { makeBoard, makeBonus, makeBonusState, makeMine, makeTargets } from '../test/performance'
import type { MyPerformance } from '../lib/types'

afterEach(() => vi.unstubAllGlobals())

// Six people are ahead of Ravi (id 2).
const board = makeBoard([
  [11, 'Asha Rao', 19, 1],
  [12, 'Meena Shet', 18, 2],
  [13, 'Dev Kamat', 17, 3],
  [14, 'Nina Desai', 16, 4],
  [15, 'Kiran Naik', 15, 5],
  [16, 'Sita Gaude', 14, 6],
  [2, 'Ravi Employee', 13, 7],
  [17, 'John Dias', 0, null],
])
const home = (me: object, mine: MyPerformance = makeMine(), b = board) =>
  stubFetch({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/dashboard': emptyDashboard,
    'GET /api/v1/work-queue': emptyQueue,
    'GET /api/v1/customers/birthdays': { items: [] },
    'GET /api/v1/performance/me': mine,
    'GET /api/v1/performance/leaderboard': b,
  })
const target = async () => (await screen.findByRole('region', { name: 'My target today' })) as HTMLElement

describe('Home: my target', () => {
  it('shows an employee what is left today and this month, and who is next to catch', async () => {
    home(employeeUser)
    renderApp('/')
    const card = await target()
    expect(await within(card).findByText('7 to go')).toBeTruthy()
    expect(card.querySelectorAll('.meter-marks > [data-done]')).toHaveLength(13)
    expect(await within(card).findByText(/You are 7th today\. 1 more job to catch Sita Gaude\./)).toBeTruthy()
    expect(card.textContent).toContain('December412 of 500 jobs88 to goBonus: ₹2,000 for 500 jobs, plus ₹10 for every job above.')
    expect(within(card).getByRole('link', { name: 'My jobs' }).getAttribute('href')).toBe('/leaderboard/me')
  })

  it('says when the target is reached, and what happens with the bonus', async () => {
    const reached = { completed_today: 22, completed_this_month: 512 }
    home(employeeUser, makeMine({ ...reached, bonus: makeBonusState({ status: 'due', jobs_to_go: 0, calculated_amount: '2120.00' }) }))
    const first = renderApp('/')
    expect(await screen.findByText('Target reached, 2 more')).toBeTruthy()
    expect(screen.getByText('Target reached, 12 more')).toBeTruthy()
    expect(screen.getByText(/You earned the bonus\. It comes with your pay\./)).toBeTruthy()
    first.unmount()

    home(employeeUser, makeMine({ ...reached, bonus: makeBonusState({ status: 'given', jobs_to_go: 0, bonus: makeBonus() }) }))
    renderApp('/')
    expect(await screen.findByText(/You got a bonus of ₹2,120\./)).toBeTruthy()
  })

  it('does not forget last month: its bonus may still be waiting', async () => {
    const mine = (last: Partial<MyPerformance['last_month']>) =>
      makeMine({ completed_today: 0, completed_this_month: 0, targets: makeTargets({ month: '2027-01' }), last_month: { month: '2026-12', completed: 512, monthly_target: 500, bonus: makeBonusState(), ...last } })
    home(employeeUser, mine({ bonus: makeBonusState({ status: 'due', jobs_to_go: 0, calculated_amount: '2120.00' }) }))
    const waiting = renderApp('/')
    expect(await screen.findByText('December: 512 jobs. You earned the bonus. It comes with your pay.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'January' })).toBeTruthy()
    waiting.unmount()

    home(employeeUser, mine({ bonus: makeBonusState({ status: 'given', jobs_to_go: 0, bonus: makeBonus() }) }))
    const given = renderApp('/')
    expect(await screen.findByText('December: 512 jobs. You got a bonus of ₹2,120.')).toBeTruthy()
    given.unmount()

    home(employeeUser, mine({ completed: 480, bonus: makeBonusState({ jobs_to_go: 20 }) }))
    renderApp('/')
    const card = await target()
    await within(card).findByRole('heading', { name: 'January' })
    expect(within(card).queryByText(/December/)).toBeNull()
  })

  it('does not promise a bonus while no amount is set', async () => {
    home(employeeUser, makeMine({ targets: makeTargets({ bonus_amount: null, extra_per_job: null }) }))
    renderApp('/')
    expect(await screen.findByText(/88 more to reach the target\./)).toBeTruthy()
    expect(screen.queryByText(/Bonus/)).toBeNull()
  })

  it('is not there for admins, who have no target', async () => {
    home(adminUser)
    renderApp('/')
    await screen.findByRole('heading', { name: 'Leaderboard today' })
    expect(screen.queryByRole('heading', { name: 'My target today' })).toBeNull()
  })
})

describe('Home: leaderboard', () => {
  const rows = () => [...document.querySelectorAll('.board-short > li')].map((li) => li.querySelector('.board-name')?.textContent)

  it('shows the first five, and always my own place', async () => {
    home(employeeUser)
    renderApp('/')
    const card = (await screen.findByRole('region', { name: 'Leaderboard today' })) as HTMLElement
    expect(await within(card).findByText('1st place, gold star')).toBeTruthy()
    expect(rows()).toEqual(['Asha Rao', 'Meena Shet', 'Dev Kamat', 'Nina Desai', 'Ravi EmployeeYou'])
    expect(within(card).getByRole('link', { name: /See all/ }).getAttribute('href')).toBe('/leaderboard')
  })

  it('shows an admin the first five', async () => {
    home(adminUser)
    renderApp('/')
    await screen.findByText('1st place, gold star')
    expect(rows()).toEqual(['Asha Rao', 'Meena Shet', 'Dev Kamat', 'Nina Desai', 'Kiran Naik'])
  })

  it('invites the first job of the day', async () => {
    home(adminUser, makeMine(), makeBoard([[2, 'Ravi Employee', 0, null]]))
    renderApp('/')
    expect(await screen.findByText('No jobs finished yet today. The first one takes the lead.')).toBeTruthy()
    expect(rows()).toEqual([])
  })
})
