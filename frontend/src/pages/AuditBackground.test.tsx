import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { page } from '../test/fixtures'
import { overviewPoll } from '../lib/admin'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'visibilityState')
  overviewPoll.ms = 30_000
})

type Fetch = ReturnType<typeof stubFetch>
const calls = (fn: Fetch, method: string, path: string) =>
  fn.mock.calls
    .filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === path && ((i as RequestInit | undefined)?.method ?? 'GET') === method)
    .map(([u, i]) => ({ url: new URL(String(u), 'http://localhost'), init: (i ?? {}) as RequestInit }))
const setTabVisibility = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}
const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)))

const entry = (over: Record<string, unknown> = {}) => ({
  id: 1,
  action: 'customer_updated',
  entity_type: 'customer',
  entity_id: 7,
  user: { id: 1, name: 'Asha Admin' },
  details: { fields: ['phone'], phone: { old: 'XXXXXX3210', new: 'XXXXXX9999' } },
  created_at: '2026-11-28T05:00:00Z',
  ...over,
})

describe('audit log', () => {
  function setup(extra: Record<string, unknown> = {}) {
    return stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/users': page([adminUser, employeeUser]),
      'GET /api/v1/audit-logs': page([entry(), entry({ id: 2, action: 'login_failed', entity_type: 'user', entity_id: null, user: null, details: null })], { page_size: 50 }),
      ...extra,
    })
  }

  it('sends the filters from the URL and writes new ones back', async () => {
    const fn = setup()
    const { router } = renderApp('/audit-log?user_id=2&action=job_created&entity_type=job&entity_id=15&from=2026-11-01&to=2026-11-30&page=3')
    await screen.findByText('customer_updated')
    const q = calls(fn, 'GET', '/api/v1/audit-logs')[0].url.searchParams
    expect(Object.fromEntries(q)).toEqual({
      page: '3',
      page_size: '50',
      user_id: '2',
      action: 'job_created',
      entity_type: 'job',
      entity_id: '15',
      date_from: '2026-11-01',
      date_to: '2026-11-30',
    })
    await user.selectOptions(screen.getByLabelText('Who'), '1')
    expect(router.state.location.search).toContain('user_id=1')
    expect(router.state.location.search).not.toContain('page=')
    const action = screen.getByLabelText('Action')
    await user.clear(action)
    await user.type(action, 'Login_Failed{Enter}')
    await waitFor(() => expect(router.state.location.search).toContain('action=login_failed'))
  })

  it('ignores invalid filter values in the URL instead of sending them', async () => {
    const fn = setup()
    renderApp('/audit-log?user_id=abc&action=<script>&entity_type=Job%20x&entity_id=-1&from=2026-13-45&to=yesterday&page=zz')
    await screen.findByText('customer_updated')
    expect(Object.fromEntries(calls(fn, 'GET', '/api/v1/audit-logs')[0].url.searchParams)).toEqual({ page: '1', page_size: '50' })
  })

  it('does not ask the server for an impossible date range', async () => {
    const fn = setup()
    renderApp('/audit-log?from=2026-11-30&to=2026-11-01')
    expect((await screen.findByRole('alert')).textContent).toBe('The start date is after the end date.')
    await sleep(50)
    expect(calls(fn, 'GET', '/api/v1/audit-logs')).toHaveLength(0)
  })

  it('refuses more than a year at a time', async () => {
    const fn = setup()
    renderApp('/audit-log?from=2025-01-01&to=2026-01-02')
    expect((await screen.findByRole('alert')).textContent).toBe('Choose at most one year at a time.')
    expect(calls(fn, 'GET', '/api/v1/audit-logs')).toHaveLength(0)
  })

  it('shows details exactly as sent, masked values stay masked, and never asks to reveal', async () => {
    const fn = setup()
    renderApp('/audit-log')
    await screen.findByText('customer_updated')
    const row = screen.getByText('customer_updated').closest('tr') as HTMLElement
    expect(within(row).getByText('XXXXXX3210')).toBeTruthy()
    expect(within(row).getByText('XXXXXX9999')).toBeTruthy()
    expect(within(row).getAllByText('phone')).toHaveLength(2) // the changed field and its old and new values
    expect(within(row).getByRole('link', { name: /Open customer 7/ }).getAttribute('href')).toBe('/customers/7')
    expect(screen.queryByRole('button', { name: /reveal/i })).toBeNull()
    expect(fn.mock.calls.every(([u]) => !String(u).includes('reveal'))).toBe(true)
    const system = screen.getByText('login_failed').closest('tr') as HTMLElement
    expect(within(system).getByText('System')).toBeTruthy()
    expect(within(system).getByText('No details')).toBeTruthy()
  })

  it('renders details as text, never as markup', async () => {
    setup({ 'GET /api/v1/audit-logs': page([entry({ details: { note: '<img src=x onerror=alert(1)>' } })]) })
    const { container } = renderApp('/audit-log')
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
  })

  it('shows the server error with a retry', async () => {
    setup({ 'GET /api/v1/audit-logs': jsonResponse(500, { detail: 'Server broke.' }) })
    renderApp('/audit-log')
    expect((await screen.findByRole('alert')).textContent).toMatch(/Server broke\./)
  })
})

describe('background work', () => {
  const overview = {
    checked_at: '2026-11-28T05:00:00Z',
    healthy: false,
    problems: ['No worker has reported for 10 minutes.'],
    warnings: ['2 scans could not be read.'],
    workers: [{ worker_name: 'worker-1', state: 'not_reporting', started_at: '2026-11-28T01:00:00Z', last_seen_at: '2026-11-28T04:50:00Z', last_active_at: null, stopped_at: null, tasks_done: 12 }],
    queue: [{ task_type: 'document_ocr', queued: 3, due: 2, running: 1, failed_last_day: 4, succeeded_last_day: 20, oldest_due_seconds: 90 }],
    daily_jobs: [{ name: 'reminders', label: 'Expiry reminders', last_business_date: '2026-11-28', last_ran_at: '2026-11-28T03:00:00Z', ran_today: true }],
  }
  const task = (over: Record<string, unknown> = {}) => ({
    id: 5,
    task_type: 'report_export',
    idempotency_key: 'k5',
    payload: { kind: 'collections' },
    status: 'failed',
    attempts: 3,
    max_attempts: 3,
    timeout_seconds: 60,
    run_after: '2026-11-28T05:00:00Z',
    last_error: 'Disk full',
    result: null,
    created_by: 1,
    created_at: '2026-11-28T05:00:00Z',
    updated_at: '2026-11-28T05:00:00Z',
    finished_at: '2026-11-28T05:01:00Z',
    ...over,
  })
  function setup(tasks: object[], extra: Record<string, unknown> = {}) {
    return stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/tasks/overview': overview,
      'GET /api/v1/tasks': () => jsonResponse(200, page(tasks)),
      ...extra,
    })
  }

  it('shows queue health, problems, workers and daily jobs', async () => {
    setup([])
    renderApp('/background')
    expect((await screen.findByText('Background work needs attention.')).textContent).toBeTruthy()
    expect(screen.getByText('No worker has reported for 10 minutes.')).toBeTruthy()
    expect(screen.getByText('2 scans could not be read.')).toBeTruthy()
    const workers = screen.getByRole('table', { name: 'Workers' })
    expect(within(workers).getByText('Not reporting (may have crashed)')).toBeTruthy()
    const queue = screen.getByRole('table', { name: 'Queue by kind of work' })
    expect(within(queue).getByText('Reading a document (OCR)')).toBeTruthy()
    expect(within(screen.getByRole('table', { name: 'Daily jobs' })).getByText('Expiry reminders')).toBeTruthy()
    expect(await screen.findByText('No background tasks yet.')).toBeTruthy()
  })

  it('polls the overview only while the tab is visible and stops when the page is left', async () => {
    overviewPoll.ms = 25
    const fn = setup([])
    const { unmount } = renderApp('/background')
    await screen.findByText('Background work needs attention.')
    const count = () => calls(fn, 'GET', '/api/v1/tasks/overview').length
    await waitFor(() => expect(count()).toBeGreaterThanOrEqual(3))

    setTabVisibility('hidden')
    await sleep(30) // let an in-flight request finish
    const hiddenAt = count()
    await sleep(200)
    expect(count()).toBe(hiddenAt) // nothing while hidden

    setTabVisibility('visible')
    await waitFor(() => expect(count()).toBeGreaterThan(hiddenAt))

    unmount()
    await sleep(30)
    const leftAt = count()
    await sleep(200)
    expect(count()).toBe(leftAt) // nothing after leaving
  })

  it('offers Retry only for failed tasks that can be retried here', async () => {
    setup([
      task({ id: 5 }),
      task({ id: 6, status: 'succeeded', last_error: null }),
      task({ id: 7, status: 'running' }),
      task({ id: 8, status: 'queued' }),
      task({ id: 9, task_type: 'document_ocr', payload: { document_id: 44 } }),
    ])
    renderApp('/background')
    const table = await screen.findByRole('table', { name: /Background tasks/ })
    const rowOf = (id: number) => within(table).getByText(String(id), { selector: 'td' }).closest('tr') as HTMLElement
    expect(within(rowOf(5)).getByRole('button', { name: /Retry/ })).toBeTruthy()
    for (const id of [6, 7, 8, 9]) expect(within(rowOf(id)).queryByRole('button', { name: /Retry/ })).toBeNull()
    // A failed document-reading task is retried from its document.
    expect(within(rowOf(9)).getByRole('link', { name: /Open the document to retry/ }).getAttribute('href')).toBe('/documents/44')
  })

  it('retries a failed task, refreshes the list and moves focus to the confirmation', async () => {
    let retried = false
    const fn = stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/tasks/overview': overview,
      'GET /api/v1/tasks': () => jsonResponse(200, page([retried ? task({ status: 'queued', last_error: null }) : task()])),
      'POST /api/v1/tasks/5/retry': () => {
        retried = true
        return jsonResponse(200, task({ status: 'queued' }))
      },
    })
    renderApp('/background')
    await user.click(await screen.findByRole('button', { name: /Retry: task 5/ }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/tasks/5/retry')).toHaveLength(1))
    const notice = await screen.findByText('Task 5 is back in the queue.')
    expect(document.activeElement).toBe(notice)
    await waitFor(() => expect(screen.queryByRole('button', { name: /Retry: task 5/ })).toBeNull())
    expect(screen.getByText('Waiting', { selector: '.status-text' })).toBeTruthy()
    expect(calls(fn, 'GET', '/api/v1/tasks').length).toBeGreaterThanOrEqual(2)
  })

  it('shows the server reason when a retry is refused', async () => {
    setup([task()], { 'POST /api/v1/tasks/5/retry': jsonResponse(422, { detail: 'Only failed tasks can be retried (this one is running).' }) })
    renderApp('/background')
    await user.click(await screen.findByRole('button', { name: /Retry: task 5/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Only failed tasks can be retried/)
  })

  it('filters tasks by status and kind from the URL, ignoring bad values', async () => {
    const fn = setup([])
    renderApp('/background?status=failed&type=report_export')
    await screen.findByText('No tasks match these filters.')
    const q = calls(fn, 'GET', '/api/v1/tasks')[0].url.searchParams
    expect(q.get('status')).toBe('failed')
    expect(q.get('task_type')).toBe('report_export')
    vi.unstubAllGlobals()
    const fn2 = setup([])
    renderApp('/background?status=nope&type=<b>')
    await waitFor(() => expect(calls(fn2, 'GET', '/api/v1/tasks').length).toBeGreaterThan(0))
    expect(calls(fn2, 'GET', '/api/v1/tasks')[0].url.searchParams.has('status')).toBe(false)
    expect(calls(fn2, 'GET', '/api/v1/tasks')[0].url.searchParams.has('task_type')).toBe(false)
  })

  it('opens a task from GET /tasks/{id}', async () => {
    const fn = setup([task()], { 'GET /api/v1/tasks/5': task({ result: { rows: 10 } }) })
    renderApp('/background')
    await user.click(await screen.findByRole('button', { name: /Details: task 5/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Task 5' })
    expect(await within(dialog).findByText('collections')).toBeTruthy()
    expect(within(dialog).getByText('10')).toBeTruthy()
    expect(calls(fn, 'GET', '/api/v1/tasks/5')).toHaveLength(1)
  })

  it('keeps employees away', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': employeeUser })
    renderApp('/background')
    expect(await screen.findByRole('heading', { name: 'Admins only' })).toBeTruthy()
    expect(calls(fn, 'GET', '/api/v1/tasks/overview')).toHaveLength(0)
  })
})
