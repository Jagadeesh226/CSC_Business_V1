import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeExport, page } from '../test/fixtures'
import { EXPORT_POLL_MS } from '../components/ExportsSection'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const calls = (fn: ReturnType<typeof stubFetch>, method: string, path: string) =>
  fn.mock.calls.filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === path && (i?.method ?? 'GET') === method)
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body))
const spies: { mockRestore: () => void }[] = []
afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()))
const department = (id: number, name: string, is_active = true) => ({ id, name, code: `D${id}`, description: null, is_active, sort_order: id, tab: 'departments', logo_version: null, recent_job_count: 0 })
const base = {
  'GET /api/v1/auth/me': employeeUser,
  'GET /api/v1/service-categories': [department(3, 'Old schemes', false), department(4, 'Police'), department(6, 'RTO Vahan')],
}

describe('requesting an export', () => {
  it('shows the limits (nothing is masked), and employees can use it', async () => {
    stubFetch({ ...base, 'GET /api/v1/exports': page([]) })
    renderApp('/reports')
    expect(await screen.findByRole('heading', { name: 'Exports' })).toBeTruthy()
    expect(screen.queryByText(/masked/i)).toBeNull()
    expect(screen.getByText(/3 exports waiting at a time, 20 a day, 50,000 rows each/)).toBeTruthy()
    expect(screen.getByText(/kept for 24 hours/)).toBeTruthy()
    expect(await screen.findByText('You have not asked for any exports yet.')).toBeTruthy()
  })

  it('sends the vehicles filters, then confirms and moves focus to the confirmation', async () => {
    const fn = stubFetch({
      ...base,
      'GET /api/v1/exports': page([]),
      'POST /api/v1/exports': () => jsonResponse(202, makeExport({ status: 'queued', row_count: null, filename: null, expires_at: null })),
      'GET /api/v1/notifications': { items: [], unread: 0, total: 0, page: 1, page_size: 1, total_pages: 0 },
    })
    renderApp('/reports')
    await screen.findByText('You have not asked for any exports yet.')
    await user.type(screen.getByLabelText('Valid dates within (days)'), '30')
    await user.click(screen.getByRole('checkbox', { name: /Include inactive vehicles/ }))
    await user.click(screen.getByRole('button', { name: 'Request export' }))
    const status = await screen.findByText(/Your vehicles export is being made/)
    await waitFor(() => expect(document.activeElement).toBe(status))
    expect(calls(fn, 'POST', '/api/v1/exports')).toHaveLength(1)
    expect(bodyOf(calls(fn, 'POST', '/api/v1/exports')[0])).toEqual({ kind: 'vehicles', category: null, due_within_days: 30, include_inactive: true, include_whatsapp: false })
    await waitFor(() => expect(calls(fn, 'GET', '/api/v1/exports').length).toBeGreaterThan(1)) // the list is refreshed
  })

  it('asks for the vehicles of one category, and only for vehicles', async () => {
    const fn = stubFetch({ ...base, 'GET /api/v1/exports': page([]), 'POST /api/v1/exports': () => jsonResponse(202, makeExport()) })
    renderApp('/reports')
    await screen.findByText('You have not asked for any exports yet.')
    const category = screen.getByLabelText('Category') as HTMLSelectElement
    expect(category.value).toBe('') // every category until one is chosen
    expect(within(category).getAllByRole('option').map((o) => o.textContent)).toEqual(['Any', 'Two-wheeler', 'Private four-wheeler', 'Commercial', 'Other'])
    await user.selectOptions(category, 'commercial')
    await user.click(screen.getByRole('button', { name: 'Request export' }))
    await screen.findByText(/Your vehicles export is being made/)
    expect(bodyOf(calls(fn, 'POST', '/api/v1/exports')[0])).toEqual({ kind: 'vehicles', category: 'commercial', due_within_days: null, include_inactive: false, include_whatsapp: false })
    await user.selectOptions(screen.getByLabelText('Export'), 'jobs')
    expect(screen.queryByLabelText('Category')).toBeNull()
  })

  it('sends the jobs filters', async () => {
    const fn = stubFetch({ ...base, 'GET /api/v1/exports': page([]), 'POST /api/v1/exports': () => jsonResponse(202, makeExport({ kind: 'jobs' })) })
    renderApp('/reports')
    await screen.findByText('You have not asked for any exports yet.')
    await user.selectOptions(screen.getByLabelText('Export'), 'jobs')
    expect(screen.queryByLabelText('Valid dates within (days)')).toBeNull()
    await user.selectOptions(screen.getByLabelText('Status'), 'completed')
    await user.selectOptions(screen.getByLabelText('Payment'), 'due')
    await user.click(screen.getByRole('checkbox', { name: /nobody is assigned/ }))
    await user.click(screen.getByRole('checkbox', { name: /follow-up due/ }))
    expect(screen.queryByRole('option', { name: 'In progress' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Request export' }))
    await screen.findByText(/Your jobs export is being made/)
    expect(bodyOf(calls(fn, 'POST', '/api/v1/exports')[0])).toEqual({ kind: 'jobs', category_id: null, status: 'completed', readiness: null, due: null, payment: 'due', unassigned: true, follow_up_due: true })
  })

  it('asks for the jobs of one department, and employees may too', async () => {
    const fn = stubFetch({ ...base, 'GET /api/v1/exports': page([]), 'POST /api/v1/exports': () => jsonResponse(202, makeExport({ kind: 'jobs' })) })
    renderApp('/reports')
    await screen.findByText('You have not asked for any exports yet.')
    expect(screen.queryByLabelText('Department')).toBeNull() // vehicles have none
    expect(calls(fn, 'GET', '/api/v1/service-categories')).toHaveLength(0)
    await user.selectOptions(screen.getByLabelText('Export'), 'jobs')
    await screen.findByRole('option', { name: 'Police' })
    const select = screen.getByLabelText('Department') as HTMLSelectElement
    expect(select.value).toBe('') // every department until one is chosen
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Any', 'Police', 'RTO Vahan', 'Old schemes (inactive)'])
    await user.selectOptions(select, 'RTO Vahan')
    await user.click(screen.getByRole('button', { name: 'Request export' }))
    await screen.findByText(/Your jobs export is being made/)
    expect(bodyOf(calls(fn, 'POST', '/api/v1/exports')[0])).toEqual({ kind: 'jobs', category_id: 6, status: null, readiness: null, due: null, payment: null, unassigned: false, follow_up_due: false })
  })

  it('says so when the departments cannot be loaded, and still exports every job', async () => {
    const fn = stubFetch({ ...base, 'GET /api/v1/service-categories': () => jsonResponse(500, { detail: 'x' }), 'GET /api/v1/exports': page([]), 'POST /api/v1/exports': () => jsonResponse(202, makeExport({ kind: 'jobs' })) })
    renderApp('/reports')
    await screen.findByText('You have not asked for any exports yet.')
    await user.selectOptions(screen.getByLabelText('Export'), 'jobs')
    expect(await screen.findByText('The departments could not be loaded. Refresh the page.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Request export' }))
    await screen.findByText(/Your jobs export is being made/)
    expect(bodyOf(calls(fn, 'POST', '/api/v1/exports')[0]).category_id).toBeNull()
  })

  it('rejects a bad number of days before asking', async () => {
    const fn = stubFetch({ ...base, 'GET /api/v1/exports': page([]) })
    renderApp('/reports')
    await screen.findByText('You have not asked for any exports yet.')
    await user.type(screen.getByLabelText('Valid dates within (days)'), '400')
    await user.click(screen.getByRole('button', { name: 'Request export' }))
    expect(await screen.findByText('Enter a whole number of days from 0 to 366.')).toBeTruthy()
    expect(calls(fn, 'POST', '/api/v1/exports')).toHaveLength(0)
  })

  it.each([
    [409, 'You already have 3 exports being made; wait for one to finish.'],
    [409, 'You have asked for 20 exports today; try again tomorrow.'],
    [429, 'Too many requests. Try again later.'],
  ])('shows the server message for a %i limit answer and no success notice', async (status, detail) => {
    stubFetch({ ...base, 'GET /api/v1/exports': page([]), 'POST /api/v1/exports': () => jsonResponse(status, { detail }) })
    renderApp('/reports')
    await screen.findByText('You have not asked for any exports yet.')
    await user.click(screen.getByRole('button', { name: 'Request export' }))
    expect((await screen.findByRole('alert')).textContent).toBe(detail)
    expect(screen.queryByText(/is being made/)).toBeNull()
  })
})

describe('the list of exports', () => {
  it('shows status, rows, times, and a Download button only for a ready one', async () => {
    stubFetch({
      ...base,
      'GET /api/v1/exports': page([
        makeExport({ id: 4 }),
        makeExport({ id: 3, status: 'failed', row_count: null, filename: null, expires_at: null, failure_reason: 'More than 50,000 rows; add filters.' }),
        makeExport({ id: 2, status: 'expired', filename: 'x.xlsx', expires_at: '2026-11-28T05:01:00Z' }),
        makeExport({ id: 1, status: 'queued', row_count: null, filename: null, expires_at: null }),
      ]),
    })
    renderApp('/reports')
    const rows = (await screen.findAllByRole('row')).slice(1)
    expect(rows).toHaveLength(4)
    expect(within(rows[0]).getByText('Ready')).toBeTruthy()
    expect(within(rows[0]).getByText('120')).toBeTruthy()
    expect(within(rows[0]).getByRole('button', { name: /^Download/ })).toBeTruthy()
    expect(within(rows[1]).getByText('Failed')).toBeTruthy()
    expect(within(rows[1]).getByText(/More than 50,000 rows/)).toBeTruthy()
    expect(within(rows[1]).queryByRole('button', { name: /^Download/ })).toBeNull()
    expect(within(rows[2]).getByText('Expired')).toBeTruthy()
    expect(within(rows[2]).getByText(/file has been deleted/)).toBeTruthy()
    expect(within(rows[2]).queryByRole('button', { name: /^Download/ })).toBeNull()
    expect(within(rows[2]).getByRole('button', { name: /^Request again/ })).toBeTruthy()
    expect(within(rows[3]).getByText('Being made')).toBeTruthy()
    expect(within(rows[3]).queryByRole('button')).toBeNull()
  })

  it('says which category an export has, and asks again for the same one', async () => {
    const filters = { due_within_days: null, include_inactive: false, customer_id: null, include_whatsapp: false }
    const fn = stubFetch({
      ...base,
      'GET /api/v1/exports': page([makeExport({ id: 9, status: 'expired', filters: { ...filters, category: 'two_wheeler' } }), makeExport({ id: 8, filters })]),
      'POST /api/v1/exports': () => jsonResponse(202, makeExport({ id: 10, status: 'queued' })),
    })
    renderApp('/reports')
    const rows = (await screen.findAllByRole('row')).slice(1)
    expect(within(rows[0]).getByRole('rowheader').textContent).toBe('Vehicles Two-wheeler')
    expect(within(rows[1]).getByRole('rowheader').textContent).toBe('Vehicles') // asked for before there were categories
    await user.click(within(rows[0]).getByRole('button', { name: /^Request again: Vehicles export \(Two-wheeler\)/ }))
    await screen.findByText(/Your vehicles export is being made/)
    expect(bodyOf(calls(fn, 'POST', '/api/v1/exports')[0])).toEqual({ kind: 'vehicles', category: 'two_wheeler', ...filters })
  })

  it('says which department a jobs export has, and asks again for the same one', async () => {
    const filters = { status: null, readiness: null, due: null, payment: null, unassigned: false, follow_up_due: false }
    const fn = stubFetch({
      ...base,
      'GET /api/v1/exports': page([
        makeExport({ id: 9, kind: 'jobs', status: 'expired', filters: { ...filters, category_id: 3 } }),
        makeExport({ id: 8, kind: 'jobs', filters: { ...filters, category_id: null } }),
      ]),
      'POST /api/v1/exports': () => jsonResponse(202, makeExport({ id: 10, kind: 'jobs', status: 'queued' })),
    })
    renderApp('/reports')
    await screen.findByText('Old schemes')
    const rows = screen.getAllByRole('row').slice(1)
    expect(within(rows[0]).getByRole('rowheader').textContent).toBe('Jobs Old schemes')
    expect(within(rows[1]).getByRole('rowheader').textContent).toBe('Jobs')
    await user.click(within(rows[0]).getByRole('button', { name: /^Request again: Jobs export \(Old schemes\)/ }))
    await screen.findByText(/Your jobs export is being made/)
    expect(bodyOf(calls(fn, 'POST', '/api/v1/exports')[0])).toEqual({ kind: 'jobs', category_id: 3, ...filters })
  })

  it('treats a ready export whose time has passed as expired, with no Download', async () => {
    stubFetch({ ...base, 'GET /api/v1/exports': page([makeExport({ expires_at: '2020-01-01T00:00:00Z' })]) })
    renderApp('/reports')
    expect(await screen.findByText('Expired')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Download/ })).toBeNull()
    expect(screen.getByRole('button', { name: /^Request again/ })).toBeTruthy()
  })

  it('asks the server for the page the person chose', async () => {
    const fn = stubFetch({ ...base, 'GET /api/v1/exports': () => jsonResponse(200, page([makeExport()], { total: 15, total_pages: 2 })) })
    renderApp('/reports')
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    await waitFor(() => expect(calls(fn, 'GET', '/api/v1/exports').some(([u]) => new URL(String(u), 'http://localhost').searchParams.get('page') === '2')).toBe(true))
  })
})

describe('checking exports that are still being made', () => {
  const queued = () => jsonResponse(200, page([makeExport({ status: 'queued', row_count: null, filename: null, expires_at: null })]))
  const ready = () => jsonResponse(200, page([makeExport()]))

  it('polls at a modest interval, and stops once nothing is waiting', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let answer = queued
    const fn = stubFetch({ ...base, 'GET /api/v1/exports': () => answer() })
    renderApp('/reports')
    await screen.findByText('Being made')
    expect(EXPORT_POLL_MS).toBeGreaterThanOrEqual(3_000)
    const first = calls(fn, 'GET', '/api/v1/exports').length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EXPORT_POLL_MS - 1_500)
    })
    expect(calls(fn, 'GET', '/api/v1/exports').length).toBe(first) // not before the interval
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EXPORT_POLL_MS)
    })
    expect(calls(fn, 'GET', '/api/v1/exports').length).toBeGreaterThan(first)
    answer = ready
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EXPORT_POLL_MS * 2)
    })
    await screen.findByText('Ready')
    const final = calls(fn, 'GET', '/api/v1/exports').length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EXPORT_POLL_MS * 6)
    })
    expect(calls(fn, 'GET', '/api/v1/exports').length).toBe(final)
  })

  it('stops polling when the page is left', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const fn = stubFetch({ ...base, 'GET /api/v1/exports': queued })
    const { unmount } = renderApp('/reports')
    await screen.findByText('Being made')
    unmount()
    const n = calls(fn, 'GET', '/api/v1/exports').length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EXPORT_POLL_MS * 6)
    })
    expect(calls(fn, 'GET', '/api/v1/exports').length).toBe(n)
  })

  it('does not poll while the tab is hidden, and polls again when it is shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const fn = stubFetch({ ...base, 'GET /api/v1/exports': queued })
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    spies.push(hidden)
    renderApp('/reports')
    await screen.findByText('Being made')
    const n = calls(fn, 'GET', '/api/v1/exports').length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EXPORT_POLL_MS * 4)
    })
    expect(calls(fn, 'GET', '/api/v1/exports').length).toBe(n)
    hidden.mockReturnValue('visible')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EXPORT_POLL_MS * 2)
    })
    expect(calls(fn, 'GET', '/api/v1/exports').length).toBeGreaterThan(n)
  })
})

describe('downloading an export', () => {
  let clicked: { download: string; href: string }[]
  let revoked: string[]
  beforeEach(() => {
    clicked = []
    revoked = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:export-1'), revokeObjectURL: vi.fn((u: string) => revoked.push(u)) }))
    spies.push(
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push({ download: this.download, href: this.href })
      }),
    )
  })
  const file = (name: string) => () => new Response('PK', { status: 200, headers: { 'Content-Disposition': `attachment; filename="${name}"` } })

  it('happens only on click, and saves under the name the server gives', async () => {
    const fn = stubFetch({ ...base, 'GET /api/v1/exports': page([makeExport()]), 'GET /api/v1/exports/41/file': file('vehicles-from-server.xlsx') })
    renderApp('/reports')
    await screen.findByRole('button', { name: /^Download/ })
    expect(calls(fn, 'GET', '/api/v1/exports/41/file')).toHaveLength(0)
    expect(clicked).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: /^Download/ }))
    expect(await screen.findByText(/vehicles-from-server\.xlsx was downloaded/)).toBeTruthy()
    expect(calls(fn, 'GET', '/api/v1/exports/41/file')).toHaveLength(1)
    expect(clicked).toEqual([{ download: 'vehicles-from-server.xlsx', href: 'blob:export-1' }])
    await waitFor(() => expect(revoked).toEqual(['blob:export-1'])) // the local copy's address is freed
  })

  it('shows the 410 message and offers to request again with the same filters', async () => {
    const message = 'Your access has changed since this export was made; ask for a new one.'
    const fn = stubFetch({
      ...base,
      'GET /api/v1/exports': page([makeExport()]),
      'GET /api/v1/exports/41/file': () => jsonResponse(410, { detail: message }),
      'POST /api/v1/exports': () => jsonResponse(202, makeExport({ id: 42, status: 'queued', row_count: null, filename: null, expires_at: null })),
    })
    renderApp('/reports')
    await user.click(await screen.findByRole('button', { name: /^Download/ }))
    const row = (await screen.findByText(message)).closest('tr') as HTMLElement
    expect(clicked).toHaveLength(0)
    expect(within(row).queryByRole('button', { name: /^Download/ })).toBeNull()
    await user.click(within(row).getByRole('button', { name: /^Request again/ }))
    await screen.findByText(/Your vehicles export is being made/)
    expect(bodyOf(calls(fn, 'POST', '/api/v1/exports')[0])).toEqual({
      kind: 'vehicles',
      due_within_days: 30,
      include_inactive: false,
      customer_id: null,
      include_whatsapp: false,
    })
  })

  it('shows another failure (not found) in the row without offering a new request', async () => {
    stubFetch({
      ...base,
      'GET /api/v1/exports': page([makeExport()]),
      'GET /api/v1/exports/41/file': () => jsonResponse(404, { detail: 'Export not found.' }),
    })
    renderApp('/reports')
    await user.click(await screen.findByRole('button', { name: /^Download/ }))
    expect(await screen.findByText('Export not found.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Request again/ })).toBeNull()
  })
})

describe('requesting again', () => {
  it('does not re-send the WhatsApp column that an earlier export had, and says so', async () => {
    const fn = stubFetch({
      ...base,
      'GET /api/v1/exports': page([
        makeExport({ id: 7, status: 'expired', filters: { due_within_days: 15, include_inactive: true, customer_id: null, include_whatsapp: true } }),
      ]),
      'POST /api/v1/exports': () => jsonResponse(202, makeExport({ id: 8, status: 'queued' })),
    })
    renderApp('/reports')
    expect(await screen.findByText(/leaves out the WhatsApp link column/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /^Request again/ }))
    await screen.findByText(/Your vehicles export is being made/)
    expect(bodyOf(calls(fn, 'POST', '/api/v1/exports')[0])).toEqual({
      kind: 'vehicles',
      due_within_days: 15,
      include_inactive: true,
      customer_id: null,
      include_whatsapp: false,
    })
  })
})
