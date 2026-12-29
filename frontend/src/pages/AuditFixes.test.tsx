/** What the audit of 29 Dec 2026 found on the screens. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, chooseService, emptyDashboard, emptyQueue, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { category, customerSummary, makeChecklist, makeJob, makeVehicle, noFees, page, requirements, service } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'
import { forgetDraft } from '../lib/jobDraft'

const user = userEvent.setup()

/** The other tabs of the same browser. */
class Channel {
  static all: Channel[] = []
  onmessage: ((e: { data: unknown }) => void) | null = null
  constructor(readonly name: string) {
    Channel.all.push(this)
  }
  postMessage(data: unknown) {
    for (const c of Channel.all) if (c !== this && c.name === this.name) c.onmessage?.({ data })
  }
  close() {
    Channel.all = Channel.all.filter((c) => c !== this)
  }
}
const fromAnotherTab = (userId: number | null) => new Channel('csc-sign-in').postMessage({ userId })

beforeEach(() => {
  debounceConfig.ms = 5
  document.cookie = 'csc_csrf=tok'
  sessionStorage.clear()
  forgetDraft()
  Channel.all = []
  vi.stubGlobal('BroadcastChannel', Channel)
})
afterEach(() => vi.unstubAllGlobals())

const requests = (fn: ReturnType<typeof stubFetch>, method: string, path: string) =>
  fn.mock.calls
    .map(([u, i]) => ({ url: new URL(String(u), 'http://localhost'), init: (i ?? {}) as RequestInit }))
    .filter((r) => r.url.pathname === path && (r.init.method ?? 'GET') === method)

const home = { 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue }

// ---------- the New job form and the end of a session ----------

describe('what was typed in New job', () => {
  function routes(who: { me: object | null }) {
    return {
      'GET /api/v1/auth/me': () => (who.me ? jsonResponse(200, who.me) : jsonResponse(401, { detail: 'Not signed in' })),
      'POST /api/v1/auth/login': () => jsonResponse(200, { user: who.me, csrf_token: 'tok' }),
      'POST /api/v1/auth/logout': jsonResponse(200, {}),
      'GET /api/v1/services': [service],
      'GET /api/v1/service-categories': [category],
      'GET /api/v1/services/3/document-requirements': requirements,
      'GET /api/v1/customers': page([customerSummary]),
      'POST /api/v1/jobs': () => jsonResponse(401, { detail: 'Not signed in' }),
      ...home,
    }
  }
  async function typeAndLoseTheSession(who: { me: object | null }) {
    stubFetch(routes(who))
    renderApp('/jobs/new')
    await chooseService(user, 'RC renewal')
    await user.type(screen.getByLabelText('Customer name or phone number'), '98765 43210')
    await user.click(await screen.findByRole('button', { name: /Choose customer/ }))
    fireEvent.change(screen.getByLabelText('Due date (optional)'), { target: { value: '2027-01-15' } })
    await user.type(screen.getByLabelText('Notes (optional)'), 'Original RC is with us')
    await user.click(screen.getByRole('button', { name: 'Create job' }))
    await screen.findByRole('heading', { name: 'Sign in' })
  }
  async function signIn() {
    await user.type(screen.getByLabelText('Email'), 'someone@example.com')
    await user.type(screen.getByLabelText('Password'), 'made-up-password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
  }

  it('is still there after the same person signs in again, once', async () => {
    const who = { me: employeeUser as object | null }
    await typeAndLoseTheSession(who)
    await signIn()
    expect(await screen.findByText('What you had entered is still here.')).toBeTruthy()
    expect((screen.getByLabelText('Job title') as HTMLInputElement).value).toBe('RC renewal')
    expect((screen.getByLabelText('Due date (optional)') as HTMLInputElement).value).toBe('2027-01-15')
    expect((screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement).value).toBe('Original RC is with us')
    expect(screen.getByText(/9876543210/)).toBeTruthy()
  })

  it('is not shown to somebody else', async () => {
    const who = { me: employeeUser as object | null }
    await typeAndLoseTheSession(who)
    who.me = adminUser
    await signIn()
    await user.click((await screen.findAllByRole('link', { name: /New job/i }))[0])
    expect(await screen.findByRole('heading', { name: 'New job' })).toBeTruthy()
    expect(screen.queryByText('What you had entered is still here.')).toBeNull()
    expect((screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement).value).toBe('')
  })
})

// ---------- several tabs ----------

describe('signing in or out in another tab', () => {
  const app = (who: { me: object | null }) =>
    stubFetch({
      'GET /api/v1/auth/me': () => (who.me ? jsonResponse(200, who.me) : jsonResponse(401, { detail: 'Not signed in' })),
      // Whose list it is shows in the total.
      'GET /api/v1/jobs': () => jsonResponse(200, page([], { total: (who.me as { id: number } | null)?.id ?? 0 })),
      'GET /api/v1/users': page([]),
      'GET /api/v1/service-categories': [category],
      ...home,
    })

  it('shows the person who is signed in now, on the home page', async () => {
    const who = { me: adminUser as object | null }
    app(who)
    const { router, client } = renderApp('/jobs')
    await screen.findByRole('heading', { name: 'Jobs' })
    const lists = () => client.getQueriesData<{ total: number }>({ queryKey: ['jobs'] }).map(([, data]) => data?.total)
    await waitFor(() => expect(lists()).toContain(adminUser.id))
    who.me = employeeUser
    fromAnotherTab(employeeUser.id)
    expect(await screen.findByRole('button', { name: /Ravi Employee/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Asha Admin/ })).toBeNull()
    expect(router.state.location.pathname).toBe('/')
    // Nothing of the person before is left in memory.
    expect(lists()).not.toContain(adminUser.id)
  })

  it('goes to the sign-in page after a sign-out, and back after a sign-in', async () => {
    const who = { me: employeeUser as object | null }
    app(who)
    const { router } = renderApp('/jobs')
    await screen.findByRole('heading', { name: 'Jobs' })
    who.me = null
    fromAnotherTab(null)
    expect(await screen.findByText('You were signed out in another tab.')).toBeTruthy()
    who.me = employeeUser
    fromAnotherTab(employeeUser.id)
    expect(await screen.findByRole('heading', { name: 'Jobs' })).toBeTruthy()
    expect(router.state.location.pathname).toBe('/jobs')
  })

  it('leaves the page alone when the same person signs in, or a message makes no sense', async () => {
    const who = { me: employeeUser as object | null }
    const fn = app(who)
    renderApp('/jobs')
    await screen.findByRole('heading', { name: 'Jobs' })
    fromAnotherTab(employeeUser.id)
    new Channel('csc-sign-in').postMessage(null)
    new Channel('csc-sign-in').postMessage({ userId: 'x' })
    await new Promise((r) => setTimeout(r, 30))
    expect(requests(fn, 'GET', '/api/v1/auth/me')).toHaveLength(1)
    expect(screen.getByRole('heading', { name: 'Jobs' })).toBeTruthy()
  })
})

// ---------- money ----------

const partly = { fees_total: '1000.00', paid: '400.00', balance: '600.00', state: 'partial' as const }
const jobRoutes = (me: object, job = makeJob({ payment_summary: partly }), extra: Record<string, unknown> = {}) => ({
  'GET /api/v1/auth/me': me,
  'GET /api/v1/jobs/21': job,
  'GET /api/v1/jobs/21/checklist': makeChecklist(),
  'GET /api/v1/customers/7/documents': [],
  'GET /api/v1/jobs/21/fees': noFees,
  'GET /api/v1/jobs/21/status-history': [],
  'GET /api/v1/jobs/21/updates': [],
  'GET /api/v1/users': page([employeeUser, adminUser]),
  'GET /api/v1/jobs/21/payments': { items: [], summary: job.payment_summary },
  ...extra,
})

describe('cancelling a job', () => {
  it('says how much was received before it is cancelled', async () => {
    stubFetch(jobRoutes(adminUser))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Cancel job' }))
    const form = screen.getByRole('form', { name: 'Cancel job' })
    expect(within(form).getByRole('alert').textContent).toBe(
      '₹400.00 was received for this job. Give it back to the customer, then void the payment below.',
    )
  })

  it('says nothing about money when none was received', async () => {
    stubFetch(jobRoutes(adminUser, makeJob({ payment_summary: { ...partly, paid: '0.00', balance: '1000.00', state: 'unpaid' } })))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Cancel job' }))
    expect(within(screen.getByRole('form', { name: 'Cancel job' })).queryByRole('alert')).toBeNull()
  })
})

describe('a UPI transaction ID that is already used', () => {
  const used = { detail: 'This UPI transaction ID is already on another payment (receipt RCP-2026-000001, job J-0009).', reference_used: true }
  const warning = /already on another payment \(receipt RCP-2026-000001, job J-0009\)\. Check the ID\./

  async function pay(second: () => Response) {
    let n = 0
    const fn = stubFetch(jobRoutes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': () => (n++ === 0 ? jsonResponse(409, used) : second()) }))
    renderApp('/jobs/21')
    await user.selectOptions(await screen.findByLabelText('Method'), 'upi')
    await user.type(screen.getByLabelText('UPI transaction ID (12 digits)'), '123456789012')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText(warning)).toBeTruthy()
    // Nothing was recorded: neither "already recorded" nor "could not confirm".
    expect(screen.queryByText(/This payment was already recorded/)).toBeNull()
    expect(screen.queryByText(/couldn't confirm/)).toBeNull()
    return () => requests(fn, 'POST', '/api/v1/jobs/21/payments').map((r) => JSON.parse(String(r.init.body)))
  }

  it('is recorded only when the person says it is right', async () => {
    const sent = await pay(() => jsonResponse(422, { detail: 'Stop here.' }))
    await user.click(screen.getByRole('button', { name: 'It is right, record it' }))
    await screen.findByText('Stop here.')
    expect(sent().map((b) => b.allow_used_reference)).toEqual([false, true])
    expect(sent()[1]).toMatchObject({ amount: '600.00', method: 'upi', reference_number: '123456789012' })
  })

  it('is asked about no more once the ID is corrected', async () => {
    const sent = await pay(() => jsonResponse(422, { detail: 'Stop here.' }))
    await user.type(screen.getByLabelText('UPI transaction ID (12 digits)'), '{Backspace}3')
    expect(screen.queryByText(warning)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText('Stop here.')
    expect(sent()[1]).toMatchObject({ reference_number: '123456789013', allow_used_reference: false })
  })
})

// ---------- lists ----------

describe('the Jobs list', () => {
  it('can be limited to a department, and ignores a wrong one in the address', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/service-categories': [{ ...category, id: 9, name: 'Closed one', is_active: false }, category],
      'GET /api/v1/jobs': page([]),
    })
    const { router } = renderApp('/jobs?category_id=abc')
    const box = await screen.findByLabelText('Department')
    await waitFor(() => expect(within(box).getAllByRole('option').map((o) => o.textContent)).toEqual(['Any', category.name, 'Closed one (inactive)']))
    await user.selectOptions(box, category.name)
    const asked = () => requests(fn, 'GET', '/api/v1/jobs').map((r) => r.url.searchParams.get('category_id'))
    await waitFor(() => expect(asked()).toContain(String(category.id)))
    expect(asked()[0]).toBeNull()
    expect(router.state.location.search).toBe(`?category_id=${category.id}`)
  })

  it('shows what is to be given back for a cancelled job, and keeps dates on one line', async () => {
    const jobs = [
      makeJob({ id: 1, job_number: 'J-1', status: 'cancelled', due_date: '2026-12-05', payment_summary: partly }),
      makeJob({ id: 2, job_number: 'J-2', status: 'cancelled', payment_summary: { ...partly, paid: '0.00', balance: '1000.00', state: 'unpaid' } }),
      makeJob({ id: 3, job_number: 'J-3', payment_summary: partly }),
    ]
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/users': page([]), 'GET /api/v1/service-categories': [category], 'GET /api/v1/jobs': page(jobs) })
    renderApp('/jobs?payment=overpaid')
    const row = async (n: string) => (await screen.findByRole('link', { name: n })).closest('tr') as HTMLElement
    expect(within(await row('J-1')).getByText('₹400.00 to give back')).toBeTruthy()
    expect(within(await row('J-1')).getByText('05-12-2026').className).toBe('date')
    expect((await row('J-2')).textContent).not.toMatch(/₹/)
    expect(within(await row('J-3')).getByText(/balance ₹600\.00/)).toBeTruthy()
  })
})

it('the vehicles Excel has only the chosen category', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }))
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const fn = stubFetch({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/vehicles': page([makeVehicle()]),
    'GET /api/v1/reports/vehicles.xlsx': () => new Response('PK', { status: 200 }),
  })
  renderApp('/vehicles')
  const button = await screen.findByRole('button', { name: 'Download vehicles Excel' })
  await user.click(button)
  await user.selectOptions(await screen.findByLabelText('Category'), 'commercial')
  expect(screen.getByText(/^Only .*, as chosen above\.$/)).toBeTruthy()
  await user.click(button)
  const asked = () => requests(fn, 'GET', '/api/v1/reports/vehicles.xlsx').map((r) => r.url.searchParams.get('category'))
  await waitFor(() => expect(asked()).toEqual([null, 'commercial']))
  click.mockRestore()
})

// ---------- dates ----------

describe('a year typed with two digits', () => {
  const list = { 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/services': [service], 'GET /api/v1/service-categories': [category] }

  it('is completed when the person leaves the field', async () => {
    stubFetch(list)
    renderApp('/jobs/new')
    const due = (await screen.findByLabelText('Due date (optional)')) as HTMLInputElement
    fireEvent.change(due, { target: { value: '0026-01-15' } })
    expect(due.value).toBe('0026-01-15') // still typing
    fireEvent.blur(due)
    expect(due.value).toBe('2026-01-15')
  })

  it('is refused when it is saved without leaving the field', async () => {
    const fn = stubFetch(jobRoutes(adminUser, undefined, { 'GET /api/v1/services': [service] }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Edit job' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Due date (optional)'), { target: { value: '0026-01-15' } })
    fireEvent.submit(within(dialog).getByLabelText('Due date (optional)').closest('form') as HTMLFormElement)
    expect(await within(dialog).findByText('Check the year: use a date between 2000 and 2099.')).toBeTruthy()
    expect(requests(fn, 'PATCH', '/api/v1/jobs/21')).toHaveLength(0)
  })
})

it('each page has its own name in the browser tab', async () => {
  stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/vehicles': page([]), 'GET /api/v1/jobs': page([]), 'GET /api/v1/service-categories': [category] })
  const { router } = renderApp('/vehicles')
  await waitFor(() => expect(document.title).toBe('Vehicles - CSC Business CRM'))
  await router.navigate('/jobs')
  await waitFor(() => expect(document.title).toBe('Jobs - CSC Business CRM'))
})
