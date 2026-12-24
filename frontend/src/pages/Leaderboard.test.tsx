import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { NOW, makeBoard } from '../test/performance'
import type { Leaderboard } from '../lib/types'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const today = makeBoard(
  [
    [5, 'Asha Rao', 13, 1, 2],
    [2, 'Ravi Employee', 8, 2],
    [6, 'Meena Shet', 8, 2, 1],
    [7, 'Dev Kamat', 0, null],
  ],
  'today',
  { last_winners: { day: '2026-12-23', completed: 23, users: [{ id: 5, name: 'Asha Rao' }] } },
)
const month = makeBoard([[5, 'Asha Rao', 1000, 1], [2, 'Ravi Employee', 412, 2]], 'this_month')

const routes = (me: object, board: Leaderboard | ((url: URL) => Response) = today) => ({
  'GET /api/v1/auth/me': me,
  'GET /api/v1/performance/leaderboard': board,
})
const lanes = () => [...document.querySelectorAll<HTMLElement>('ol > .lane')]
/** The one line about where someone stands: the board is there. */
const standing = (name: string | RegExp = /./) => screen.findByRole('heading', { level: 2, name })

describe('leaderboard', () => {
  it('puts whoever finished the most jobs first with a gold star, and shares a place on equal numbers', async () => {
    stubFetch(routes(employeeUser))
    renderApp('/leaderboard')
    expect(await standing('You share 2nd place with Meena Shet today. 5 more jobs to catch Asha Rao.')).toBeTruthy()
    expect(screen.getByText('Thu 24 December')).toBeTruthy()
    const [asha, ravi, meena, dev] = lanes()
    expect(within(asha).getByText('1st place, gold star')).toBeTruthy()
    expect(within(asha).getByText('Asha Rao')).toBeTruthy()
    expect(within(asha).getByText('2 gold stars')).toBeTruthy()
    expect(within(ravi).getByText('2nd place, silver star')).toBeTruthy()
    expect(within(ravi).getByText('You')).toBeTruthy()
    expect(within(meena).getByText('2nd place, silver star')).toBeTruthy()
    // Nothing finished yet: on the list, without a place.
    expect(within(dev).getByText('No place')).toBeTruthy()
    expect(dev.querySelector('.lane-jobs')?.textContent).toBe('0 of 20 jobs')
    expect(screen.getByText("Yesterday's gold star: Asha Rao, 23 jobs.")).toBeTruthy()
  })

  it('draws every lane on one scale, with the finish line at the target', async () => {
    stubFetch(routes(employeeUser, (url) => jsonResponse(200, url.searchParams.get('period') === 'this_month' ? month : today)))
    renderApp('/leaderboard')
    const bars = () => lanes().map((l) => (l.querySelector('.lane-track > span') as HTMLElement).style.width)
    const finish = () => (document.querySelector('.lanes') as HTMLElement).style.getPropertyValue('--finish')
    await standing()
    // Nobody is past 20: the lane ends at the finish line.
    expect(finish()).toBe('100%')
    expect(bars()).toEqual(['65%', '40%', '40%', '0%'])
    // Someone finished twice the month's target: the line moves to the middle.
    await userEvent.click(screen.getByRole('button', { name: 'This month' }))
    await waitFor(() => expect(finish()).toBe('50%'))
    expect(bars()).toEqual(['100%', '41.2%'])
    expect(within(lanes()[0]).getByText('Target reached')).toBeTruthy()
    expect(within(lanes()[1]).queryByText('Target reached')).toBeNull()
  })

  it('switches between today, this month and last month, and keeps the choice in the address', async () => {
    const asked: (string | null)[] = []
    stubFetch(
      routes(employeeUser, (url) => {
        const period = url.searchParams.get('period')
        asked.push(period)
        return jsonResponse(200, period === 'last_month' ? makeBoard([[2, 'Ravi Employee', 430, 1]], 'last_month') : today)
      }),
    )
    const { router } = renderApp('/leaderboard')
    await standing()
    await userEvent.click(screen.getByRole('button', { name: 'Last month' }))
    expect(await standing('You finished 1st in November.')).toBeTruthy()
    expect(screen.getByText('November 2026')).toBeTruthy()
    expect(router.state.location.search).toBe('?period=last_month')
    expect(screen.getByRole('button', { name: 'Last month' }).getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(router.state.location.search).toBe('')
    expect(asked.slice(0, 2)).toEqual(['today', 'last_month'])
  })

  it('leads an employee to their own page only, and an admin to every employee', async () => {
    stubFetch(routes(employeeUser))
    const first = renderApp('/leaderboard')
    await standing()
    const [asha, ravi] = lanes()
    expect(within(asha).queryByRole('link')).toBeNull()
    expect(within(ravi).getByRole('link', { name: 'Ravi Employee' }).getAttribute('href')).toBe('/leaderboard/me')
    expect(screen.getByRole('link', { name: 'See my jobs and bonus' }).getAttribute('href')).toBe('/leaderboard/me')
    first.unmount()

    stubFetch(routes(adminUser))
    renderApp('/leaderboard')
    await standing()
    expect(lanes().map((l) => within(l).getByRole('link').getAttribute('href'))).toEqual(['/employees/5', '/employees/2', '/employees/6', '/employees/7'])
    expect(screen.queryByText('You')).toBeNull()
    expect(screen.queryByRole('link', { name: 'See my jobs and bonus' })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Asha Rao is in the lead today, 5 ahead of Ravi Employee and Meena Shet.' })).toBeTruthy()
  })

  it('follows the race: the numbers are fetched again every minute', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW })
    let board = today
    stubFetch(routes(employeeUser, () => jsonResponse(200, board)))
    renderApp('/leaderboard')
    await standing()
    board = makeBoard([[2, 'Ravi Employee', 14, 1], [5, 'Asha Rao', 13, 2]])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000)
    })
    expect(await standing('You are in the lead today, 1 ahead of Asha Rao.')).toBeTruthy()
  })

  it('says so when it cannot be loaded, and tries again', async () => {
    let works = false
    stubFetch(routes(employeeUser, () => (works ? jsonResponse(200, today) : jsonResponse(500, { detail: 'boom' }))))
    renderApp('/leaderboard')
    const alert = await screen.findByRole('alert')
    works = true
    await userEvent.click(within(alert).getByRole('button'))
    expect(await standing()).toBeTruthy()
  })
})
