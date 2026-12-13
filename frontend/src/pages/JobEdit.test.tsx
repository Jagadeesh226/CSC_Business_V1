import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeChecklist, makeJob, noFees, page, service } from '../test/fixtures'

const user = userEvent.setup({ applyAccept: false })
afterEach(() => vi.unstubAllGlobals())

const vehicleService = { ...service, requires_vehicle: true }

function routes(me: object, job = makeJob(), extra: Record<string, unknown> = {}) {
  return {
    'GET /api/v1/auth/me': me,
    'GET /api/v1/jobs/21': job,
    'GET /api/v1/jobs': page([]),
    'GET /api/v1/jobs/21/checklist': makeChecklist(),
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/jobs/21/fees': noFees,
    'GET /api/v1/jobs/21/status-history': [],
    'GET /api/v1/jobs/21/updates': [],
    'GET /api/v1/jobs/21/payments': { items: [], summary: { fees_total: '0.00', paid: '0.00', balance: '0.00', state: 'no_fees' } },
    'GET /api/v1/users': page([employeeUser, adminUser]),
    'GET /api/v1/services': [service],
    'GET /api/v1/vehicles': page([
      { id: 55, registration_number: 'KA01AB1234', owner_name: null },
      { id: 56, registration_number: 'KA02CD5678', owner_name: 'Ravi Kumar' },
    ]),
    ...extra,
  }
}
const patchCalls = (fn: ReturnType<typeof stubFetch>) =>
  fn.mock.calls
    .filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === '/api/v1/jobs/21' && (i as RequestInit | undefined)?.method === 'PATCH')
    .map(([, i]) => JSON.parse(String((i as RequestInit).body)))

describe('Edit job', () => {
  it('saves a new title, due date and notes, then shows them', async () => {
    let current = makeJob()
    const fn = stubFetch(
      routes(adminUser, current, {
        'GET /api/v1/jobs/21': () => jsonResponse(200, current),
        'PATCH /api/v1/jobs/21': (_u: URL, init: RequestInit) => {
          const b = JSON.parse(String(init.body))
          current = makeJob({ title: b.title, due_date: b.due_date, description: b.description })
          return jsonResponse(200, current)
        },
      }),
    )
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Edit job' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit job J-0021' })
    // This service needs no vehicle, so there is no vehicle field.
    expect(within(dialog).queryByLabelText('Vehicle')).toBeNull()
    const title = within(dialog).getByLabelText('Job title') as HTMLInputElement
    expect(title.value).toBe('RC renewal')
    await user.clear(title)
    await user.type(title, 'RC renewal (urgent)')
    await user.clear(within(dialog).getByLabelText('Due date (optional)'))
    await user.type(within(dialog).getByLabelText('Notes (optional)'), 'Customer will bring the form')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patchCalls(fn)).toHaveLength(1))
    expect(patchCalls(fn)[0]).toEqual({ title: 'RC renewal (urgent)', due_date: null, description: 'Customer will bring the form' })
    expect(await screen.findByRole('heading', { name: /J-0021: RC renewal \(urgent\)/ })).toBeTruthy()
    expect(screen.getByText('Job details saved.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('needs a title and does not send anything without one', async () => {
    const fn = stubFetch(routes(adminUser))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Edit job' }))
    const dialog = await screen.findByRole('dialog')
    await user.clear(within(dialog).getByLabelText('Job title'))
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    expect(await within(dialog).findByText('Enter a job title.')).toBeTruthy()
    expect(patchCalls(fn)).toHaveLength(0)
  })

  it('shows the server refusal clearly and keeps the dialog open', async () => {
    stubFetch(routes(adminUser, makeJob(), { 'PATCH /api/v1/jobs/21': jsonResponse(409, { detail: 'This job was changed by someone else.' }) }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Edit job' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe('This job was changed by someone else.')
  })

  it('lets the person pick one of the customer\'s vehicles when the service needs one', async () => {
    const fn = stubFetch(
      routes(adminUser, makeJob({ vehicle: { id: 55, registration_number: 'KA01AB1234' } }), {
        'GET /api/v1/services': [vehicleService],
        'PATCH /api/v1/jobs/21': (_u: URL, init: RequestInit) => jsonResponse(200, makeJob({ vehicle: { id: JSON.parse(String(init.body)).vehicle_id, registration_number: 'KA02CD5678' } })),
      }),
    )
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Edit job' }))
    const dialog = await screen.findByRole('dialog')
    const select = (await within(dialog).findByLabelText('Vehicle')) as HTMLSelectElement
    expect(select.value).toBe('55')
    await user.selectOptions(select, '56')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patchCalls(fn)).toHaveLength(1))
    expect(patchCalls(fn)[0].vehicle_id).toBe(56)
  })

  it('is hidden on a cancelled job, for admins and employees', async () => {
    for (const me of [adminUser, employeeUser]) {
      stubFetch(routes(me, makeJob({ status: 'cancelled', allowed_next_statuses: [] })))
      const { unmount } = renderApp('/jobs/21')
      await screen.findByTestId('cancelled-banner')
      expect(screen.queryByRole('button', { name: 'Edit job' })).toBeNull()
      unmount()
    }
  })

  it('is hidden for an employee on a completed job, but an admin still has it', async () => {
    const done = makeJob({ status: 'completed', allowed_next_statuses: [] })
    stubFetch(routes(employeeUser, done))
    const first = renderApp('/jobs/21')
    await screen.findByText(/closed: reopen it in the Update box/)
    expect(screen.queryByRole('button', { name: 'Edit job' })).toBeNull()
    first.unmount()

    stubFetch(routes(adminUser, done))
    renderApp('/jobs/21')
    expect(await screen.findByRole('button', { name: 'Edit job' })).toBeTruthy()
  })

  it('shows Edit job to an employee on an open job', async () => {
    stubFetch(routes(employeeUser))
    renderApp('/jobs/21')
    expect(await screen.findByRole('button', { name: 'Edit job' })).toBeTruthy()
  })
})

describe('Edit job: details', () => {
  it('sends the notes exactly as typed, including inner spacing and line breaks', async () => {
    const fn = stubFetch(routes(adminUser, makeJob(), { 'PATCH /api/v1/jobs/21': jsonResponse(200, makeJob()) }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Edit job' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Notes (optional)'), 'line one{Enter}  indented   line')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patchCalls(fn)).toHaveLength(1))
    expect(patchCalls(fn)[0].description).toBe('line one\n  indented   line')
  })

  it('clears the saved notice after a few seconds', async () => {
    stubFetch(routes(adminUser, makeJob(), { 'PATCH /api/v1/jobs/21': jsonResponse(200, makeJob()) }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Edit job' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Job details saved.')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('Job details saved.')).toBeNull(), { timeout: 8000 })
  }, 12000)

  it('clears the saved notice when the next edit starts', async () => {
    stubFetch(routes(adminUser, makeJob(), { 'PATCH /api/v1/jobs/21': jsonResponse(200, makeJob()) }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Edit job' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Job details saved.')
    await user.click(screen.getByRole('button', { name: 'Edit job' }))
    expect(screen.queryByText('Job details saved.')).toBeNull()
  })
})

describe('job page anchors', () => {
  it('still opens the job when the address has a malformed hash', async () => {
    stubFetch(routes(adminUser))
    renderApp('/jobs/21#%E0')
    expect(await screen.findByRole('heading', { name: /J-0021: RC renewal/ })).toBeTruthy()
  })

  it('opens at the payments section when the link ends with #pay-heading', async () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    stubFetch(routes(adminUser))
    renderApp('/jobs/21#pay-heading')
    const heading = await screen.findByRole('heading', { name: 'Payments' })
    await waitFor(() => expect(scroll).toHaveBeenCalled())
    expect(document.activeElement).toBe(heading)
  })
})
