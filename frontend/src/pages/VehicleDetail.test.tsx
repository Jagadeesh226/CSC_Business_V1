import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeExpiry, makeLookup, makeReminder, makeVehicle, page } from '../test/fixtures'
import { pollConfig } from '../lib/vehicles'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'visibilityState')
})

type Fetch = ReturnType<typeof stubFetch>
const calls = (fn: Fetch, method: string, path: string) =>
  fn.mock.calls
    .filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === path && ((i as RequestInit | undefined)?.method ?? 'GET') === method)
    .map(([u, i]) => ({ url: new URL(String(u), 'http://localhost'), init: (i ?? {}) as RequestInit }))
const body = (c: { init: RequestInit }) => JSON.parse(String(c.init.body))

function base(me: object, extra: Record<string, unknown> = {}) {
  return {
    'GET /api/v1/auth/me': me,
    'GET /api/v1/vehicles/5': makeVehicle(),
    'GET /api/v1/reminders': page([]),
    'GET /api/v1/vehicles/5/lookups': { items: [] },
    ...extra,
  }
}

describe('vehicle page', () => {
  it('shows the details with masked numbers and links to the customer', async () => {
    stubFetch(base(employeeUser))
    renderApp('/vehicles/5')
    expect(await screen.findByRole('heading', { name: 'KA01AB1234' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Ravi Kumar' }).getAttribute('href')).toBe('/customers/7')
    expect(screen.getByText('****4321')).toBeTruthy()
    expect(screen.getByText('****8765')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'All vehicles' }).getAttribute('href')).toBe('/vehicles')
  })

  it('says so for a vehicle that is not found or has a bad id', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/vehicles/5': jsonResponse(404, { detail: 'Vehicle not found.' }) })
    renderApp('/vehicles/5')
    expect(await screen.findByRole('heading', { name: 'Vehicle not found' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to vehicles' }).getAttribute('href')).toBe('/vehicles')
    vi.unstubAllGlobals()
    const fn = stubFetch({ 'GET /api/v1/auth/me': employeeUser })
    renderApp('/vehicles/abc')
    expect(await screen.findAllByRole('heading', { name: 'Vehicle not found' })).toBeTruthy()
    expect(calls(fn, 'GET', '/api/v1/vehicles/abc')).toHaveLength(0)
  })

  it('does not offer to reveal the numbers to an employee who is not responsible', async () => {
    const fn = stubFetch(base(employeeUser, { 'GET /api/v1/vehicles/5': makeVehicle({ assigned_to: { id: 99, name: 'Someone Else' } }) }))
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    expect(screen.queryByRole('button', { name: /Reveal/ })).toBeNull()
    expect(screen.getByText(/Only an admin or the employee responsible/)).toBeTruthy()
    expect(calls(fn, 'GET', '/api/v1/vehicles/5').every((c) => !c.url.searchParams.has('reveal'))).toBe(true)
  })

  it('reveals through the server for the responsible employee, and can hide again', async () => {
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5': (url: URL) =>
          jsonResponse(200, url.searchParams.get('reveal') === 'true' ? makeVehicle({ chassis_number: 'MA3EXAMPLE654321', engine_number: 'ENG998877', identifiers_masked: false }) : makeVehicle()),
      }),
    )
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    expect(calls(fn, 'GET', '/api/v1/vehicles/5').every((c) => !c.url.searchParams.has('reveal'))).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Reveal chassis and engine numbers' }))
    expect(await screen.findByText('MA3EXAMPLE654321')).toBeTruthy()
    expect(screen.getByText('ENG998877')).toBeTruthy()
    expect(calls(fn, 'GET', '/api/v1/vehicles/5').some((c) => c.url.searchParams.get('reveal') === 'true')).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Hide numbers' }))
    expect(screen.queryByText('MA3EXAMPLE654321')).toBeNull()
    expect(screen.getByText('****4321')).toBeTruthy()
  })

  it('hides revealed numbers when the tab is hidden, and Reveal asks the server again', async () => {
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5': (url: URL) =>
          jsonResponse(200, url.searchParams.get('reveal') === 'true' ? makeVehicle({ chassis_number: 'MA3EXAMPLE654321', engine_number: 'ENG998877', identifiers_masked: false }) : makeVehicle()),
      }),
    )
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    await user.click(screen.getByRole('button', { name: 'Reveal chassis and engine numbers' }))
    expect(await screen.findByText('MA3EXAMPLE654321')).toBeTruthy()
    const revealCount = () => calls(fn, 'GET', '/api/v1/vehicles/5').filter((c) => c.url.searchParams.get('reveal') === 'true').length
    expect(revealCount()).toBe(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(screen.queryByText('MA3EXAMPLE654321')).toBeNull()
    expect(screen.queryByText('ENG998877')).toBeNull()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(screen.queryByText('MA3EXAMPLE654321')).toBeNull() // coming back does not show it again
    await user.click(screen.getByRole('button', { name: 'Reveal chassis and engine numbers' }))
    expect(await screen.findByText('MA3EXAMPLE654321')).toBeTruthy()
    expect(revealCount()).toBe(2)
  })

  it('does not show a reveal answer that arrives after the tab was hidden', async () => {
    let release: (r: Response) => void = () => {}
    const held = new Promise<Response>((resolve) => {
      release = resolve
    })
    stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5': (url: URL) =>
          url.searchParams.get('reveal') === 'true' ? held : jsonResponse(200, makeVehicle()),
      }),
    )
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    await user.click(screen.getByRole('button', { name: 'Reveal chassis and engine numbers' }))
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => {
      release(jsonResponse(200, makeVehicle({ chassis_number: 'MA3EXAMPLE654321', engine_number: 'ENG998877', identifiers_masked: false })))
      await held
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(screen.queryByText('MA3EXAMPLE654321')).toBeNull()
    expect(screen.queryByText('ENG998877')).toBeNull()
    expect(screen.getByRole('button', { name: 'Reveal chassis and engine numbers' })).toBeTruthy()
  })

  it('offers reveal to an admin and shows the server reason when it is refused', async () => {
    stubFetch(
      base(adminUser, {
        'GET /api/v1/vehicles/5': (url: URL) =>
          url.searchParams.get('reveal') === 'true' ? jsonResponse(403, { detail: 'Only an admin or the employee responsible can see them.' }) : jsonResponse(200, makeVehicle({ assigned_to: null })),
        'GET /api/v1/users': page([adminUser]),
      }),
    )
    renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: 'Reveal chassis and engine numbers' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Only an admin or the employee responsible can see them.')
    expect(screen.getByText('****4321')).toBeTruthy()
  })

  it('edits only what changed', async () => {
    const fn = stubFetch(base(employeeUser, { 'PATCH /api/v1/vehicles/5': jsonResponse(200, makeVehicle({ owner_name: 'New Owner' })) }))
    renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: 'Edit vehicle' }))
    const dialog = await screen.findByRole('dialog')
    const owner = within(dialog).getByLabelText('Owner name (optional)')
    await user.clear(owner)
    await user.type(owner, 'New Owner')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Vehicle details saved.')).toBeTruthy()
    const [patch] = calls(fn, 'PATCH', '/api/v1/vehicles/5')
    expect(body(patch)).toEqual({ owner_name: 'New Owner' })
    expect(screen.getByText('New Owner')).toBeTruthy()
  })
})

describe('validity dates', () => {
  it('sets a date, sends the right request and refreshes the vehicle', async () => {
    let vehicle = makeVehicle()
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5': () => jsonResponse(200, vehicle),
        'PUT /api/v1/vehicles/5/expiries/pucc': () => {
          vehicle = makeVehicle({ expiries: [makeExpiry(), makeExpiry({ expiry_type: 'pucc', valid_until: '2027-01-15', days_left: 47 })] })
          return jsonResponse(200, vehicle)
        },
      }),
    )
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    const before = calls(fn, 'GET', '/api/v1/vehicles/5').length
    const row = screen.getByRole('rowheader', { name: 'PUCC' }).closest('tr') as HTMLElement
    expect(within(row).getByText('Not set')).toBeTruthy()
    await user.click(within(row).getByRole('button', { name: /Set date/ }))
    const dialog = await screen.findByRole('dialog', { name: 'PUCC valid until' })
    await user.click(within(dialog).getByRole('button', { name: 'Clear date' }))
    expect(within(dialog).getByText('Choose a date.')).toBeTruthy() // nothing to clear yet
    expect(calls(fn, 'PUT', '/api/v1/vehicles/5/expiries/pucc')).toHaveLength(0)
    await user.type(within(dialog).getByLabelText('Valid until'), '2027-01-15')
    await user.click(within(dialog).getByRole('button', { name: 'Save date' }))

    expect(await screen.findByText(/PUCC date set to 15-01-2027/)).toBeTruthy()
    const [put] = calls(fn, 'PUT', '/api/v1/vehicles/5/expiries/pucc')
    expect(body(put)).toEqual({ valid_until: '2027-01-15' })
    expect((put.init.headers as Record<string, string>)['X-CSRF-Token']).toBe('tok')
    await waitFor(() => expect(calls(fn, 'GET', '/api/v1/vehicles/5').length).toBeGreaterThan(before))
    const row2 = screen.getByRole('rowheader', { name: 'PUCC' }).closest('tr') as HTMLElement
    expect(within(row2).getByText(/15-01-2027/)).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.textContent).toContain('PUCC date set'))
  })

  it('clears a date with null and shows an expired date as expired', async () => {
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5': makeVehicle({ expiries: [makeExpiry({ valid_until: '2026-11-01', days_left: -28 })] }),
        'PUT /api/v1/vehicles/5/expiries/insurance': jsonResponse(200, makeVehicle({ expiries: [] })),
      }),
    )
    renderApp('/vehicles/5')
    const row = (await screen.findByRole('rowheader', { name: 'Insurance' })).closest('tr') as HTMLElement
    expect(within(row).getByText('Expired')).toBeTruthy()
    expect(within(row).getByText(/expired 28 days ago/)).toBeTruthy()
    await user.click(within(row).getByRole('button', { name: /Change date/ }))
    const dialog = await screen.findByRole('dialog')
    await user.clear(within(dialog).getByLabelText('Valid until'))
    await user.click(within(dialog).getByRole('button', { name: 'Clear date' }))
    expect(await screen.findByText(/Insurance date cleared/)).toBeTruthy()
    expect(body(calls(fn, 'PUT', '/api/v1/vehicles/5/expiries/insurance')[0])).toEqual({ valid_until: null })
  })

  it('shows the history of one type, newest first, only after it is asked for', async () => {
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5/expiries/insurance/history': {
          expiry_type: 'insurance',
          items: [
            makeExpiry({ valid_until: '2026-12-20', source: 'lookup', recorded_by: null }),
            makeExpiry({ valid_until: '2025-12-19', source: 'document', recorded_by: { id: 3, name: 'Meena Admin' } }),
          ],
        },
      }),
    )
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    expect(calls(fn, 'GET', '/api/v1/vehicles/5/expiries/insurance/history')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'History of Insurance' }))
    const table = await screen.findByRole('table', { name: /Insurance history, newest first/ })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[0].textContent).toContain('20-12-2026')
    expect(rows[0].textContent).toContain('From a lookup')
    expect(rows[0].textContent).toContain('(current)')
    expect(rows[1].textContent).toContain('19-12-2025')
    expect(rows[1].textContent).toContain('Meena Admin')
    expect(rows[1].textContent).toContain('From a document')
    await user.click(screen.getByRole('button', { name: 'Hide history of Insurance' }))
    expect(screen.queryByRole('table', { name: /Insurance history/ })).toBeNull()
  })
})

describe('reminders of a vehicle', () => {
  it('marks done with a note, refreshes the list and moves focus to the confirmation', async () => {
    let closed = false
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/reminders': () => jsonResponse(200, page(closed ? [] : [makeReminder()])),
        'POST /api/v1/reminders/81/done': () => {
          closed = true
          return jsonResponse(200, makeReminder({ status: 'done' }))
        },
      }),
    )
    renderApp('/vehicles/5')
    const done = await screen.findByRole('button', { name: /^Done/ })
    await user.click(done)
    const dialog = await screen.findByRole('dialog', { name: /Mark Insurance reminder done/ })
    await user.type(within(dialog).getByLabelText('Note (optional)'), 'Called, will renew')
    await user.click(within(dialog).getByRole('button', { name: 'Mark done' }))
    const status = await screen.findByText('Insurance reminder for KA01AB1234 marked done.')
    await waitFor(() => expect(document.activeElement).toBe(status))
    expect(body(calls(fn, 'POST', '/api/v1/reminders/81/done')[0])).toEqual({ note: 'Called, will renew' })
    await waitFor(() => expect(screen.getByText('No reminders match.')).toBeTruthy())
    expect(screen.queryByRole('button', { name: /^Done/ })).toBeNull()
  })

  it('needs a reason to dismiss', async () => {
    let closed = false
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/reminders': () => jsonResponse(200, page(closed ? [] : [makeReminder()])),
        'POST /api/v1/reminders/81/dismiss': () => {
          closed = true
          return jsonResponse(200, makeReminder({ status: 'dismissed' }))
        },
      }),
    )
    renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: /^Dismiss/ }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Dismiss reminder' }))
    expect(within(dialog).getByText('Enter a reason.')).toBeTruthy()
    expect(calls(fn, 'POST', '/api/v1/reminders/81/dismiss')).toHaveLength(0)
    await user.type(within(dialog).getByLabelText('Reason'), 'Vehicle sold')
    await user.click(within(dialog).getByRole('button', { name: 'Dismiss reminder' }))
    const status = await screen.findByText('Insurance reminder for KA01AB1234 dismissed.')
    await waitFor(() => expect(document.activeElement).toBe(status))
    expect(body(calls(fn, 'POST', '/api/v1/reminders/81/dismiss')[0])).toEqual({ reason: 'Vehicle sold' })
  })

  it('shows the server message when a reminder was already closed', async () => {
    stubFetch(
      base(employeeUser, {
        'GET /api/v1/reminders': page([makeReminder()]),
        'POST /api/v1/reminders/81/done': jsonResponse(422, { detail: 'This reminder is already done.' }),
      }),
    )
    renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: /^Done/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Mark done' }))
    expect(await within(dialog).findByText('This reminder is already done.')).toBeTruthy()
  })

  it('gives a WhatsApp link only when the server did, and opening it does not close the reminder', async () => {
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/reminders': page([makeReminder(), makeReminder({ id: 82, expiry_type: 'pucc', status: 'pending', whatsapp_link: null })]),
      }),
    )
    renderApp('/vehicles/5')
    const link = await screen.findByRole('link', { name: /Open WhatsApp/ })
    expect(link.getAttribute('href')).toBe('https://wa.me/919876543210?text=Hello')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(screen.getAllByRole('link', { name: /Open WhatsApp/ })).toHaveLength(1)
    expect(screen.getByText(/no valid Indian mobile number/)).toBeTruthy()
    await user.click(link).catch(() => undefined)
    expect(calls(fn, 'POST', '/api/v1/reminders/81/done')).toHaveLength(0)
  })
})

describe('vehicle lookup and CAPTCHA', () => {
  let created: string[]
  let revoked: string[]
  beforeEach(() => {
    created = []
    revoked = []
    let n = 0
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: vi.fn(() => {
          const u = `blob:captcha-${++n}`
          created.push(u)
          return u
        }),
        revokeObjectURL: vi.fn((u: string) => revoked.push(u)),
      }),
    )
    pollConfig.ms = 25
  })
  afterEach(() => {
    pollConfig.ms = 2500
  })

  const png = () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } })
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString()

  /** The list answers from a script: each poll takes the next state, the last one repeats. */
  function scripted(states: object[][]) {
    let i = 0
    return () => jsonResponse(200, { items: states[Math.min(i++, states.length - 1)] })
  }

  it('starts a lookup, follows it, and applies dates only as the server says', async () => {
    const done = makeLookup({
      status: 'completed',
      finished_at: '2026-11-29T05:01:00Z',
      result: {
        expiries: { insurance: '2027-01-10', pucc: '2026-12-31' },
        applied: ['pucc'],
        not_applied: ['insurance'],
        challan_status: 'pending',
        challan_count: 2,
      },
    })
    let started = false
    const fn = stubFetch(
      base(employeeUser, {
        'POST /api/v1/vehicles/5/lookups': () => {
          started = true
          return jsonResponse(202, makeLookup())
        },
        'GET /api/v1/vehicles/5/lookups': () => jsonResponse(200, { items: started ? [calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length > 3 ? done : makeLookup()] : [] }),
      }),
    )
    renderApp('/vehicles/5')
    expect(await screen.findByText('No lookups yet.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Look up details' }))
    expect(await screen.findByText(/Waiting: the lookup is running/)).toBeTruthy()
    expect(calls(fn, 'POST', '/api/v1/vehicles/5/lookups')).toHaveLength(1)
    expect((screen.getByRole('button', { name: 'Look up details' }) as HTMLButtonElement).disabled).toBe(true)

    expect(await screen.findByText(/Lookup finished: Done\./)).toBeTruthy()
    expect(screen.getByText(/Insurance: 10-01-2027/).textContent).toContain('not applied because the vehicle already has a later date')
    expect(screen.getByText(/PUCC: 31-12-2026/).textContent).toContain('updated on the vehicle')
    expect(screen.getByText(/Challans: pending \(2\)/)).toBeTruthy()
    // the vehicle was reloaded so applied dates show
    expect(calls(fn, 'GET', '/api/v1/vehicles/5').length).toBeGreaterThan(1)
    // a finished lookup is not polled any more
    const count = calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length
    await new Promise((r) => setTimeout(r, 150))
    expect(calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length).toBe(count)
    // and it never asked for a CAPTCHA
    expect(calls(fn, 'GET', '/api/v1/vehicle-lookups/91/captcha')).toHaveLength(0)
  })

  it('shows the CAPTCHA, posts the answer, and frees the image when it is replaced', async () => {
    const waiting = (expires: string) => makeLookup({ status: 'waiting_for_captcha', captcha_expires_at: expires })
    const first = inMinutes(4.5)
    const second = inMinutes(5)
    let answered = false
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5/lookups': () => jsonResponse(200, { items: [answered ? waiting(second) : waiting(first)] }),
        'GET /api/v1/vehicle-lookups/91/captcha': png,
        'POST /api/v1/vehicle-lookups/91/captcha': () => {
          answered = true // the portal said "wrong": a fresh CAPTCHA is waiting
          return jsonResponse(202, waiting(second))
        },
      }),
    )
    renderApp('/vehicles/5')
    const img = await screen.findByAltText('CAPTCHA to type')
    expect(img.getAttribute('src')).toBe('blob:captcha-1')
    expect(screen.getByText(/Time left: 4:\d\d/)).toBeTruthy()
    expect(screen.getByText(/After 5 attempts the lookup stops/)).toBeTruthy()
    expect(screen.queryByText(/answer was not accepted/)).toBeNull() // nothing was answered yet

    const input = screen.getByLabelText('Characters in the image')
    await waitFor(() => expect(document.activeElement).toBe(input))
    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(screen.getByText('Type the characters you see in the image.')).toBeTruthy()
    expect(calls(fn, 'POST', '/api/v1/vehicle-lookups/91/captcha')).toHaveLength(0)

    await user.type(input, 'k7p2x')
    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    await waitFor(() => expect(created).toContain('blob:captcha-2'))
    expect(body(calls(fn, 'POST', '/api/v1/vehicle-lookups/91/captcha')[0])).toEqual({ answer: 'k7p2x' })
    // the old picture's local address is freed once the new CAPTCHA replaces it
    expect(revoked).toContain('blob:captcha-1')
    expect((await screen.findByAltText('CAPTCHA to type')).getAttribute('src')).toBe('blob:captcha-2')
    const again = screen.getByLabelText('Characters in the image') as HTMLInputElement
    expect(again.value).toBe('')
    const notAccepted = await screen.findByText('That answer was not accepted. Here is a new image; try again.')
    expect(notAccepted.getAttribute('role')).toBe('status')
    await waitFor(() => expect(document.activeElement).toBe(again))
    // polling the list does not fetch the image again
    await new Promise((r) => setTimeout(r, 120))
    expect(calls(fn, 'GET', '/api/v1/vehicle-lookups/91/captcha')).toHaveLength(2)
  })

  it('frees the CAPTCHA image and stops polling when the page is left', async () => {
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5/lookups': { items: [makeLookup({ status: 'waiting_for_captcha', captcha_expires_at: inMinutes(4) })] },
        'GET /api/v1/vehicle-lookups/91/captcha': png,
      }),
    )
    const { unmount } = renderApp('/vehicles/5')
    await screen.findByAltText('CAPTCHA to type')
    await waitFor(() => expect(calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length).toBeGreaterThan(2)) // it polls while waiting
    unmount()
    expect(revoked).toContain('blob:captcha-1')
    const count = calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length
    await new Promise((r) => setTimeout(r, 150))
    expect(calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length).toBe(count)
  })

  it('moves from waiting to needs-CAPTCHA to finished states', async () => {
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5/lookups': scripted([
          [makeLookup()],
          [makeLookup({ status: 'waiting_for_captcha', captcha_expires_at: inMinutes(3) })],
          [makeLookup({ status: 'failed', failure_reason: 'Too many CAPTCHA attempts; start a new lookup.', finished_at: '2026-11-29T05:05:00Z' })],
        ]),
        'GET /api/v1/vehicle-lookups/91/captcha': png,
      }),
    )
    renderApp('/vehicles/5')
    expect(await screen.findByText(/Waiting: the lookup is running/)).toBeTruthy()
    expect(await screen.findByRole('group', { name: 'CAPTCHA needed' })).toBeTruthy()
    expect(await screen.findByText(/Lookup finished: Failed\./)).toBeTruthy()
    expect(screen.getByText(/Too many CAPTCHA attempts; start a new lookup\./)).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'CAPTCHA needed' })).toBeNull()
    expect(revoked).toContain('blob:captcha-1')
    expect((screen.getByRole('button', { name: 'Look up details' }) as HTMLButtonElement).disabled).toBe(false)
    const count = calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length
    await new Promise((r) => setTimeout(r, 120))
    expect(calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length).toBe(count)
  })

  it('does not accept an answer after the CAPTCHA time ran out', async () => {
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5/lookups': { items: [makeLookup({ status: 'waiting_for_captcha', captcha_expires_at: inMinutes(-1) })] },
        'GET /api/v1/vehicle-lookups/91/captcha': png,
      }),
    )
    renderApp('/vehicles/5')
    expect(await screen.findByText(/This CAPTCHA has expired\. Start a new lookup\./)).toBeTruthy()
    expect((screen.getByLabelText('Characters in the image') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Send answer' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText(/Time left/)).toBeNull()
    expect(calls(fn, 'POST', '/api/v1/vehicle-lookups/91/captcha')).toHaveLength(0)
  })

  it('shows an expired lookup and the server reason when a lookup is already running', async () => {
    stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5/lookups': { items: [makeLookup({ status: 'expired', failure_reason: 'The CAPTCHA was not answered in time.', finished_at: '2026-11-29T05:10:00Z' })] },
        'POST /api/v1/vehicles/5/lookups': jsonResponse(409, { detail: 'A lookup for this vehicle is already in progress.' }),
      }),
    )
    renderApp('/vehicles/5')
    expect(await screen.findByText(/Expired \(CAPTCHA not answered in time\)/)).toBeTruthy()
    expect(screen.getByText(/The CAPTCHA was not answered in time\./)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Look up details' }))
    expect(await screen.findByText('A lookup for this vehicle is already in progress.')).toBeTruthy()
  })

  it('shows why the CAPTCHA image could not load and offers to try again', async () => {
    let n = 0
    stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5/lookups': { items: [makeLookup({ status: 'waiting_for_captcha', captcha_expires_at: inMinutes(4) })] },
        'GET /api/v1/vehicle-lookups/91/captcha': () => (n++ === 0 ? jsonResponse(404, { detail: 'No CAPTCHA is waiting for this lookup.' }) : png()),
      }),
    )
    renderApp('/vehicles/5')
    expect(await screen.findByText('No CAPTCHA is waiting for this lookup.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Load the image again' }))
    expect(await screen.findByAltText('CAPTCHA to type')).toBeTruthy()
  })
})

describe('moving between vehicles', () => {
  const FULL = { chassis_number: 'MA3EXAMPLE654321', engine_number: 'ENG998877', identifiers_masked: false }
  /** Vehicles 5 and 4 are the employee's own (id 2); vehicle 3 belongs to someone else. */
  function vehicleRoutes(id: number, over: Record<string, unknown> = {}) {
    return {
      [`GET /api/v1/vehicles/${id}`]: (url: URL) =>
        jsonResponse(200, makeVehicle({ id, registration_number: `KA0${id}XX000${id}`, ...over, ...(url.searchParams.get('reveal') === 'true' ? FULL : {}) })),
      [`GET /api/v1/vehicles/${id}/lookups`]: { items: [] },
    }
  }
  const routes = () => ({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/reminders': page([]),
    ...vehicleRoutes(5),
    ...vehicleRoutes(3, { assigned_to: { id: 99, name: 'Someone Else' } }),
    ...vehicleRoutes(4),
  })

  it('never shows the numbers revealed on one vehicle under another', async () => {
    stubFetch(routes())
    const { router } = renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: 'Reveal chassis and engine numbers' }))
    expect(await screen.findByText('MA3EXAMPLE654321')).toBeTruthy()

    await act(async () => {
      await router.navigate('/vehicles/3')
    })
    await screen.findByRole('heading', { name: 'KA03XX0003' })
    expect(screen.queryByText('MA3EXAMPLE654321')).toBeNull()
    expect(screen.queryByText('ENG998877')).toBeNull()
    expect(screen.getByText('****4321')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Reveal|Hide numbers/ })).toBeNull() // not responsible: no way to reveal

    // a vehicle the employee is responsible for starts hidden, with Reveal offered
    await act(async () => {
      await router.navigate('/vehicles/4')
    })
    await screen.findByRole('heading', { name: 'KA04XX0004' })
    expect(screen.queryByText('MA3EXAMPLE654321')).toBeNull()
    expect(screen.getByText('****4321')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reveal chassis and engine numbers' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Hide numbers' })).toBeNull()
  })

  it('does not carry a saved notice to the next vehicle', async () => {
    stubFetch({ ...routes(), 'PATCH /api/v1/vehicles/5': jsonResponse(200, makeVehicle({ owner_name: 'New Owner' })) })
    const { router } = renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: 'Edit vehicle' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Owner name (optional)'), 'x')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Vehicle details saved.')
    await act(async () => {
      await router.navigate('/vehicles/4')
    })
    await screen.findByRole('heading', { name: 'KA04XX0004' })
    expect(screen.queryByText('Vehicle details saved.')).toBeNull()
  })
})

describe('what the vehicle form offers', () => {
  it('hides the chassis and engine fields from an employee who is not responsible', async () => {
    stubFetch(base(employeeUser, { 'GET /api/v1/vehicles/5': makeVehicle({ assigned_to: { id: 99, name: 'Someone Else' } }) }))
    renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: 'Edit vehicle' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Owner name (optional)')).toBeTruthy()
    expect(within(dialog).queryByLabelText(/Chassis number/)).toBeNull()
    expect(within(dialog).queryByLabelText(/Engine number/)).toBeNull()
  })

  it('offers them to the responsible employee', async () => {
    stubFetch(base(employeeUser))
    renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: 'Edit vehicle' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText(/Chassis number/)).toBeTruthy()
    expect(within(dialog).getByLabelText(/Engine number/)).toBeTruthy()
  })

  it('hides revealed numbers after the details are saved', async () => {
    stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5': (url: URL) => jsonResponse(200, makeVehicle(url.searchParams.get('reveal') === 'true' ? { chassis_number: 'MA3EXAMPLE654321', engine_number: 'ENG998877', identifiers_masked: false } : {})),
        'PATCH /api/v1/vehicles/5': jsonResponse(200, makeVehicle({ owner_name: 'New Owner' })),
      }),
    )
    renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: 'Reveal chassis and engine numbers' }))
    await screen.findByText('MA3EXAMPLE654321')
    await user.click(screen.getByRole('button', { name: 'Edit vehicle' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Owner name (optional)'), 'x')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Vehicle details saved.')
    expect(screen.queryByText('MA3EXAMPLE654321')).toBeNull()
    expect(screen.queryByText('ENG998877')).toBeNull()
    expect(screen.getByRole('button', { name: 'Reveal chassis and engine numbers' })).toBeTruthy()
  })
})

describe('a CAPTCHA whose time ran out', () => {
  const png = () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } })
  beforeEach(() => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:c'), revokeObjectURL: vi.fn() }))
    pollConfig.ms = 25
  })
  afterEach(() => {
    pollConfig.ms = 2500
  })

  it('stops polling, enables a new lookup, and tells the server once more by asking for the image', async () => {
    const expires = new Date(Date.now() + 1200).toISOString()
    let imageGets = 0
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5/lookups': { items: [makeLookup({ status: 'waiting_for_captcha', captcha_expires_at: expires })] },
        'GET /api/v1/vehicle-lookups/91/captcha': () => (++imageGets === 1 ? png() : jsonResponse(404, { detail: 'The CAPTCHA has expired.' })),
      }),
    )
    renderApp('/vehicles/5')
    await screen.findByText(/Time left/)
    const start = screen.getByRole('button', { name: 'Look up details' }) as HTMLButtonElement
    expect(start.disabled).toBe(true) // a CAPTCHA is still being waited for
    await screen.findByText(/This CAPTCHA has expired\. Start a new lookup\./, undefined, { timeout: 4000 })
    await waitFor(() => expect(start.disabled).toBe(false))
    expect(imageGets).toBe(2) // the image was asked for again, which is what makes the server record the expiry
    await new Promise((r) => setTimeout(r, 40))
    const count = calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length
    await new Promise((r) => setTimeout(r, 200)) // many poll intervals
    expect(calls(fn, 'GET', '/api/v1/vehicles/5/lookups').length).toBe(count)
    expect(imageGets).toBe(2)
  }, 10_000)

  it('does not take an answer even if the form is submitted another way', async () => {
    const fn = stubFetch(
      base(employeeUser, {
        'GET /api/v1/vehicles/5/lookups': { items: [makeLookup({ status: 'waiting_for_captcha', captcha_expires_at: new Date(Date.now() - 60_000).toISOString() })] },
        'GET /api/v1/vehicle-lookups/91/captcha': png,
      }),
    )
    renderApp('/vehicles/5')
    await screen.findByText(/This CAPTCHA has expired/)
    const form = (screen.getByLabelText('Characters in the image') as HTMLInputElement).closest('form') as HTMLFormElement
    fireEvent.submit(form)
    expect(screen.queryByText('Type the characters you see in the image.')).toBeNull() // returned before even checking the text
    expect(calls(fn, 'POST', '/api/v1/vehicle-lookups/91/captcha')).toHaveLength(0)
  })
})

describe('setting a date twice', () => {
  it('sends one request when the form is submitted again while saving', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const fn = stubFetch(
      base(employeeUser, {
        'PUT /api/v1/vehicles/5/expiries/pucc': async () => {
          await gate
          return jsonResponse(200, makeVehicle())
        },
      }),
    )
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    const row = screen.getByRole('rowheader', { name: 'PUCC' }).closest('tr') as HTMLElement
    await user.click(within(row).getByRole('button', { name: /Set date/ }))
    const dialog = await screen.findByRole('dialog', { name: 'PUCC valid until' })
    await user.type(within(dialog).getByLabelText('Valid until'), '2027-01-15')
    const form = dialog.querySelector('form') as HTMLFormElement
    fireEvent.submit(form)
    await waitFor(() => expect(calls(fn, 'PUT', '/api/v1/vehicles/5/expiries/pucc')).toHaveLength(1))
    fireEvent.submit(form)
    fireEvent.submit(form)
    await new Promise((r) => setTimeout(r, 30))
    expect(calls(fn, 'PUT', '/api/v1/vehicles/5/expiries/pucc')).toHaveLength(1)
    release()
    await screen.findByText(/PUCC date set/)
  })
})
