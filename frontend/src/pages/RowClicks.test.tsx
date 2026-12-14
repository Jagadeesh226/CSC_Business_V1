import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, emptyDashboard, emptyQueue, employeeUser, jsonResponse, renderWithProviders, stubFetch } from '../test/utils'
import { category, makeNotification, makeVehicle, notificationList, page, service } from '../test/fixtures'
import { DashboardPage } from './DashboardPage'
import { VehiclesPage } from './VehiclesPage'
import { NotificationsPage } from './NotificationsPage'
import { AuditLogPage } from './AuditLogPage'
import { ServicesPage } from './ServicesPage'
import { DueJobsTable } from '../components/DueJobs'

// Fake data only.
const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const recent = { id: 12, job_number: 'JOB-0012', title: 'Licence renewal', customer_name: 'Test Customer', status: 'pending', last_activity_at: '2026-11-28T05:00:00Z' }

describe('Home: recent jobs rows', () => {
  function setup() {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/dashboard': { ...emptyDashboard, recent_jobs: [recent] },
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/customers/birthdays': { items: [] },
    })
  }

  it('opens the job when the row is clicked anywhere, keeping the real link', async () => {
    setup()
    const { router } = renderWithProviders(<DashboardPage />, '/')
    const link = await screen.findByRole('link', { name: 'JOB-0012' })
    expect(link.getAttribute('href')).toBe('/jobs/12')
    const row = link.closest('tr') as HTMLElement
    expect(row.className).toContain('row-link')
    await user.click(within(row).getByText('Test Customer'))
    expect(router.state.location.pathname).toBe('/jobs/12')
  })

  it('has no second New job button on the page (the header has the only one)', async () => {
    setup()
    renderWithProviders(<DashboardPage />, '/')
    await screen.findByRole('link', { name: 'JOB-0012' })
    expect(screen.queryByRole('link', { name: /^New job$/i })).toBeNull()
  })
})

describe('due jobs rows', () => {
  it('open the job from anywhere on the row', async () => {
    const due = { id: 44, job_number: 'JOB-0044', title: 'PAN card', service_name: 'PAN card', status: 'pending', created_at: '2026-11-20T05:00:00Z', fees_total: '450.00', paid: '200.00', balance: '250.00' }
    const { router } = renderWithProviders(<DueJobsTable jobs={[due] as never} caption="Due jobs" />, '/dues')
    await user.click(screen.getByText('PAN card'))
    expect(router.state.location.pathname).toBe('/jobs/44')
  })
})

describe('vehicle list rows', () => {
  it('open the vehicle from anywhere on the row, but the customer link still opens the customer', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/vehicles': page([makeVehicle()], { page_size: 20 }) })
    const { router } = renderWithProviders(<VehiclesPage />, '/vehicles')
    const row = (await screen.findByRole('link', { name: 'KA01AB1234' })).closest('tr') as HTMLElement
    await user.click(within(row).getByText('MA3EXAMPLE654321'))
    expect(router.state.location.pathname).toBe('/vehicles/5')
  })

  it('leave a click on the customer link to that link', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/vehicles': page([makeVehicle()], { page_size: 20 }) })
    const { router } = renderWithProviders(<VehiclesPage />, '/vehicles')
    const row = (await screen.findByRole('link', { name: 'KA01AB1234' })).closest('tr') as HTMLElement
    await user.click(within(row).getByRole('link', { name: 'Ravi Kumar' }))
    expect(router.state.location.pathname).toBe('/customers/7')
  })
})

describe('notification cards', () => {
  it('follow the link (and mark the notification read) when the card is clicked', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/notifications': notificationList([makeNotification()], 1),
      'POST /api/v1/notifications/301/read': { marked: 1 },
    })
    const { router } = renderWithProviders(<NotificationsPage />, '/notifications')
    await user.click(await screen.findByText('Licence renewal for Ravi Kumar.'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/jobs/12'))
    await waitFor(() => expect(fn.mock.calls.some(([u, i]) => String(u).endsWith('/301/read') && i?.method === 'POST')).toBe(true))
  })

  it('leave the Mark as read button alone', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/notifications': notificationList([makeNotification()], 1),
      'POST /api/v1/notifications/301/read': () => jsonResponse(200, { marked: 1 }),
    })
    const { router } = renderWithProviders(<NotificationsPage />, '/notifications')
    await user.click(await screen.findByRole('button', { name: /Mark as read/ }))
    expect(router.state.location.pathname).toBe('/notifications')
  })
})

describe('audit log rows', () => {
  it('open the record the entry is about, and rows without a record do nothing', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/users': page([adminUser, employeeUser]),
      'GET /api/v1/audit-logs': page(
        [
          { id: 1, action: 'customer_updated', entity_type: 'customer', entity_id: 7, user: { id: 1, name: 'Asha Admin' }, details: null, created_at: '2026-11-28T05:00:00Z' },
          { id: 2, action: 'login_failed', entity_type: 'user', entity_id: null, user: null, details: null, created_at: '2026-11-28T05:00:00Z' },
        ],
        { page_size: 50 },
      ),
    })
    const { router } = renderWithProviders(<AuditLogPage />, '/audit-log')
    await user.click(await screen.findByText('login_failed'))
    expect(router.state.location.pathname).toBe('/audit-log')
    await user.click(screen.getByText('customer_updated'))
    expect(router.state.location.pathname).toBe('/customers/7')
  })
})

describe('service catalogue rows', () => {
  it('open the service from anywhere on the row, but Edit opens its dialog only', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/service-categories': [category],
      'GET /api/v1/services': [service],
      'GET /api/v1/document-types': [],
    })
    const { router } = renderWithProviders(<ServicesPage />, '/services')
    const table = await screen.findByRole('table', { name: 'Services' })
    await user.click(within(table).getByRole('button', { name: /Edit/ }))
    expect(router.state.location.pathname).toBe('/services')
    expect(await screen.findByRole('dialog')).toBeTruthy()
    await user.keyboard('{Escape}')
    await user.click(within(table).getByText('Fixed ₹250.00'))
    expect(router.state.location.pathname).toBe('/services/3')
  })
})
