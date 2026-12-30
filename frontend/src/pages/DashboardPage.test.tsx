import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, emptyDashboard, emptyQueue, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeJob, page } from '../test/fixtures'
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
    expect(await screen.findByText(/Showing 0 jobs \(your own jobs\)/)).toBeTruthy()
  })

  it('does not say "your own" for the whole-centre view, and flags overdue work in text', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': emptyDashboard, // overdue: 2
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/')
    expect(await screen.findByText(/Showing 0 jobs/)).toBeTruthy()
    expect(screen.queryByText(/your own jobs/)).toBeNull()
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
    await screen.findByText('Follow-ups due')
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
    await screen.findByText('Follow-ups due')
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
    await screen.findByText('Follow-ups due')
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

  it('colours only by meaning: terracotta for overdue, amber for follow-ups, green for completed this month', async () => {
    setup()
    renderApp('/')
    await screen.findByText('Documents to review')
    expect(tile('Overdue').getAttribute('data-tone')).toBe('attention')
    expect(tile('Follow-ups due').getAttribute('data-tone')).toBe('attention')
    expect(tile('Follow-ups due').getAttribute('data-kind')).toBe('follow-up')
    expect(tile('Pending').getAttribute('data-tone')).toBe('forest')
    expect(tile('Due today').getAttribute('data-tone')).toBe('forest')
    expect(tile('Completed this month').getAttribute('data-tone')).toBe('green')
    expect(tile('Documents to review').getAttribute('data-tone')).toBe('forest')
  })

  it('shows the four numbers that need someone first on the card Santa stands on, each with one link', async () => {
    setup()
    renderApp('/')
    await screen.findByText('Follow-ups due')
    const cards = [...document.querySelectorAll('.desk > .stat-cards > li')]
    expect(cards.map((c) => c.querySelector('.label')?.textContent)).toEqual(['Pending', 'Overdue', 'Follow-ups due', 'Due today'])
    expect(cards.map((c) => c.querySelector('a')?.getAttribute('href'))).toEqual(['/jobs?status=pending', '/jobs?due=overdue', '/jobs?follow_up_due=true', '/jobs?due=today'])
    expect(cards.map((c) => c.querySelector('.value')?.textContent)).toEqual(['1', '2', '3', '1'])
    expect(cards.map((c) => c.querySelectorAll('a').length)).toEqual([1, 1, 1, 1])
    // The date sits under the greeting as plain text, not a chip with an icon.
    expect(document.querySelector('.today svg')).toBeNull()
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

  it('has the six everyday pages in one row of buttons, none of them twice', async () => {
    setup()
    renderApp('/')
    const quick = await screen.findByRole('group', { name: 'Quick actions' })
    expect(within(quick).getAllByRole('link').map((a) => a.textContent)).toEqual(['New customer', 'Renewals due', 'Review documents', 'Reminders', 'Payments', 'Reports & Exports'])
    expect(hrefs(quick)).toEqual(['/customers?new=1', '/vehicles?view=expiries', '/documents', '/reminders', '/receipts', '/reports'])
    // New Job lives in the top bar only.
    expect(within(screen.getByRole('main')).queryByRole('link', { name: /new job/i })).toBeNull()
  })

  it('still leads to the departments, from the tabs', async () => {
    setup()
    renderApp('/')
    await screen.findByRole('group', { name: 'Quick actions' })
    expect(document.querySelector('a[href="/departments"]')).toBeTruthy()
  })

  it('calls the reports link Exports for employees', async () => {
    setup(employeeUser)
    renderApp('/')
    const quick = await screen.findByRole('group', { name: 'Quick actions' })
    expect(within(quick).getByRole('link', { name: 'Exports' }).getAttribute('href')).toBe('/reports')
    expect(within(quick).getAllByRole('link')).toHaveLength(6)
  })

  it('shows the same three numbers in the today strip for everyone: unassigned jobs are under Work to do', async () => {
    setup(employeeUser)
    const first = renderApp('/')
    await screen.findByText('Created today')
    expect(document.querySelectorAll('.today-strip > li')).toHaveLength(3)
    first.unmount()
    vi.unstubAllGlobals()
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': { ...emptyDashboard, unassigned_open_jobs: 2 },
      'GET /api/v1/work-queue': { ...emptyQueue, unassigned_jobs: 2 },
      'GET /api/v1/customers/birthdays': { items: [] },
    })
    renderApp('/')
    expect((await screen.findAllByText(/unassigned/i)).map((e) => e.closest('ul')?.className)).toEqual([expect.stringContaining('work-list')])
    expect(document.querySelectorAll('.today-strip > li')).toHaveLength(3)
  })
})

describe('Home: recent jobs tabs', () => {
  const recent = [
    { id: 11, job_number: 'J-0011', title: 'RC renewal', customer_name: 'Ravi Kumar', status: 'pending', last_activity_at: '2026-11-28T05:00:00Z' },
    { id: 12, job_number: 'J-0012', title: 'PAN card', customer_name: 'Sita Devi', status: 'completed', last_activity_at: '2026-11-27T05:00:00Z' },
  ]
  const overdueJob = makeJob({ id: 30, job_number: 'J-0030', title: 'Fitness renewal', status: 'pending' })

  it('shows the newest jobs on All, and asks the jobs list for Pending, Overdue and Follow-ups with real totals', async () => {
    const seen: URLSearchParams[] = []
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': { ...emptyDashboard, recent_jobs: recent },
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/customers/birthdays': { items: [] },
      'GET /api/v1/jobs': (u: URL) => {
        seen.push(u.searchParams)
        return jsonResponse(200, { ...page([overdueJob]), total: 3 })
      },
    })
    renderApp('/')
    const card = (await screen.findByRole('heading', { name: 'Recent jobs' })).closest('section') as HTMLElement
    const tabs = within(within(card).getByRole('group', { name: 'Show' }))
    expect(tabs.getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'Pending', 'Overdue', 'Follow-ups'])
    expect(within(card).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Job', 'Title', 'Customer', 'Status'])
    // All: the dashboard's newest jobs, with no made-up total.
    expect(within(card).getByText('Showing 2 jobs')).toBeTruthy()
    expect(within(card).getByRole('link', { name: 'View all jobs' }).getAttribute('href')).toBe('/jobs')
    expect(seen).toHaveLength(0)

    await userEvent.click(tabs.getByRole('button', { name: 'Pending' }))
    expect(await within(card).findByRole('link', { name: 'J-0030' })).toBeTruthy()
    expect(seen[0].get('status')).toBe('pending')
    expect(seen[0].get('page_size')).toBe('6')
    expect(within(card).getByText('Showing 1 of 3 jobs')).toBeTruthy()
    expect(within(card).getByRole('link', { name: 'View all jobs' }).getAttribute('href')).toBe('/jobs?status=pending')

    await userEvent.click(tabs.getByRole('button', { name: 'Overdue' }))
    await waitFor(() => expect(seen.some((p) => p.get('due') === 'overdue')).toBe(true))
    const overdue = seen.find((p) => p.get('due') === 'overdue') as URLSearchParams
    expect(overdue.get('sort')).toBe('urgency')
    expect(overdue.get('page_size')).toBe('6')
    expect(await within(card).findByText('Overdue', { selector: '.badge' })).toBeTruthy()
    expect(within(card).getByText('Showing 1 of 3 jobs')).toBeTruthy()
    expect(within(card).getByRole('link', { name: 'View all jobs' }).getAttribute('href')).toBe('/jobs?due=overdue')

    await userEvent.click(tabs.getByRole('button', { name: 'Follow-ups' }))
    await waitFor(() => expect(seen.some((p) => p.get('follow_up_due') === 'true')).toBe(true))
    expect(await within(card).findByText('Follow-up', { selector: '.badge' })).toBeTruthy()
    expect(within(card).getByRole('link', { name: 'View all jobs' }).getAttribute('href')).toBe('/jobs?follow_up_due=true')
    expect(tabs.getByRole('button', { name: 'Follow-ups' }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('Home: work to do', () => {
  const setup = (me: typeof adminUser | typeof employeeUser = adminUser) =>
    stubFetch({
      'GET /api/v1/auth/me': me,
      'GET /api/v1/dashboard': { ...emptyDashboard, workload: me === adminUser ? [{ user: { id: 2, name: 'Asha Rao' }, open_jobs: 4, overdue: 1, completed_this_month: 9, completed_today: 3 }] : null },
      'GET /api/v1/work-queue': emptyQueue, // only documents_to_review (5) and jobs_follow_up_due are not zero
      'GET /api/v1/customers/birthdays': { items: [] },
    })
  const rows = () => [...document.querySelectorAll('.work-list > li .label')].map((l) => l.textContent)

  it('is a list of linked rows with counts, and "Hide zeros" hides the empty ones and is remembered', async () => {
    localStorage.removeItem('csc-home-hide-zeros')
    setup()
    const first = renderApp('/')
    await screen.findByText('Documents to review')
    expect(rows()).toEqual([
      'Documents to review',
      'Reminders to send',
      'Unread notifications',
      'Jobs missing documents',
      'Jobs with all documents ready',
      'Jobs with balance due',
      'Vehicle readings to check',
    ])
    const toggle = screen.getByRole('button', { name: 'Hide zeros' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(rows()).toEqual(['Documents to review'])
    first.unmount()

    renderApp('/')
    await screen.findByText('Documents to review')
    expect(rows()).toEqual(['Documents to review'])
    await userEvent.click(screen.getByRole('button', { name: 'Hide zeros' }))
    expect(rows()).toHaveLength(7)
    expect(localStorage.getItem('csc-home-hide-zeros')).toBe('0')
    localStorage.removeItem('csc-home-hide-zeros')
  })

  it('keeps Team workload for admins, as a compact card at the end of the side column', async () => {
    setup()
    renderApp('/')
    const workload = (await screen.findByRole('heading', { name: 'Team workload' })).closest('section') as HTMLElement
    const side = document.querySelector('.home-side') as HTMLElement
    expect(side.contains(workload)).toBe(true)
    const headings = [...side.querySelectorAll('h2')].map((h) => h.textContent)
    expect(headings).toEqual(['Leaderboard today', 'Birthdays today', 'Team workload'])
    const row = within(workload).getByRole('row', { name: /Asha Rao/ })
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['3', '4', '1']) // today, pending, overdue
    expect(within(row).getByRole('link', { name: 'Asha Rao' }).getAttribute('href')).toBe('/employees/2')
    expect(within(workload).getByRole('link', { name: 'Employees' }).getAttribute('href')).toBe('/employees')
  })

  it('shows no Team workload to employees', async () => {
    setup(employeeUser)
    renderApp('/')
    await screen.findByText('Documents to review')
    expect(screen.queryByRole('heading', { name: 'Team workload' })).toBeNull()
  })
})

describe('Home: recent jobs limits', () => {
  it('shows at most six of the dashboard jobs on All, and no footer count while a tab loads', async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, job_number: `J-${100 + i}`, title: 'RC renewal', customer_name: 'Ravi Kumar', status: 'pending', last_activity_at: '2026-11-28T05:00:00Z' }))
    let release: () => void = () => {}
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': { ...emptyDashboard, recent_jobs: many },
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/customers/birthdays': { items: [] },
      'GET /api/v1/jobs': () => new Promise<Response>((resolve) => (release = () => resolve(jsonResponse(200, page([]))))),
    })
    renderApp('/')
    const card = (await screen.findByRole('heading', { name: 'Recent jobs' })).closest('section') as HTMLElement
    expect(within(card).getAllByRole('row')).toHaveLength(7) // header + 6
    expect(within(card).getByText('Showing 6 jobs')).toBeTruthy()
    await userEvent.click(within(card).getByRole('button', { name: 'Pending' }))
    expect(within(card).queryByText(/Showing/)).toBeNull()
    release()
    expect(await within(card).findByText('Showing 0 of 0 jobs')).toBeTruthy()
  })
})
