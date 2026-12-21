import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { adminUser, emptyDashboard, emptyQueue, employeeUser, renderApp, stubFetch } from '../test/utils'
import { COUNT_UP_KEY } from '../lib/countUp'

afterEach(() => vi.unstubAllGlobals())

function tile(label: string): HTMLElement {
  return screen.getByText(label).closest('li') as HTMLElement
}

describe('dashboard', () => {
  it('says whose jobs are shown', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': { ...emptyDashboard, scope: 'mine' },
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/')
    expect(await screen.findByText(/Showing your own jobs\./)).toBeTruthy()
    expect(screen.queryByText(/Showing all jobs\./)).toBeNull()
  })

  it('says all jobs for the whole-centre view and flags overdue work in text', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': emptyDashboard, // overdue: 2
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/')
    expect(await screen.findByText(/Showing all jobs\./)).toBeTruthy()
    expect(tile('Overdue').className).toContain('tile-attention')
    expect(tile('Overdue').textContent).toContain('(needs attention)')
    expect(tile('Due today').textContent).not.toContain('needs attention')
  })

  it('does not flag overdue when there are none', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': { ...emptyDashboard, jobs: { ...emptyDashboard.jobs, overdue: 0 } },
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/')
    await screen.findByText(/Showing all jobs\./)
    expect(tile('Overdue').className).not.toContain('tile-attention')
    expect(tile('Overdue').textContent).not.toContain('needs attention')
  })

  it('shows a Follow-ups due tile that links to the filtered jobs list and flags it', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue, // jobs_follow_up_due: 3
    })
    renderApp('/')
    await screen.findByText(/Showing all jobs\./)
    const li = await screen.findByText('Follow-ups due').then((e) => e.closest('li') as HTMLElement)
    expect(li.className).toContain('tile-attention')
    expect(li.querySelector('.value')?.textContent).toBe('3')
    expect(screen.getAllByText('Follow-ups due')).toHaveLength(1) // one source: the dashboard
    expect(li.querySelector('a')?.getAttribute('href')).toBe('/jobs?follow_up_due=true')
  })

  it('shows Pending as the only open status and no old status tiles', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/')
    await screen.findByText(/Showing all jobs\./)
    expect(tile('Pending').querySelector('.value')?.textContent).toBe('1')
    expect(tile('Follow-ups due').querySelector('.value')?.textContent).toBe('3')
    for (const old of ['In progress', 'Waiting for documents', 'Submitted', 'Jobs ready to resume', 'Open jobs by status']) {
      expect(screen.queryByText(old)).toBeNull()
    }
  })
})

describe('dashboard look', () => {
  const setup = () =>
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
    })
  const reduceMotion = (reduce: boolean) =>
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }))

  it('greets the user by first name with the time of day in India, and shows today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-14T03:00:00Z')) // 08:30 in India
    try {
      setup()
      renderApp('/')
      expect(await screen.findByText('Good morning, Asha')).toBeTruthy()
      const today = screen.getByText('Monday, 14 December 2026')
      expect(today.getAttribute('datetime')).toBe('2026-12-14')
      expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts the numbers up once, giving screen readers the real number meanwhile', async () => {
    sessionStorage.clear()
    reduceMotion(false)
    setup()
    renderApp('/')
    await screen.findByText('Documents to review')
    const tile = screen.getByText('Documents to review').closest('li') as HTMLElement
    expect(tile.querySelector('.visually-hidden')?.textContent).toBe('5')
    await waitFor(() => expect(tile.querySelector('.value')?.textContent).toBe('5'))
    await waitFor(() => expect(tile.querySelector('.visually-hidden')).toBeNull())
    expect(tile.querySelector('.value')?.getAttribute('aria-hidden')).toBeNull()
  })

  it('does not count up again when Home is opened later in the same browser session', async () => {
    sessionStorage.setItem(COUNT_UP_KEY, String(Date.now() - 60_000))
    reduceMotion(false)
    setup()
    renderApp('/')
    await screen.findByText('Documents to review')
    const tile = screen.getByText('Documents to review').closest('li') as HTMLElement
    expect(tile.querySelector('.value')?.textContent).toBe('5')
    expect(tile.querySelector('.visually-hidden')).toBeNull()
    sessionStorage.clear()
  })

  it('shows the numbers at once when the user asks for less motion', async () => {
    reduceMotion(true)
    setup()
    renderApp('/')
    await screen.findByText('Documents to review')
    const tile = screen.getByText('Documents to review').closest('li') as HTMLElement
    expect(tile.querySelector('.value')?.textContent).toBe('5')
    expect(tile.querySelector('.visually-hidden')).toBeNull()
  })

  it('gives each tile a soft colour and keeps attention tiles amber', async () => {
    setup()
    renderApp('/')
    await screen.findByText('Documents to review')
    expect(tile('Documents to review').getAttribute('data-tone')).toBe('sky')
    expect(tile('Overdue').getAttribute('data-tone')).toBe('attention')
    expect(tile('Completed today').getAttribute('data-tone')).toBe('green')
  })
})

describe('Home quick links', () => {
  const setup = (me: typeof adminUser | typeof employeeUser = adminUser) =>
    stubFetch({
      'GET /api/v1/auth/me': me,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/customers/birthdays': { items: [] },
    })
  const hrefs = (el: HTMLElement) => [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'))

  it('has three buttons by the greeting and different pages under Quick actions, with nothing repeated', async () => {
    setup()
    renderApp('/')
    const quickCard = (await screen.findByRole('heading', { name: 'Quick actions' })).closest('section') as HTMLElement
    const hero = document.querySelector('.home-quick') as HTMLElement
    expect(hrefs(hero)).toEqual(['/customers?new=1', '/vehicles?view=expiries', '/documents'])
    expect(hrefs(quickCard)).toEqual(['/reminders', '/receipts', '/departments', '/reports'])
    expect(hrefs(quickCard).filter((h) => hrefs(hero).includes(h))).toEqual([])
    expect(screen.getByRole('link', { name: 'Reports & Exports' })).toBeTruthy()
    // New Job lives in the top bar only.
    expect(within(screen.getByRole('main')).queryByRole('link', { name: /new job/i })).toBeNull()
  })

  it('calls the reports link Exports for employees', async () => {
    setup(employeeUser)
    renderApp('/')
    const quickCard = (await screen.findByRole('heading', { name: 'Quick actions' })).closest('section') as HTMLElement
    expect(within(quickCard).getByRole('link', { name: 'Exports' }).getAttribute('href')).toBe('/reports')
  })

  it('shows three numbers in the today strip for employees (Due today is a big card) and four for admins', async () => {
    setup(employeeUser)
    const first = renderApp('/')
    await screen.findByText('Created today')
    expect(document.querySelectorAll('.today-strip > li')).toHaveLength(3)
    first.unmount()
    vi.unstubAllGlobals()
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': { ...emptyDashboard, unassigned_open_jobs: 2 },
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/customers/birthdays': { items: [] },
    })
    renderApp('/')
    await screen.findByText('Unassigned open jobs')
    expect(document.querySelectorAll('.today-strip > li')).toHaveLength(4)
  })
})
