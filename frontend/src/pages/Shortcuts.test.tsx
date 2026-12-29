import { afterEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, within } from '@testing-library/react'
import { adminUser, emptyDashboard, emptyQueue, employeeUser, jsonResponse, renderApp, renderWithProviders, stubFetch } from '../test/utils'
import { category, customerSummary, page, service } from '../test/fixtures'
import { VehicleFormDialog } from '../components/VehicleFormDialog'

afterEach(() => vi.unstubAllGlobals())

const tileLink = (label: string) => within(screen.getByRole('main')).getByRole('link', { name: new RegExp(`^${label}: \\d+`) }).getAttribute('href')

describe('dashboard links', () => {
  const queue = { ...emptyQueue, unassigned_jobs: 3, jobs_overpaid: 1 }
  const dashboard = { ...emptyDashboard, unassigned_open_jobs: 2 }

  it('links each tile to the list that already has a matching filter', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/dashboard': dashboard, 'GET /api/v1/work-queue': queue })
    renderApp('/')
    await screen.findByText('Documents to review')
    await screen.findByText('Pending')
    expect(tileLink('Overdue')).toBe('/jobs?due=overdue')
    expect(tileLink('Due today')).toBe('/jobs?due=today')
    expect(tileLink('Documents to review')).toBe('/documents')
    expect(tileLink('Jobs missing documents')).toBe('/jobs?readiness=missing_documents')
    expect(tileLink('Jobs with all documents ready')).toBe('/jobs?readiness=ready_to_submit')
    expect(tileLink('Follow-ups due')).toBe('/jobs?follow_up_due=true')
    expect(tileLink('Jobs with balance due')).toBe('/jobs?payment=due')
    expect(tileLink('Money to give back')).toBe('/jobs?payment=overpaid')
    expect(tileLink('Unassigned jobs')).toBe('/jobs?unassigned=1')
    expect(tileLink('Unassigned open jobs')).toBe('/jobs?unassigned=1')
    expect(tileLink('Unread notifications')).toBe('/notifications')
    expect(tileLink('Reminders to send')).toBe('/reminders')
    expect(tileLink('Pending')).toBe('/jobs?status=pending')
    // Pending is the only open status now: the old status tiles are gone.
    expect(screen.queryByText('In progress')).toBeNull()
    expect(screen.queryByText('Waiting for documents')).toBeNull()
    expect(screen.queryByText('Submitted')).toBeNull()
    expect(screen.queryByText('Jobs ready to resume')).toBeNull()
  })

  it('puts the number (and the attention flag) in the link name', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/dashboard': dashboard, 'GET /api/v1/work-queue': queue })
    renderApp('/')
    await screen.findByText('Pending')
    const main = within(screen.getByRole('main'))
    expect(main.getByRole('link', { name: 'Overdue: 2, needs attention' })).toBeTruthy()
    expect(main.getByRole('link', { name: 'Due today: 1' })).toBeTruthy()
    expect(main.getByRole('link', { name: 'Documents to review: 5' })).toBeTruthy()
  })

  it('leaves tiles without a matching list filter as plain numbers', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/dashboard': dashboard, 'GET /api/v1/work-queue': queue })
    renderApp('/')
    await screen.findByText('Documents to review')
    await screen.findByText('Pending')
    for (const label of ['Created today', 'Completed today', 'Completed this month']) {
      expect(screen.getByText(label), label).toBeTruthy()
      expect(screen.queryByRole('link', { name: new RegExp(`^${label}`) }), label).toBeNull()
    }
  })

  it('opens the Vehicle readings list from the vehicle readings tile', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/dashboard': dashboard, 'GET /api/v1/work-queue': queue })
    renderApp('/')
    const link = await screen.findByRole('link', { name: /^Vehicle readings to check/ })
    expect(link.getAttribute('href')).toBe('/documents?view=readings')
  })

  it('does not show the admin-only unassigned tiles to an employee', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue })
    renderApp('/')
    await screen.findByText('Documents to review')
    await screen.findByText('Pending')
    expect(screen.queryByText('Unassigned jobs')).toBeNull()
    expect(screen.queryByText('Unassigned open jobs')).toBeNull()
  })

  it('has one New Job button, in the header, and no second one on the page', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue })
    renderApp('/')
    const button = await screen.findByRole('link', { name: 'New Job' })
    expect(button.getAttribute('href')).toBe('/jobs/new')
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: 'New Job' })).toBe(button)
    await screen.findByText('Pending')
    expect(within(screen.getByRole('main')).queryByRole('link', { name: /^New job$/i })).toBeNull()
  })

  it('has no second New job button on the Jobs page either', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/users': page([employeeUser]), 'GET /api/v1/jobs': page([]) })
    renderApp('/jobs')
    await screen.findByRole('heading', { name: 'Jobs' })
    expect(await screen.findByText(/No jobs yet/)).toBeTruthy()
    expect(within(screen.getByRole('main')).queryByRole('link', { name: /^New job$/i })).toBeNull()
    expect(screen.getAllByRole('link', { name: /^New job$/i })).toHaveLength(1)
  })

  it('opens the Jobs list with the filter a tile links to', async () => {
    const seen: URLSearchParams[] = []
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': dashboard,
      'GET /api/v1/work-queue': queue,
      'GET /api/v1/users': page([adminUser]),
      'GET /api/v1/jobs': (u: URL) => {
        seen.push(u.searchParams)
        return jsonResponse(200, page([]))
      },
    })
    renderApp('/jobs?due=overdue')
    await screen.findByRole('heading', { name: 'Jobs' })
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(seen[0].get('due')).toBe('overdue')
  })
})

describe('customers list: New job', () => {
  it('has a row action that starts a job for that customer', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([customerSummary]) })
    renderApp('/customers')
    const link = await screen.findByRole('link', { name: 'New job: Ravi Kumar' })
    expect(link.getAttribute('href')).toBe('/jobs/new?customer_id=7')
  })

  it('opens New job with that customer already chosen', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers/7': { ...customerSummary, phone: '9876543210' },
      'GET /api/v1/services': [service],
      'GET /api/v1/service-categories': [category],
    })
    renderApp('/jobs/new?customer_id=7')
    expect(await screen.findByText(/Ravi Kumar/)).toBeTruthy()
  })
})

describe('names and hints', () => {
  it('explains the difference between Reminders and Notifications on both pages', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/reminders': page([]), 'GET /api/v1/notifications': page([], { unread: 0 }), 'GET /api/v1/notifications/unread-count': { unread: 0 } })
    const first = renderApp('/reminders')
    expect(await screen.findByText(/Reminders are vehicle dates you need to chase with the customer/)).toBeTruthy()
    first.unmount()
    renderApp('/notifications')
    expect(await screen.findByText(/Notifications tell you what has happened in the system/)).toBeTruthy()
  })

  it('tells an employee they will be responsible for a vehicle they add, and not an admin', () => {
    const mode = { kind: 'create' as const, customer: { id: 7, name: 'Ravi Kumar', phone: '9876543210' } }
    stubFetch({ 'GET /api/v1/users': page([adminUser]) })
    const first = renderWithProviders(<VehicleFormDialog mode={mode} isAdmin={false} meId={2} onClose={() => {}} onSaved={() => {}} />)
    expect(screen.getByText('You will be responsible for this vehicle.')).toBeTruthy()
    first.unmount()
    renderWithProviders(<VehicleFormDialog mode={mode} isAdmin meId={1} onClose={() => {}} onSaved={() => {}} />)
    expect(screen.queryByText('You will be responsible for this vehicle.')).toBeNull()
    expect(screen.getByLabelText('Responsible')).toBeTruthy()
  })

  it('shows an employee "Exports" in the nav and no admin-only notice', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/exports': page([]) })
    renderApp('/reports')
    expect(await screen.findByRole('heading', { name: 'Exports', level: 1 })).toBeTruthy()
    const nav = screen.getByRole('navigation', { name: 'Main' })
    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    expect(within(nav).getByRole('link', { name: 'Exports' })).toBeTruthy()
    expect(screen.queryByText(/Reports are for admins/)).toBeNull()
  })

  it('uses "mobile number" for a customer without one', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([{ ...customerSummary, phone_masked: null }]) })
    renderApp('/customers')
    expect(await screen.findByRole('columnheader', { name: 'Mobile number' })).toBeTruthy()
  })
})

describe('catalogue empty states', () => {
  const base = {
    'GET /api/v1/auth/me': adminUser,
    'GET /api/v1/service-categories': [],
    'GET /api/v1/document-types': [],
  }

  it('says none exist yet when the catalogue is empty', async () => {
    stubFetch({ ...base, 'GET /api/v1/services': [] })
    renderApp('/services')
    expect(await screen.findByText('No services yet. Use "Add service" to add the first one.')).toBeTruthy()
  })

  it('says none match the filters when there are services but the filters hide them all', async () => {
    stubFetch({ ...base, 'GET /api/v1/services': [{ ...service, is_active: true }] })
    renderApp('/services?active=false')
    expect(await screen.findByText('No services match these filters.')).toBeTruthy()
    expect(screen.queryByText(/No services yet/)).toBeNull()
  })

  it('does the same for categories and document types', async () => {
    stubFetch({ ...base, 'GET /api/v1/services': [] })
    const first = renderApp('/services?tab=categories')
    expect(await screen.findByText(/No categories yet\./)).toBeTruthy()
    first.unmount()
    renderApp('/services?tab=document-types')
    expect(await screen.findByText(/No document types yet\./)).toBeTruthy()
  })
})
