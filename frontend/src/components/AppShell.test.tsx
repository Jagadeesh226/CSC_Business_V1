import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CENTRE_NAME } from '../config'
import { adminUser, emptyDashboard, emptyQueue, employeeUser, renderApp, stubFetch } from '../test/utils'

afterEach(() => vi.unstubAllGlobals())

describe('user menu', () => {
  it('is a disclosure: no menu role claim, Escape closes it and returns focus to the button', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue })
    renderApp('/')
    const toggle = await screen.findByRole('button', { name: /Ravi Employee/ })
    expect(toggle.getAttribute('aria-haspopup')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('link', { name: 'Change password' })).toBeTruthy()
    await userEvent.tab()
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Change password' }))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('link', { name: 'Change password' })).toBeNull()
    expect(document.activeElement).toBe(toggle)
  })
})

describe('top navigation', () => {
  const routes = { 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue }

  it('shows a short row of tabs, each with an icon, and the rest under More for employees', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...routes })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Home', 'Customers', 'Jobs', 'Departments', 'Documents', 'Vehicles', 'Payments', 'Leaderboard', 'New Job',
    ])
    for (const link of within(nav).getAllByRole('link')) {
      const icon = link.querySelector('svg')
      expect(icon, link.textContent ?? '').toBeTruthy()
      expect(icon?.getAttribute('aria-hidden')).toBe('true')
    }
    expect(within(nav).getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBe('page')
    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    const more = nav.querySelector('#more-menu') as HTMLElement
    expect(within(more).getAllByRole('link').map((l) => l.textContent)).toEqual(['Reminders', 'Electricity bills', 'Notifications', 'Exports'])
    await userEvent.keyboard('{Escape}')
    expect(nav.querySelector('#more-menu')).toBeNull()
    expect(document.activeElement).toBe(within(nav).getByRole('button', { name: 'More' }))
  })

  it('puts New Job last as a filled button, and gives admins the admin items under More', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, ...routes })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    const links = within(nav).getAllByRole('link')
    expect(links.slice(-3).map((l) => l.textContent)).toEqual(['Leaderboard', 'Employees', 'New Job'])
    const last = links[links.length - 1]
    expect(last.getAttribute('href')).toBe('/jobs/new')
    expect(last.className).toContain('nav-new-job-link')
    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    const more = nav.querySelector('#more-menu') as HTMLElement
    expect(within(more).getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Reminders', 'Electricity bills', 'Notifications', 'Reports & Exports', 'Service catalogue', 'Users', 'Audit log', 'Background work', 'Settings',
    ])
  })

  it('makes the centre name a link to the home page', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...routes, 'GET /api/v1/customers': { items: [], total: 0, page: 1, page_size: 20 } })
    const { router } = renderApp('/customers')
    const title = await screen.findByRole('link', { name: CENTRE_NAME })
    expect(title.getAttribute('href')).toBe('/')
    await userEvent.click(title)
    expect(router.state.location.pathname).toBe('/')
  })

  it('shows an initials avatar in the header and keeps the role in the button name', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...routes })
    renderApp('/')
    const toggle = await screen.findByRole('button', { name: /Ravi Employee/ })
    expect(toggle.querySelector('.avatar')?.textContent).toBe('RE')
    expect(toggle.querySelector('.avatar')?.getAttribute('aria-hidden')).toBe('true')
    expect(toggle.textContent).toContain('(Employee)')
  })
})

describe('More menu focus and highlight', () => {
  const routes = { 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue }

  it('closes when keyboard focus leaves it', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...routes })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    expect(nav.querySelector('#more-menu')).toBeTruthy()
    await userEvent.tab() // Reminders
    await userEvent.tab() // Electricity bills
    await userEvent.tab() // Notifications
    await userEvent.tab() // Exports
    expect(nav.querySelector('#more-menu')).toBeTruthy()
    await userEvent.tab() // New Job: outside the menu
    expect(nav.querySelector('#more-menu')).toBeNull()
  })

  it('highlights More when the current page is one of its items', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/reminders': { items: [], total: 0, page: 1, page_size: 20, total_pages: 1 } })
    renderApp('/reminders')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    expect(within(nav).getByRole('button', { name: 'More' }).hasAttribute('data-current')).toBe(true)
  })
})

describe('area colours', () => {
  it('marks the page and each tab with its area, so headings and the active tab take that colour', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue })
    renderApp('/')
    const nav = within(await screen.findByRole('navigation', { name: 'Main' }))
    expect(document.querySelector('.shell')?.getAttribute('data-area')).toBe('home')
    expect(nav.getByRole('link', { name: 'Customers' }).getAttribute('data-area')).toBe('customers')
    expect(nav.getByRole('link', { name: 'Payments' }).getAttribute('data-area')).toBe('payments')
    expect(nav.getByRole('link', { name: 'Vehicles' }).getAttribute('data-area')).toBe('vehicles')
  })
})
