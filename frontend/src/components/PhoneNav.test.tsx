import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, emptyDashboard, emptyQueue, employeeUser, renderApp, stubFetch, stubViewport } from '../test/utils'

afterEach(() => vi.unstubAllGlobals())

const home = { 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue }

describe('phone navigation', () => {
  it('puts the most used areas in a bottom bar with New Job in the middle, and no top tabs', async () => {
    stubViewport(true)
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...home })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    expect(nav.className).toBe('bottom-nav')
    expect(screen.getAllByRole('navigation', { name: 'Main' })).toHaveLength(1)
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual(['Home', 'Customers', 'New Job', 'Jobs', 'Vehicles'])
    expect(within(nav).getByRole('link', { name: 'New Job' }).getAttribute('href')).toBe('/jobs/new')
    expect(within(nav).getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBe('page')
    const more = within(nav).getByRole('button', { name: 'More' })
    expect(more.getAttribute('aria-haspopup')).toBe('dialog')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    // The header keeps search, alerts and the account button.
    const banner = screen.getByRole('banner')
    expect(within(banner).getByRole('button', { name: 'Search customers, jobs and vehicles' })).toBeTruthy()
    expect(within(banner).getByRole('link', { name: /^Alerts/ })).toBeTruthy()
    expect(within(banner).getByRole('button', { name: /Ravi Employee/ })).toBeTruthy()
  })

  it('opens the rest in a More sheet: focus moves in, Tab stays inside, Escape closes and returns focus', async () => {
    stubViewport(true)
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...home })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    const more = within(nav).getByRole('button', { name: 'More' })
    await userEvent.click(more)
    const sheet = screen.getByRole('dialog', { name: 'More' })
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(within(sheet).getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Departments', 'Documents', 'Payments', 'Leaderboard', 'Reminders', 'Electricity bills', 'Notifications', 'Exports',
    ])
    expect(document.activeElement).toBe(within(sheet).getByRole('link', { name: 'Departments' }))
    expect(document.querySelector('.shell')?.hasAttribute('inert')).toBe(true)
    // Shift+Tab from the first item wraps to the last (Close), and Tab wraps back.
    await userEvent.tab({ shift: true })
    expect(document.activeElement).toBe(within(sheet).getByRole('button', { name: 'Close' }))
    await userEvent.tab()
    expect(document.activeElement).toBe(within(sheet).getByRole('link', { name: 'Departments' }))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()
    expect(document.activeElement).toBe(more)
    expect(more.getAttribute('aria-expanded')).toBe('false')
  })

  it('goes to the chosen page and closes the sheet; More is marked while on one of its pages', async () => {
    stubViewport(true)
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      ...home,
      'GET /api/v1/reminders': { items: [], total: 0, page: 1, page_size: 20, total_pages: 1 },
    })
    const { router } = renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'More' })).getByRole('link', { name: 'Reminders' }))
    expect(router.state.location.pathname).toBe('/reminders')
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()
    const more = within(nav).getByRole('button', { name: 'More' })
    expect(more.hasAttribute('data-current')).toBe(true)
    expect(more.getAttribute('aria-current')).toBe('true')
    // Focus starts on the new page, not back on the bottom bar.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Reminders' })))
  })

  it('closes the sheet with its Close button or a tap outside it', async () => {
    stubViewport(true)
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...home })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'More' })).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()
    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    await userEvent.click(document.querySelector('.dialog-backdrop') as HTMLElement)
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()
  })

  it('gives admins the admin pages in the sheet', async () => {
    stubViewport(true)
    stubFetch({ 'GET /api/v1/auth/me': adminUser, ...home })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    expect(within(screen.getByRole('dialog', { name: 'More' })).getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Departments', 'Documents', 'Payments', 'Leaderboard', 'Employees', 'Reminders', 'Electricity bills', 'Notifications', 'Reports & Exports',
      'Service catalogue', 'Users', 'Audit log', 'Background work', 'Settings',
    ])
  })

  it('switches between the bottom bar and the top tabs when the screen size changes (rotation, resize)', async () => {
    const viewport = stubViewport(false)
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...home })
    renderApp('/')
    expect((await screen.findByRole('navigation', { name: 'Main' })).className).toBe('nav')
    viewport.set(true)
    expect(screen.getByRole('navigation', { name: 'Main' }).className).toBe('bottom-nav')
    viewport.set(false)
    const top = screen.getByRole('navigation', { name: 'Main' })
    expect(top.className).toBe('nav')
    expect(within(top).getByRole('button', { name: 'More' }).getAttribute('aria-controls')).toBe('more-menu')
  })

  it('keeps the top tabs where matchMedia is missing (older browsers)', async () => {
    vi.stubGlobal('matchMedia', undefined)
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...home })
    renderApp('/')
    expect((await screen.findByRole('navigation', { name: 'Main' })).className).toBe('nav')
  })

  it('steps out of the way while a text field has focus (the on-screen keyboard is up)', async () => {
    stubViewport(true)
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...home })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    const field = document.createElement('input')
    document.body.appendChild(field)
    try {
      act(() => field.focus())
      expect(nav.hidden).toBe(true)
      expect(document.documentElement.classList.contains('typing')).toBe(true)
      act(() => field.blur())
      await waitFor(() => expect(nav.hidden).toBe(false))
      expect(document.documentElement.classList.contains('typing')).toBe(false)
    } finally {
      field.remove()
    }
  })
})
