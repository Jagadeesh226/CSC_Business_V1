import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { MOTTOS, MOTTO_MS, mottoAt, resetMottoForTests } from '../lib/motto'
import { SNOW_KEY, resetSnowForTests } from '../lib/snow/choice'
import { SNOW_PLAY } from '../lib/snow/handle'
import { makeMine, makeBoard } from '../test/performance'
import { adminUser, emptyDashboard, emptyQueue, employeeUser, renderApp, stubFetch } from '../test/utils'

const DAY = '2026-12-26'
const home = (me: object, o: { done?: number; team?: number } = {}) =>
  stubFetch({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/dashboard': { ...emptyDashboard, jobs: { ...emptyDashboard.jobs, completed_today: o.team ?? 0 } },
    'GET /api/v1/work-queue': emptyQueue,
    'GET /api/v1/customers/birthdays': { items: [] },
    'GET /api/v1/performance/me': makeMine({ completed_today: o.done ?? 13 }),
    'GET /api/v1/performance/leaderboard': makeBoard([]),
  })
const line = () => document.querySelector('.motto')?.textContent
const santa = () => screen.queryByRole('button', { name: 'Next message' })
const minute = () => act(() => vi.advanceTimersByTimeAsync(MOTTO_MS))
const motion = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }))
const winter = (on: boolean) => {
  localStorage.setItem(SNOW_KEY, on ? 'on' : 'off')
  resetSnowForTests()
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(new Date(`${DAY}T06:00:00Z`))
  localStorage.clear()
  sessionStorage.clear()
  resetMottoForTests()
  motion(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
  resetSnowForTests()
})

describe('the motivational line on Home', () => {
  it('is there all year and changes every minute; an employee’s second line is about today’s target', async () => {
    winter(false)
    home(employeeUser, { done: 13 })
    renderApp('/')
    await screen.findByRole('region', { name: 'My target today' })
    expect(line()).toBe(mottoAt(0, DAY, null))
    expect(MOTTOS).toContain(line())
    expect(santa()).toBeNull()
    await minute()
    expect(line()).toBe('7 more jobs and today’s target is done.')
    await minute()
    expect(line()).toBe(mottoAt(2, DAY, null))
  })

  it('tells an admin what the team finished today', async () => {
    winter(false)
    home(adminUser, { team: 14 })
    renderApp('/')
    await screen.findByText('Follow-ups due')
    await minute()
    expect(line()).toBe('The team finished 14 jobs today.')
  })

  it('makes the letters smaller when a line is too long for its place, never a second line', async () => {
    winter(false)
    home(adminUser)
    const place = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)
    const words = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40, x: 0, y: 0, toJSON: () => ({}) })
    try {
      renderApp('/')
      await screen.findByText('Follow-ups due')
      const span = document.querySelector('.motto > span') as HTMLElement
      expect(parseFloat(span.style.fontSize)).toBeCloseTo(0.746, 2)
      // The next line fits: it gets the full size again.
      words.mockReturnValue({ width: 250, height: 40, left: 0, top: 0, right: 250, bottom: 40, x: 0, y: 0, toJSON: () => ({}) })
      await minute()
      expect((document.querySelector('.motto > span') as HTMLElement).style.fontSize).toBe('')
    } finally {
      place.mockRestore()
      words.mockRestore()
    }
  })

  it('goes on with the next line after another page was open', async () => {
    winter(false)
    home(adminUser)
    const first = renderApp('/')
    await screen.findByText('Follow-ups due')
    await minute()
    first.unmount()
    renderApp('/')
    await screen.findByText('Follow-ups due')
    expect(line()).toBe(mottoAt(1, DAY, null))
  })

  it('stays as it is while nobody looks: the tab is hidden or a dialog is open', async () => {
    winter(false)
    home(adminUser)
    renderApp('/')
    await screen.findByText('Follow-ups due')
    const before = line()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await minute()
    expect(line()).toBe(before)
    hidden.mockRestore()
    const dialog = document.createElement('div')
    dialog.className = 'dialog-backdrop'
    document.body.append(dialog)
    await minute()
    expect(line()).toBe(before)
    dialog.remove()
    await minute()
    expect(line()).not.toBe(before)
  })
})

describe('Santa on Home', () => {
  it('stands there with the snow, and a press on him brings the next line', async () => {
    winter(true)
    home(adminUser)
    renderApp('/')
    await screen.findByText('Follow-ups due')
    expect(line()).toBe(mottoAt(0, DAY, null))
    // Someone who asks for less motion gets the line at once, without the flight.
    fireEvent.click(santa() as HTMLElement)
    expect(line()).toBe(mottoAt(1, DAY, null))
    expect(santa()?.hasAttribute('data-flying')).toBe(false)
    expect(santa()?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('goes when the snow is turned off, and the line stays', async () => {
    winter(true)
    home(adminUser)
    renderApp('/')
    await screen.findByText('Follow-ups due')
    fireEvent.click(screen.getByRole('button', { name: 'Snow' }))
    expect(santa()).toBeNull()
    expect(document.querySelector('.snow-hint')).toBeNull()
    expect(line()).toBe(mottoAt(0, DAY, null))
  })

  it('flies out with the old line and back with the next one', async () => {
    motion(false)
    sessionStorage.setItem('csc-santa-arrived', '1')
    winter(true)
    home(adminUser)
    renderApp('/')
    await screen.findByText('Follow-ups due')
    expect(santa()?.hasAttribute('data-flying')).toBe(false)
    fireEvent.click(santa() as HTMLElement)
    expect(santa()?.hasAttribute('data-flying')).toBe(true)
    expect(line()).toBe(mottoAt(0, DAY, null))
    // A second press during the flight does not skip a line.
    fireEvent.click(santa() as HTMLElement)
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(line()).toBe(mottoAt(1, DAY, null))
    expect(santa()?.hasAttribute('data-flying')).toBe(false)
    expect((document.querySelector('.motto') as HTMLElement).style.clipPath).toBe('')
  })

  it('flies in once in a browser session, not on every return to Home', async () => {
    motion(false)
    winter(true)
    home(adminUser)
    const first = renderApp('/')
    await screen.findByText('Follow-ups due')
    expect(sessionStorage.getItem('csc-santa-arrived')).toBe('1')
    first.unmount()
    renderApp('/')
    await screen.findByText('Follow-ups due')
    expect(santa()?.hasAttribute('data-flying')).toBe(false)
    expect(line()).toBe(mottoAt(0, DAY, null))
  })

  it('shows how a snowman begins until someone has built one', async () => {
    winter(true)
    home(adminUser)
    const first = renderApp('/')
    await screen.findByText('Drag the snow to roll a ball')
    const play = (detail: string) => act(() => void document.documentElement.dispatchEvent(new CustomEvent(SNOW_PLAY, { detail })))
    // The first ball was dropped and burst: say what to do instead.
    play('burst')
    expect(screen.getByText('Set it down on the snow to keep it')).toBeTruthy()
    play('ball')
    expect(screen.getByText('Now put another one on top').getAttribute('aria-hidden')).toBe('true')
    play('melted')
    expect(screen.getByText('Drag the snow to roll a ball')).toBeTruthy()
    play('snowman')
    expect(document.querySelector('.snow-hint')).toBeNull()
    first.unmount()
    renderApp('/')
    await screen.findByText('Follow-ups due')
    expect(document.querySelector('.snow-hint')).toBeNull()
  })
})
