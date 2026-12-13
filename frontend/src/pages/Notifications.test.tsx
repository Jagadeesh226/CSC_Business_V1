import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { emptyDashboard, emptyQueue, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeNotification, notificationList } from '../test/fixtures'
import { UNREAD_POLL_MS } from '../lib/notifications'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const listCalls = (fn: ReturnType<typeof stubFetch>) =>
  fn.mock.calls.map(([u]) => new URL(String(u), 'http://localhost')).filter((u) => u.pathname === '/api/v1/notifications')
const countCalls = (fn: ReturnType<typeof stubFetch>) => listCalls(fn).filter((u) => u.searchParams.get('page_size') === '1')

describe('notification bell', () => {
  it('shows the unread count in its accessible name and asks for unread items only', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/notifications': notificationList([], 3),
    })
    renderApp('/')
    const bell = await screen.findByRole('link', { name: 'Alerts, 3 unread' })
    expect(bell.getAttribute('href')).toBe('/notifications')
    expect(countCalls(fn)[0].searchParams.get('unread')).toBe('true')
  })

  it('says 0 unread, and keeps a plain name when the count cannot be loaded', async () => {
    const shell = { 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue }
    stubFetch({ ...shell, 'GET /api/v1/notifications': notificationList([], 0) })
    const first = renderApp('/')
    expect(await screen.findByRole('link', { name: 'Alerts, 0 unread' })).toBeTruthy()
    first.unmount()
    stubFetch({ ...shell, 'GET /api/v1/notifications': jsonResponse(500, { detail: 'boom' }) })
    renderApp('/')
    expect(await within(await screen.findByRole('banner')).findByRole('link', { name: 'Alerts' })).toBeTruthy()
  })

  it('shows the visible text in its name, and caps a long count at 99+', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/notifications': notificationList([], 250),
    })
    renderApp('/')
    const bell = await screen.findByRole('link', { name: 'Alerts, 250 unread' })
    expect(bell.textContent).toBe('Alerts 99+') // the real count stays in the name
    expect(bell.getAttribute('aria-label')?.startsWith(bell.textContent!.split(' ')[0])).toBe(true)
  })

  it('refreshes every minute, not before, and stops when the page is left', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let unread = 1
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/notifications': () => jsonResponse(200, notificationList([], unread)),
    })
    const { unmount } = renderApp('/')
    await screen.findByRole('link', { name: 'Alerts, 1 unread' })
    expect(UNREAD_POLL_MS).toBe(60_000)
    const first = countCalls(fn).length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNREAD_POLL_MS - 5_000)
    })
    expect(countCalls(fn).length).toBe(first)
    unread = 4
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    await screen.findByRole('link', { name: 'Alerts, 4 unread' })
    expect(countCalls(fn).length).toBe(first + 1)
    unmount()
    const afterUnmount = countCalls(fn).length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNREAD_POLL_MS * 3)
    })
    expect(countCalls(fn).length).toBe(afterUnmount)
  })

  it('refetches when the window gets focus again', async () => {
    let unread = 2
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/notifications': () => jsonResponse(200, notificationList([], unread)),
    })
    renderApp('/')
    await screen.findByRole('link', { name: 'Alerts, 2 unread' })
    const before = countCalls(fn).length
    unread = 5
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await screen.findByRole('link', { name: 'Alerts, 5 unread' })
    expect(countCalls(fn).length).toBeGreaterThan(before)
  })
})

describe('notification bell on window focus', () => {
  it('refetches when the window (not just the tab) gets focus', async () => {
    let unread = 1
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
      'GET /api/v1/notifications': () => jsonResponse(200, notificationList([], unread)),
    })
    renderApp('/')
    await screen.findByRole('link', { name: 'Alerts, 1 unread' })
    const before = countCalls(fn).length
    unread = 6
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await screen.findByRole('link', { name: 'Alerts, 6 unread' })
    expect(countCalls(fn).length).toBeGreaterThan(before)
  })
})

describe('notifications page', () => {
  const kinds = [
    makeNotification({ id: 1, kind: 'job_assigned', job_id: 12, title: 'Job note' }),
    makeNotification({ id: 2, kind: 'ocr_failed', job_id: null, document_id: 33, title: 'Document note' }),
    makeNotification({ id: 3, kind: 'vehicle_expiry', job_id: null, reminder_id: 81, title: 'Expiry note' }),
    makeNotification({ id: 4, kind: 'export_ready', job_id: null, report_export_id: 41, title: 'Export note' }),
    makeNotification({ id: 5, kind: 'task_failed', job_id: null, task_type: 'document_ocr', title: 'Task note', occurrences: 3 }),
    makeNotification({ id: 6, kind: 'lookup_captcha', job_id: null, vehicle_lookup_id: 91, title: 'Lookup note' }),
    makeNotification({ id: 8, kind: 'follow_up_due', job_id: 14, title: 'Follow-up note' }),
    makeNotification({ id: 7, kind: 'something_new', job_id: null, title: 'Mystery note', body: 'A future kind.' }),
  ]
  const base = {
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/dashboard': emptyDashboard,
    'GET /api/v1/work-queue': emptyQueue,
  }

  it('links each kind to what it is about, and shows an unknown kind as text only', async () => {
    stubFetch({ ...base, 'GET /api/v1/notifications': notificationList(kinds, 7) })
    renderApp('/notifications')
    const item = async (title: string) => (await screen.findByRole('heading', { name: new RegExp(title) })).closest('li') as HTMLElement
    expect(within(await item('Job note')).getByRole('link', { name: /Open job/ }).getAttribute('href')).toBe('/jobs/12')
    expect(within(await item('Follow-up note')).getByRole('link', { name: /Open job update/ }).getAttribute('href')).toBe('/jobs/14#update-heading')
    expect(within(await item('Document note')).getByRole('link', { name: /Open document/ }).getAttribute('href')).toBe('/documents/33')
    expect(within(await item('Expiry note')).getByRole('link', { name: /Open reminders/ }).getAttribute('href')).toBe('/reminders')
    expect(within(await item('Export note')).getByRole('link', { name: /Open exports/ }).getAttribute('href')).toBe('/reports')
    expect(within(await item('Task note')).getByRole('link', { name: /Open background work/ }).getAttribute('href')).toBe('/background')
    expect(within(await item('Task note')).getByText(/3 times/)).toBeTruthy()
    expect(within(await item('Lookup note')).getByRole('button', { name: /Open vehicle lookup/ })).toBeTruthy()
    const mystery = await item('Mystery note')
    expect(within(mystery).getByText('A future kind.')).toBeTruthy()
    expect(within(mystery).queryByRole('link')).toBeNull()
    expect(within(mystery).queryByRole('button', { name: /Open/ })).toBeNull()
  })

  it('shows relative and exact time, the unread/all filter and paging in the request', async () => {
    const fn = stubFetch({
      ...base,
      'GET /api/v1/notifications': () => jsonResponse(200, notificationList([makeNotification({ created_at: '2026-11-29T05:00:00Z' })], 1, { total: 40, total_pages: 2 })),
    })
    const { router } = renderApp('/notifications')
    expect(await screen.findByText(/29-11-2026 10:30/)).toBeTruthy() // 05:00 UTC is 10:30 in India
    expect(screen.getByText(/(ago|just now) \(/)).toBeTruthy()
    expect(listCalls(fn).find((u) => u.searchParams.get('page_size') === '20')!.searchParams.get('unread')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(listCalls(fn).at(-1)!.searchParams.get('page')).toBe('2'))
    await user.selectOptions(screen.getByLabelText('Show'), 'all')
    await waitFor(() => expect(listCalls(fn).at(-1)!.searchParams.get('unread')).toBe('false'))
    expect(listCalls(fn).at(-1)!.searchParams.get('page')).toBe('1')
    expect(router.state.location.search).toContain('show=all')
  })

  it('marks one read, refreshes the list and the count, and moves focus to the confirmation', async () => {
    let read = false
    const fn = stubFetch({
      ...base,
      'GET /api/v1/notifications': (url: URL) =>
        jsonResponse(200, url.searchParams.get('page_size') === '1' ? notificationList([], read ? 0 : 1) : notificationList(read ? [] : [makeNotification()], read ? 0 : 1)),
      'POST /api/v1/notifications/301/read': () => {
        read = true
        return jsonResponse(200, { marked: 1 })
      },
    })
    renderApp('/notifications')
    await screen.findByRole('link', { name: 'Alerts, 1 unread' })
    await user.click(await screen.findByRole('button', { name: /^Mark as read/ }))
    const status = await screen.findByText('"New job for you: JOB-0012" marked as read.')
    await waitFor(() => expect(document.activeElement).toBe(status))
    expect(await screen.findByRole('link', { name: 'Alerts, 0 unread' })).toBeTruthy()
    expect(await screen.findByText('You have no unread notifications.')).toBeTruthy()
    expect(fn.mock.calls.filter(([u, i]) => String(u).endsWith('/301/read') && i?.method === 'POST')).toHaveLength(1)
  })

  it('marks all read and refreshes counts; the button is off when nothing is unread', async () => {
    let read = false
    const fn = stubFetch({
      ...base,
      'GET /api/v1/notifications': () => jsonResponse(200, notificationList(read ? [] : [makeNotification(), makeNotification({ id: 302 })], read ? 0 : 2)),
      'POST /api/v1/notifications/read-all': () => {
        read = true
        return jsonResponse(200, { marked: 2 })
      },
    })
    renderApp('/notifications')
    await screen.findByRole('link', { name: 'Alerts, 2 unread' })
    await user.click(screen.getByRole('button', { name: 'Mark all as read' }))
    const status = await screen.findByText('2 notifications marked as read.')
    await waitFor(() => expect(document.activeElement).toBe(status))
    expect(await screen.findByRole('link', { name: 'Alerts, 0 unread' })).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Mark all as read' }) as HTMLButtonElement).disabled).toBe(true)
    expect(fn.mock.calls.filter(([u]) => String(u).endsWith('/read-all'))).toHaveLength(1)
  })

  it('marks a notification read when its link is opened, and not one that is already read', async () => {
    const fn = stubFetch({
      ...base,
      'GET /api/v1/notifications': notificationList(
        [makeNotification(), makeNotification({ id: 302, title: 'Old job', read_at: '2026-11-29T06:00:00Z' })],
        1,
      ),
      'POST /api/v1/notifications/301/read': { marked: 1 },
      'GET /api/v1/jobs/12': () => jsonResponse(404, { detail: 'gone' }),
    })
    const { router } = renderApp('/notifications')
    const link = (await screen.findAllByRole('link', { name: /Open job/ }))[0]
    expect(within(link.closest('li') as HTMLElement).getByRole('heading').textContent).toContain('New job for you')
    await user.click(link)
    await waitFor(() => expect(router.state.location.pathname).toBe('/jobs/12'))
    await waitFor(() => expect(fn.mock.calls.some(([u, i]) => String(u).endsWith('/301/read') && i?.method === 'POST')).toBe(true))
    expect(fn.mock.calls.some(([u]) => String(u).includes('/302/read'))).toBe(false)
  })

  it('sends nothing when the link of an already-read notification is opened', async () => {
    const fn = stubFetch({
      ...base,
      'GET /api/v1/notifications': notificationList([makeNotification({ read_at: '2026-11-29T06:00:00Z' })], 0),
      'GET /api/v1/jobs/12': () => jsonResponse(404, { detail: 'gone' }),
    })
    const { router } = renderApp('/notifications?show=all')
    await user.click(await screen.findByRole('link', { name: /Open job/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/jobs/12'))
    expect(screen.queryByRole('button', { name: /^Mark as read/ })).toBeNull()
    expect(fn.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(false)
  })

  it('opens the vehicle of a lookup notification and marks it read', async () => {
    const fn = stubFetch({
      ...base,
      'GET /api/v1/notifications': notificationList([makeNotification({ id: 6, kind: 'lookup_captcha', job_id: null, vehicle_lookup_id: 91, title: 'Lookup note' })], 1),
      'GET /api/v1/vehicle-lookups/91': { id: 91, vehicle_id: 5 },
      'POST /api/v1/notifications/6/read': { marked: 1 },
      'GET /api/v1/vehicles/5': () => jsonResponse(404, { detail: 'gone' }),
    })
    const { router } = renderApp('/notifications')
    await user.click(await screen.findByRole('button', { name: /Open vehicle lookup/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/vehicles/5'))
    expect(fn.mock.calls.some(([u, i]) => String(u).endsWith('/notifications/6/read') && i?.method === 'POST')).toBe(true)
  })

  it('keeps the person on the page with the server message when a lookup cannot be found', async () => {
    stubFetch({
      ...base,
      'GET /api/v1/notifications': notificationList([makeNotification({ id: 6, kind: 'lookup_captcha', job_id: null, vehicle_lookup_id: 91, title: 'Lookup note' })], 1),
      'GET /api/v1/vehicle-lookups/91': jsonResponse(404, { detail: 'Lookup not found.' }),
    })
    const { router } = renderApp('/notifications')
    await user.click(await screen.findByRole('button', { name: /Open vehicle lookup/ }))
    expect(await screen.findByText('Lookup not found.')).toBeTruthy()
    expect(router.state.location.pathname).toBe('/notifications')
  })
})
