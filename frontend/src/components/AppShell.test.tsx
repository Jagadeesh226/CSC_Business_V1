import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

describe('side navigation', () => {
  const routes = { 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue }

  it('groups the links under Work, Records and Money, each link with an icon', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, ...routes })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    const groups: Record<string, string[]> = {
      Work: ['Dashboard', 'Jobs', 'Documents to review'],
      Records: ['Customers', 'Vehicles & Expiries', 'Reminders', 'Notifications'],
      Money: ['Receipts', 'Exports'],
    }
    for (const [heading, links] of Object.entries(groups)) {
      const group = within(nav).getByRole('group', { name: heading })
      expect(within(group).getAllByRole('link').map((l) => l.textContent)).toEqual(links)
    }
    expect(within(nav).queryByRole('group', { name: 'Admin' })).toBeNull()
    for (const link of within(nav).getAllByRole('link')) {
      const icon = link.querySelector('svg')
      expect(icon, link.textContent ?? '').toBeTruthy()
      expect(icon?.getAttribute('aria-hidden')).toBe('true')
    }
  })

  it('puts New Job first as a filled button, and gives admins an Admin group', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, ...routes })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    const first = within(nav).getAllByRole('link')[0]
    expect(first.textContent).toBe('New Job')
    expect(first.getAttribute('href')).toBe('/jobs/new')
    expect(first.className).toContain('nav-new-job-link')
    const admin = within(nav).getByRole('group', { name: 'Admin' })
    expect(within(admin).getAllByRole('link').map((l) => l.textContent)).toEqual(['Service catalogue', 'Users', 'Audit log', 'Background work'])
    expect(within(nav).getByRole('link', { name: 'Reports & Exports' })).toBeTruthy()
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
