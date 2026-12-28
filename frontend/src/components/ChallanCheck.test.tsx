import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeVehicle, page } from '../test/fixtures'
import { CHALLAN_PAY_GIVE_UP_MS, CHALLAN_SITE_URL, GOA_PAYMENT_URL } from './ChallanCheck'

const user = userEvent.setup({ applyAccept: false, advanceTimers: (ms) => vi.advanceTimersByTime(ms) })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let n = 0
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => `blob:fake-${++n}`), revokeObjectURL: vi.fn() }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const item = (over: Record<string, unknown> = {}) => ({
  id: 11,
  challan_no: 'GA123456',
  challan_date: '2026-11-02',
  state: 'GA',
  department: 'Traffic Police',
  office: 'Panaji',
  amount: '2000.00',
  status: 'Pending',
  picture_count: 2,
  pictures_available: true,
  payment_kind: 'status',
  payment_text: 'The challan has been sent to court TEST COURT on 2026-11-10',
  ...over,
})
const check = (over: Record<string, unknown> = {}) => ({
  id: 3,
  vehicle_id: 5,
  registration_number: 'KA01AB1234',
  status: 'starting',
  message: null,
  tries: 0,
  max_tries: 3,
  captcha_waiting: false,
  captcha_version: 0,
  captcha_expires_at: null,
  total_count: null,
  total_amount: null,
  checked_at: null,
  created_at: '2026-12-01T10:00:00Z',
  requested_by: null,
  items: [],
  ...over,
})
const waiting = (over: Record<string, unknown> = {}) =>
  check({ status: 'waiting_captcha', captcha_waiting: true, captcha_version: 1, captcha_expires_at: new Date(Date.now() + 90_000).toISOString(), ...over })
const done = check({
  status: 'done',
  total_count: 2,
  total_amount: '2500.00',
  checked_at: '2026-12-01T10:05:00Z',
  items: [item(), item({ id: 12, challan_no: 'GA777', amount: '500.00', picture_count: 0, pictures_available: false })],
})

type Fetch = ReturnType<typeof stubFetch>
const count = (fn: Fetch, method: string, path: string) =>
  fn.mock.calls.filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === path && ((i as RequestInit | undefined)?.method ?? 'GET') === method)
const base = (extra: Record<string, unknown>) => ({
  'GET /api/v1/auth/me': employeeUser,
  'GET /api/v1/vehicles/5': makeVehicle(),
  'GET /api/v1/reminders': page([]),
  'GET /api/v1/vehicles/5/challan-checks': [],
  ...extra,
})
const open = async () => {
  renderApp('/vehicles/5')
  await user.click(await screen.findByRole('button', { name: /View challan/ }))
}
const dlg = () => within(screen.getByRole('dialog'))
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

describe('View challan', () => {
  it('is a blue button on vehicle rows', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicles': page([makeVehicle(), makeVehicle({ id: 6, registration_number: 'KA02CD5678' })]),
    })
    renderApp('/vehicles')
    const btn = await screen.findByRole('button', { name: 'View challan for KA02CD5678' })
    expect(btn.className).toContain('btn-primary')
    expect(screen.getAllByRole('button', { name: /View challan for/ })).toHaveLength(2)
  })

  it('shows the opening state, then the CAPTCHA, and a wrong answer then a right one', async () => {
    let state = check()
    const fn = stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, check()),
        'GET /api/v1/challan-checks/3': () => jsonResponse(200, state),
        'POST /api/v1/challan-checks/3/answer': (_u: URL, init: RequestInit) => {
          const { captcha } = JSON.parse(String(init.body))
          state = captcha === 'WRONG' ? waiting({ tries: 1, captcha_version: 2, message: 'That answer was wrong. Try again.' }) : check({ status: 'checking' })
          return jsonResponse(202, state)
        },
      }),
    )
    await open()
    expect(await screen.findByText('Opening the e-Challan site…')).toBeTruthy()
    state = waiting()
    await tick(1600)
    const img = await screen.findByAltText('CAPTCHA picture')
    expect(img.getAttribute('src')).toBe('/api/v1/challan-checks/3/captcha?v=1')
    const input = screen.getByLabelText(/Type the letters in the picture/)
    expect(input.getAttribute('maxlength')).toBe('6')
    expect(input.getAttribute('autocomplete')).toBe('off')
    expect(screen.getByText(/Try 1 of 3/)).toBeTruthy()
    expect(screen.getByText(/Time left: 1:/)).toBeTruthy()
    await user.type(input, 'WRONG{Enter}')
    expect(await screen.findByText('That answer was wrong. Try again.')).toBeTruthy()
    expect(screen.getByAltText('CAPTCHA picture').getAttribute('src')).toContain('v=2')
    expect(screen.getByText(/Try 2 of 3/)).toBeTruthy()
    expect((screen.getByLabelText(/Type the letters/) as HTMLInputElement).value).toBe('')
    await user.type(screen.getByLabelText(/Type the letters/), 'AbC12{Enter}')
    expect(await screen.findByText(/this can take up to a minute/)).toBeTruthy()
    expect(JSON.parse(String(count(fn, 'POST', '/api/v1/challan-checks/3/answer')[1][1]?.body))).toEqual({ captcha: 'AbC12' })
  })

  it('is not stopped by a click outside it without asking', async () => {
    stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, check()),
        'GET /api/v1/challan-checks/3': () => jsonResponse(200, waiting()),
      }),
    )
    await open()
    await tick(1600)
    await screen.findByAltText('CAPTCHA picture')
    await user.click(document.querySelector('.dialog-backdrop') as HTMLElement)
    expect(screen.getByRole('alertdialog', { name: 'Close this?' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Keep it open' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByAltText('CAPTCHA picture')).toBeTruthy()
  })

  it('asks for a new picture, waits for it, and only then lets the employee answer', async () => {
    let version = 1
    const fn = stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, waiting()),
        'GET /api/v1/challan-checks/3': () => jsonResponse(200, waiting({ captcha_version: version })),
        // The real server answers with the same version; the runner bumps it a little later.
        'POST /api/v1/challan-checks/3/new-captcha': () => jsonResponse(202, waiting()),
      }),
    )
    await open()
    await user.click(await screen.findByRole('button', { name: 'New picture' }))
    expect(await screen.findByText('Loading a new picture…')).toBeTruthy()
    expect((screen.getByLabelText(/Type the letters/) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Get details' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByAltText('CAPTCHA picture')).toBeNull()
    version = 4
    await tick(1600)
    await waitFor(() => expect(screen.getByAltText('CAPTCHA picture').getAttribute('src')).toContain('v=4'))
    expect((screen.getByLabelText(/Type the letters/) as HTMLInputElement).disabled).toBe(false)
    expect(document.activeElement).toBe(screen.getByLabelText(/Type the letters/))
    expect(count(fn, 'POST', '/api/v1/challan-checks/3/new-captcha')).toHaveLength(1)
  })

  it('focuses the CAPTCHA box without a click, also after a wrong answer', async () => {
    let state = check()
    stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, check()),
        'GET /api/v1/challan-checks/3': () => jsonResponse(200, state),
        'POST /api/v1/challan-checks/3/answer': () => jsonResponse(202, waiting({ tries: 1, captcha_version: 2, message: 'Wrong.' })),
      }),
    )
    await open()
    state = waiting()
    await tick(1600)
    const input = await screen.findByLabelText(/Type the letters/)
    expect(document.activeElement).toBe(input)
    await user.type(input, 'abc{Enter}')
    await screen.findByText('Wrong.')
    expect(document.activeElement).toBe(screen.getByLabelText(/Type the letters/))
  })

  it('on a 409 from the answer says a new picture is loading and keeps polling', async () => {
    let version = 1
    const fn = stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, waiting()),
        'GET /api/v1/challan-checks/3': () => jsonResponse(200, waiting({ captcha_version: version })),
        'POST /api/v1/challan-checks/3/answer': () => jsonResponse(409, { detail: 'A new picture is being fetched.' }),
      }),
    )
    await open()
    await user.type(await screen.findByLabelText(/Type the letters/), 'abc{Enter}')
    expect(await screen.findByText('A new picture is loading; type the new letters.')).toBeTruthy()
    const n = count(fn, 'GET', '/api/v1/challan-checks/3').length
    version = 2
    await tick(1600)
    await waitFor(() => expect(screen.getByAltText('CAPTCHA picture').getAttribute('src')).toContain('v=2'))
    expect(count(fn, 'GET', '/api/v1/challan-checks/3').length).toBeGreaterThan(n)
  })

  it('does not let a poll that was already on its way overwrite the answer', async () => {
    let release: (r: Response) => void = () => {}
    let slowGet = false
    stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, waiting()),
        'GET /api/v1/challan-checks/3': () => (slowGet ? new Promise<Response>((r) => (release = r)) : jsonResponse(200, waiting())),
        'POST /api/v1/challan-checks/3/answer': () => jsonResponse(202, check({ status: 'checking' })),
      }),
    )
    await open()
    const input = await screen.findByLabelText(/Type the letters/)
    slowGet = true
    await tick(1600) // a poll is now waiting for the server
    await user.type(input, 'abc{Enter}')
    expect(await screen.findByText(/this can take up to a minute/)).toBeTruthy()
    await act(async () => release(jsonResponse(200, waiting())))
    await tick(100)
    expect(screen.getByText(/this can take up to a minute/)).toBeTruthy()
    expect(screen.queryByLabelText(/Type the letters/)).toBeNull()
  })

  it('shows a fallback when the CAPTCHA picture will not load, and stops answers at 0:00', async () => {
    const expires = new Date(Date.now() + 2000).toISOString()
    stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, waiting({ captcha_expires_at: expires })),
        'GET /api/v1/challan-checks/3': () => jsonResponse(200, waiting({ captcha_expires_at: expires })),
      }),
    )
    await open()
    const img = await screen.findByAltText('CAPTCHA picture')
    await user.type(screen.getByLabelText(/Type the letters/), 'abc')
    await tick(3000)
    expect(await screen.findByText(/The picture has expired/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Get details' }) as HTMLButtonElement).disabled).toBe(true)
    act(() => void img.dispatchEvent(new Event('error')))
    expect(await screen.findByText(/The picture is not available/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'New picture' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('says no pending challans', async () => {
    stubFetch(base({ 'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, check({ status: 'no_records', checked_at: '2026-12-01T10:05:00Z' })) }))
    await open()
    expect(await screen.findByText('No pending challans found')).toBeTruthy()
  })

  it('shows the total and the list, and steps through pictures, with a 404 message', async () => {
    stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, done),
        'GET /api/v1/challan-checks/3/items/11/pictures/1': () => new Response('x', { status: 200, headers: { 'Content-Type': 'image/jpeg' } }),
        'GET /api/v1/challan-checks/3/items/11/pictures/2': () => jsonResponse(404, { detail: 'Not found' }),
      }),
    )
    await open()
    expect(await screen.findByText('₹2,500.00 to be paid')).toBeTruthy()
    expect(screen.getByText(/2 pending challans/)).toBeTruthy()
    expect(screen.getByText('GA777')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /View picture/ })).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'View picture for challan GA123456' }))
    expect(await screen.findByText(/Picture 1 of 2/)).toBeTruthy()
    expect(await screen.findByAltText(/picture 1 of 2/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('This picture is no longer kept (pictures are kept 7 days).')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Close picture' }))
    expect(screen.getByText('₹2,500.00 to be paid')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View picture for challan GA123456' }))
  })

  it.each([
    ['the site message', {}, 'The challan has been sent to court TEST COURT on 2026-11-10', false],
    ['how to pay online', { payment_kind: 'payable', payment_text: null }, /can be paid online/, true],
    ['not to pay twice', { payment_kind: 'verify', payment_text: null }, /Do not pay again/, true],
    ['that nothing was shown', { payment_kind: null, payment_text: null }, /showed nothing here/, true],
    ['that the message was not read', { payment_kind: 'status', payment_text: null }, /could not be read/, true],
  ])('Pay Challan shows %s', async (_name, over, text, link) => {
    const one = check({ status: 'done', total_count: 1, total_amount: '2000.00', checked_at: '2026-12-01T10:05:00Z', items: [item(over)] })
    stubFetch(base({ 'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, one) }))
    await open()
    await user.click(await screen.findByRole('button', { name: 'Pay challan GA123456' }))
    expect(screen.getByRole('heading', { name: 'Challan Status' })).toBeTruthy()
    expect(screen.getByText(text)).toBeTruthy()
    const site = screen.queryByRole('link', { name: 'Open the e-Challan site' })
    expect(site?.getAttribute('href') ?? null).toBe(link ? CHALLAN_SITE_URL : null)
    await user.click(screen.getByRole('button', { name: 'Back to the challans' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pay challan GA123456' }))
  })

  it.each([
    ['copies the vehicle number', () => Promise.resolve(), 'KA01AB1234 copied. Paste it on the site.'],
    ['shows the number when it cannot be copied', () => Promise.reject(new Error('refused')), 'Could not copy. Type KA01AB1234 on the site.'],
  ])('opening the e-Challan site %s', async (_name, answer, message) => {
    const one = check({ status: 'done', total_count: 1, total_amount: '2000.00', checked_at: '2026-12-01T10:05:00Z', items: [item({ payment_kind: 'verify', payment_text: null })] })
    stubFetch(base({ 'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, one) }))
    await open()
    await user.click(await screen.findByRole('button', { name: 'Pay challan GA123456' }))
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(answer)
    await user.click(screen.getByRole('link', { name: 'Open the e-Challan site' }))
    expect(await screen.findByText(message)).toBeTruthy()
    expect(writeText).toHaveBeenCalledWith('KA01AB1234')
  })

  const payable = check({
    status: 'done',
    total_count: 1,
    total_amount: '500.00',
    checked_at: '2026-12-01T10:05:00Z',
    items: [item({ amount: '500.00', payment_kind: 'payable', payment_text: null, can_prepare_payment: true })],
  })
  const payment = (over: Record<string, unknown> = {}) => ({
    id: 9,
    challan_no: 'GA123456',
    status: 'starting',
    message: null,
    amount: '500.00',
    echallan_no: null,
    payment_url: null,
    created_at: '2026-12-01T10:06:00Z',
    ...over,
  })
  const PAY = '/api/v1/challan-checks/3/items/11/payment'
  const toPayment = async (routes: Record<string, unknown>) => {
    const fn = stubFetch(base({ 'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, payable), ...routes }))
    await open()
    await user.click(await screen.findByRole('button', { name: 'Pay challan GA123456' }))
    return fn
  }

  it.each([
    ['its own address', `${GOA_PAYMENT_URL}?demand=1`, `${GOA_PAYMENT_URL}?demand=1`],
    ['the empty page when there is no address', null, GOA_PAYMENT_URL],
    ['the empty page when the address is not Goa’s', 'https://echallanpg.goa.gov.in.example.com/x', GOA_PAYMENT_URL],
    ['the empty page when the address is a script', 'javascript:alert(1)', GOA_PAYMENT_URL],
  ])('prepares the payment page only after the terms, then links to %s', async (_name, url, href) => {
    let state = payment()
    const fn = await toPayment({ [`POST ${PAY}`]: () => jsonResponse(202, payment()), [`GET ${PAY}`]: () => jsonResponse(200, state) })
    expect(screen.getByText(/no automatic refund/)).toBeTruthy()
    expect(count(fn, 'POST', PAY)).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Accept and continue' }))
    expect(await screen.findByText(/Preparing the payment page/)).toBeTruthy()
    state = payment({ status: 'ready', echallan_no: '000000000123', payment_url: url })
    await tick(1600)
    const link = await screen.findByRole('link', { name: 'Open the payment page' })
    expect(link.getAttribute('href')).toBe(href)
    expect(link.getAttribute('rel')).toContain('noreferrer')
    expect(screen.getByText('000000000123')).toBeTruthy()
    expect(screen.getByText('₹500.00', { selector: 'dd' })).toBeTruthy()
    const polls = count(fn, 'GET', PAY).length
    await tick(5000)
    expect(count(fn, 'GET', PAY)).toHaveLength(polls)
    // Going back and in again keeps it; nothing is started twice.
    await user.click(screen.getByRole('button', { name: 'Back to the challans' }))
    await user.click(screen.getByRole('button', { name: 'Pay challan GA123456' }))
    expect(await screen.findByRole('link', { name: 'Open the payment page' })).toBeTruthy()
    expect(count(fn, 'POST', PAY)).toHaveLength(1)
  })

  it.each([
    ['a payment that failed', () => jsonResponse(202, payment({ status: 'failed', message: 'The site says no.' })), 'The site says no.'],
    ['a list that is too old', () => jsonResponse(409, { detail: 'This list is too old.' }), 'This list is too old.'],
  ])('explains %s and offers a new check', async (_name, answer, shown) => {
    const fn = await toPayment({ [`POST ${PAY}`]: answer, [`GET ${PAY}`]: answer })
    await user.click(screen.getByRole('button', { name: 'Accept and continue' }))
    expect(await screen.findByText(shown)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Check the challans again' }))
    await waitFor(() => expect(count(fn, 'POST', '/api/v1/vehicles/5/challan-checks')).toHaveLength(2))
  })

  it.each([
    ['at once when the server refuses', 404, 1600],
    ['after the time limit when the server is down', 500, CHALLAN_PAY_GIVE_UP_MS + 1600],
  ])('stops waiting for the payment page %s', async (_name, status, wait) => {
    const fn = await toPayment({ [`POST ${PAY}`]: () => jsonResponse(202, payment()), [`GET ${PAY}`]: () => jsonResponse(status, { detail: 'No.' }) })
    await user.click(screen.getByRole('button', { name: 'Accept and continue' }))
    await tick(wait)
    expect(await screen.findByText(/may have recorded a payment as started/)).toBeTruthy()
    const polls = count(fn, 'GET', PAY).length
    await tick(6000)
    expect(count(fn, 'GET', PAY)).toHaveLength(polls)
  })

  it('offers the e-Challan site, with the vehicle number copied, when the payment page could not be prepared', async () => {
    const failed = payment({ status: 'failed', message: 'The site did not answer.' })
    await toPayment({ [`POST ${PAY}`]: () => jsonResponse(202, failed), [`GET ${PAY}`]: () => jsonResponse(200, failed) })
    expect(screen.queryByRole('link', { name: 'Open the e-Challan site' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Accept and continue' }))
    expect(await screen.findByText('The site did not answer.')).toBeTruthy()
    expect(screen.getByText(/if it shows Verify, do not pay again/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Check the challans again' })).toBeTruthy()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const site = screen.getByRole('link', { name: 'Open the e-Challan site' })
    expect(site.getAttribute('href')).toBe(CHALLAN_SITE_URL)
    await user.click(site)
    expect(await screen.findByText('KA01AB1234 copied. Paste it on the site.')).toBeTruthy()
    expect(writeText).toHaveBeenCalledWith('KA01AB1234')
  })

  it('lets the employee ask again when the server did not answer', async () => {
    let answers = 0
    const fn = await toPayment({
      [`POST ${PAY}`]: () => (++answers === 1 ? jsonResponse(500, { detail: 'Server error' }) : jsonResponse(202, payment({ status: 'ready', echallan_no: '000000000123' }))),
      [`GET ${PAY}`]: () => jsonResponse(200, payment({ status: 'ready', echallan_no: '000000000123' })),
    })
    await user.click(screen.getByRole('button', { name: 'Accept and continue' }))
    await user.click(await dlg().findByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('link', { name: 'Open the payment page' })).toBeTruthy()
    expect(count(fn, 'POST', PAY)).toHaveLength(2)
  })

  it.each([
    ['failed', 'The e-Challan site did not answer.', 'The e-Challan site did not answer.'],
    ['expired', null, 'The check stopped.'],
  ])('%s: shows the message and starts a new check on Try again', async (status, message, shown) => {
    const fn = stubFetch(base({ 'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, check({ status, message })) }))
    await open()
    expect(await screen.findByText(shown)).toBeTruthy()
    await user.click(dlg().getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(count(fn, 'POST', '/api/v1/vehicles/5/challan-checks')).toHaveLength(2))
  })

  it('explains a 429 and a 422', async () => {
    stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () =>
          new Response(JSON.stringify({ detail: 'Busy' }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '30' } }),
      }),
    )
    await open()
    expect((await within(await screen.findByRole('dialog')).findByRole('alert')).textContent).toMatch(/Too many challan checks are open right now. Try again in a minute. Wait about 30 seconds./)
    vi.unstubAllGlobals()
    stubFetch(base({ 'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(422, { detail: 'This vehicle has no registration number.' }) }))
    await user.click(screen.getAllByRole('button', { name: 'Close' })[0])
    await user.click(await screen.findByRole('button', { name: /View challan/ }))
    expect(await screen.findByText('This vehicle has no registration number.')).toBeTruthy()
    expect(dlg().queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('polls while checking and stops when the dialog closes', async () => {
    const fn = stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, check({ status: 'checking' })),
        'GET /api/v1/challan-checks/3': () => jsonResponse(200, check({ status: 'checking' })),
      }),
    )
    await open()
    await screen.findByText(/this can take up to a minute/)
    await tick(3200)
    const n = count(fn, 'GET', '/api/v1/challan-checks/3').length
    expect(n).toBeGreaterThanOrEqual(2)
    await user.click(screen.getAllByRole('button', { name: 'Close' })[0])
    await tick(6000)
    expect(count(fn, 'GET', '/api/v1/challan-checks/3').length).toBe(n)
  })

  it('gives up on a check that never starts after 3.5 minutes', async () => {
    const fn = stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, check()),
        'GET /api/v1/challan-checks/3': () => jsonResponse(200, check()),
      }),
    )
    await open()
    await screen.findByText('Opening the e-Challan site…')
    await tick(200_000)
    expect(screen.queryByText(/taking too long/)).toBeNull()
    await tick(11_000)
    expect(await screen.findByText(/taking too long/)).toBeTruthy()
    const n = count(fn, 'GET', '/api/v1/challan-checks/3').length
    await tick(6000)
    expect(count(fn, 'GET', '/api/v1/challan-checks/3').length).toBe(n)
  })

  it('keeps reading for up to 9 minutes, says it is still reading after 1, and slows the polling', async () => {
    const fn = stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, check({ status: 'checking' })),
        'GET /api/v1/challan-checks/3': () => jsonResponse(200, check({ status: 'checking' })),
      }),
    )
    await open()
    await screen.findByText(/this can take up to a minute/)
    await tick(61_000)
    expect(await screen.findByText(/Still reading the challans/)).toBeTruthy()
    const before = count(fn, 'GET', '/api/v1/challan-checks/3').length
    await tick(30_000)
    expect(count(fn, 'GET', '/api/v1/challan-checks/3').length - before).toBeLessThanOrEqual(11)
    await tick(5 * 60_000)
    expect(screen.queryByText(/taking too long/)).toBeNull()
    await tick(3 * 60_000 + 5000)
    expect(await screen.findByText(/taking too long/)).toBeTruthy()
  })

  it('offers Try again when the first poll fails', async () => {
    stubFetch(
      base({
        'POST /api/v1/vehicles/5/challan-checks': () => jsonResponse(202, check()),
        'GET /api/v1/challan-checks/3': () => jsonResponse(500, { detail: 'Server broke.' }),
      }),
    )
    await open()
    expect(await within(await screen.findByRole('dialog')).findByText('Server broke.')).toBeTruthy()
    expect(dlg().getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('shows the last check on the vehicle page', async () => {
    stubFetch(
      base({
        'GET /api/v1/vehicles/5/challan-checks': [
          { ...check({ status: 'done', total_count: 2, total_amount: '2500.00', checked_at: '2026-12-01T10:05:00Z' }) },
        ],
      }),
    )
    renderApp('/vehicles/5')
    expect(await screen.findByText(/₹2,500.00 pending \(2 challans\)/)).toBeTruthy()
    expect(within(document.body).getByText(/^Last checked 01-12-2026/)).toBeTruthy()
  })

  it('keeps showing the last finished check while a newer one is open', async () => {
    stubFetch(
      base({
        'GET /api/v1/vehicles/5/challan-checks': [
          check({ id: 9, status: 'checking' }),
          check({ status: 'no_records', checked_at: '2026-12-01T10:05:00Z' }),
        ],
      }),
    )
    renderApp('/vehicles/5')
    expect(await screen.findByText('Last checked 01-12-2026 15:35: no pending challans')).toBeTruthy()
    expect(screen.queryByRole('table', { name: /challan/i })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'View challan for KA01AB1234' })).toHaveLength(1)
  })

  it('is on the customer vehicles tab', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers/7': { id: 7, name: 'Ravi Kumar', phone: '9876543210', created_at: '2026-11-01T00:00:00Z' },
      'GET /api/v1/vehicles': page([makeVehicle()]),
    })
    renderApp('/customers/7?tab=vehicles')
    expect(await screen.findByRole('button', { name: 'View challan for KA01AB1234' })).toBeTruthy()
  })
})
