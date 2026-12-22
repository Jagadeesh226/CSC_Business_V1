import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { emptyDashboard, emptyQueue, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeReminder, page } from '../test/fixtures'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const reminderUrls = (fn: ReturnType<typeof stubFetch>) =>
  fn.mock.calls.map(([u]) => new URL(String(u), 'http://localhost')).filter((u) => u.pathname === '/api/v1/reminders')

describe('reminders page', () => {
  it('lists open reminders first, with links, days left and the WhatsApp link', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/reminders': page([makeReminder(), makeReminder({ id: 82, expiry_type: 'tax', days_left: 0, valid_until: '2026-11-29', whatsapp_link: null, status: 'pending' })]),
    })
    renderApp('/reminders')
    expect(await screen.findByRole('heading', { name: 'Reminders' })).toBeTruthy()
    const rows = (await screen.findAllByRole('link', { name: 'KA01AB1234' })).map((l) => l.closest('tr') as HTMLElement)
    expect(reminderUrls(fn)[0].searchParams.get('status')).toBe('open')
    expect(within(rows[0]).getByText(/21 days left/)).toBeTruthy()
    expect(within(rows[1]).getByText(/today/)).toBeTruthy()
    expect(within(rows[0]).getByRole('link', { name: /Open WhatsApp/ }).getAttribute('rel')).toBe('noopener noreferrer')
    expect(within(rows[1]).queryByRole('link', { name: /Open WhatsApp/ })).toBeNull()
    expect(within(rows[1]).getByText(/no valid Indian mobile number/)).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'KA01AB1234' })[0].getAttribute('href')).toBe('/vehicles/5')
  })

  it('shows which of the three reminders it is (20, 10 or 5 days), coloured by how close the date is', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/reminders': page([
        makeReminder({ id: 91, stage: 20, days_left: 19 }),
        makeReminder({ id: 92, stage: 10, days_left: 9, expiry_type: 'tax' }),
        makeReminder({ id: 93, stage: 5, days_left: 4, expiry_type: 'pucc' }),
        makeReminder({ id: 94, stage: null, days_left: 3, expiry_type: 'fitness' }),
      ]),
    })
    renderApp('/reminders')
    const rows = (await screen.findAllByRole('link', { name: 'KA01AB1234' })).map((l) => l.closest('tr') as HTMLElement)
    const pill = (row: HTMLElement) => row.querySelector('.reminder-stage .badge')
    expect(pill(rows[0])?.textContent).toBe('20-day reminder')
    expect(pill(rows[0])?.getAttribute('data-tone')).toBe('neutral')
    expect(pill(rows[1])?.textContent).toBe('10-day reminder')
    expect(pill(rows[1])?.getAttribute('data-tone')).toBe('warning')
    expect(pill(rows[2])?.textContent).toBe('5-day reminder')
    expect(pill(rows[2])?.getAttribute('data-tone')).toBe('danger')
    // Older reminders without a stage show no pill.
    expect(pill(rows[3])).toBeNull()
  })

  it('explains the 20, 10 and 5 day reminders and that nothing is sent until Send is pressed', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/reminders': page([]) })
    renderApp('/reminders')
    // The note is folded behind "?" but stays in the page.
    expect(await screen.findByText(/when 20, 10 and 5 days are left/)).toBeTruthy()
    expect(screen.getByText(/nothing is sent until you press Send/)).toBeTruthy()
    expect(screen.queryByText(/within 30 days/)).toBeNull()
  })

  it('sends status, document type and page, and keeps them in the URL', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/reminders': () => jsonResponse(200, page([makeReminder()], { total: 40, total_pages: 2 })),
    })
    const { router } = renderApp('/reminders')
    await screen.findByRole('link', { name: 'KA01AB1234' })
    await user.selectOptions(screen.getByLabelText('Status'), 'done')
    await waitFor(() => expect(reminderUrls(fn).at(-1)!.searchParams.get('status')).toBe('done'))
    expect(router.state.location.search).toContain('status=done')
    await user.selectOptions(screen.getByLabelText('Document'), 'fitness')
    await waitFor(() => expect(reminderUrls(fn).at(-1)!.searchParams.get('expiry_type')).toBe('fitness'))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    await waitFor(() => expect(reminderUrls(fn).at(-1)!.searchParams.get('page')).toBe('2'))
    expect(router.state.location.search).toContain('type=fitness')
    expect(router.state.location.search).toContain('page=2')
    await user.selectOptions(screen.getByLabelText('Status'), 'all')
    await waitFor(() => expect(reminderUrls(fn).at(-1)!.searchParams.has('status')).toBe(false))
    expect(reminderUrls(fn).at(-1)!.searchParams.get('expiry_type')).toBe('fitness')
    expect(reminderUrls(fn).at(-1)!.searchParams.get('page')).toBe('1') // a new filter starts at page 1
  })

  it('shows closed reminders without actions and without a link', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/reminders': page([
        makeReminder({ status: 'dismissed', whatsapp_link: null, closed_at: '2026-11-28T06:00:00Z', closed_by: { id: 2, name: 'Ravi Employee' }, close_reason: 'Vehicle sold' }),
      ]),
    })
    renderApp('/reminders?status=dismissed')
    await screen.findByRole('link', { name: 'KA01AB1234' })
    expect(screen.queryByRole('button', { name: /^Done/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Dismiss/ })).toBeNull()
    expect(screen.getByText(/Vehicle sold/)).toBeTruthy()
    expect(screen.getByText('No link (closed)')).toBeTruthy()
  })

  it('marks done from the list, refreshes it and moves focus to the confirmation', async () => {
    let closed = false
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/reminders': () => jsonResponse(200, page(closed ? [] : [makeReminder()])),
      'POST /api/v1/reminders/81/done': () => {
        closed = true
        return jsonResponse(200, makeReminder({ status: 'done' }))
      },
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/reminders')
    await user.click(await screen.findByRole('button', { name: /^Done/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Mark done' }))
    const status = await screen.findByText('Insurance reminder for KA01AB1234 marked done.')
    await waitFor(() => expect(document.activeElement).toBe(status))
    expect(JSON.parse(String(fn.mock.calls.find(([u]) => String(u).endsWith('/done'))![1]!.body))).toEqual({ note: null })
    expect(await screen.findByText('No reminders match.')).toBeTruthy()
  })

  it('is linked from the menu and from the dashboard tile', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': { ...emptyQueue, reminders_to_send: 3 },
    })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    expect(within(nav).getByRole('link', { name: 'Reminders' }).getAttribute('href')).toBe('/reminders')
    const tile = (await screen.findByText('Reminders to send')).closest('li') as HTMLElement
    expect(within(tile).getByRole('link', { name: 'Reminders to send: 3' }).getAttribute('href')).toBe('/reminders')
    expect(tile.textContent).toContain('3')
  })
})

describe('reminder links and filters', () => {
  it('links only to WhatsApp, never to another address the server sends', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/reminders': page([makeReminder({ whatsapp_link: 'https://evil.example/x' }), makeReminder({ id: 82, whatsapp_link: 'javascript:alert(1)' })]),
    })
    renderApp('/reminders')
    await screen.findAllByRole('link', { name: 'KA01AB1234' })
    expect(screen.queryByRole('link', { name: /Open WhatsApp/ })).toBeNull()
    expect(screen.getAllByText(/No link/)).toHaveLength(2)
  })

  it('ignores an unknown document type in the address', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/reminders': page([makeReminder()]) })
    renderApp('/reminders?type=bogus')
    await screen.findByRole('link', { name: 'KA01AB1234' })
    expect(reminderUrls(fn).every((u) => !u.searchParams.has('expiry_type'))).toBe(true)
  })
})
