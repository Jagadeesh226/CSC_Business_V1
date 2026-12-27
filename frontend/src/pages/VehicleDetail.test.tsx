import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeExpiry, makeReminder, makeVehicle, page } from '../test/fixtures'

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
    ...extra,
  }
}

describe('vehicle page', () => {
  it('shows the details with the full chassis and engine numbers and links to the customer', async () => {
    stubFetch(base(employeeUser))
    renderApp('/vehicles/5')
    expect(await screen.findByRole('heading', { name: 'KA01AB1234' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Ravi Kumar' }).getAttribute('href')).toBe('/customers/7')
    expect(screen.getByText('MA3EXAMPLE654321')).toBeTruthy()
    expect(screen.getByText('ENG998877')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Reveal|Hide numbers/ })).toBeNull()
    expect(document.body.textContent).not.toMatch(/masked|Recorded in the audit log/i)
    expect(screen.getByRole('link', { name: 'All vehicles' }).getAttribute('href')).toBe('/vehicles')
  })

  it.each([
    ['the customer\u2019s own number, shown', { customer: { id: 7, name: 'Ravi Kumar', phone: '9876543210' } }, 'Customer\u2019s own number (9876543210)'],
    ['a customer without a number', { customer: { id: 7, name: 'Ravi Kumar', phone: null } }, 'None yet'],
    ['its own number', { customer: { id: 7, name: 'Ravi Kumar', phone: '9876543210' }, contact_phone: '9123456780' }, '9123456780'],
  ])('says where reminders go: %s', async (_what, over, text) => {
    stubFetch(base(employeeUser, { 'GET /api/v1/vehicles/5': makeVehicle(over) }))
    renderApp('/vehicles/5')
    expect((await screen.findByText('Reminder mobile number')).nextElementSibling?.textContent).toBe(text)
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

  it('shows the full numbers to an employee who is not responsible too, and never asks the server to reveal', async () => {
    const fn = stubFetch(base(employeeUser, { 'GET /api/v1/vehicles/5': makeVehicle({ assigned_to: { id: 99, name: 'Someone Else' } }) }))
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    expect(screen.getByText('MA3EXAMPLE654321')).toBeTruthy()
    expect(screen.getByText('ENG998877')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Reveal/ })).toBeNull()
    expect(screen.queryByText(/Only an admin or the employee responsible/)).toBeNull()
    expect(calls(fn, 'GET', '/api/v1/vehicles/5').every((c) => !c.url.searchParams.has('reveal'))).toBe(true)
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

describe('moving between vehicles', () => {
  /** Vehicles 5 and 4 are the employee's own (id 2); vehicle 3 belongs to someone else. */
  function vehicleRoutes(id: number, over: Record<string, unknown> = {}) {
    return {
      [`GET /api/v1/vehicles/${id}`]: () =>
        jsonResponse(200, makeVehicle({ id, registration_number: `KA0${id}XX000${id}`, ...over })),
    }
  }
  const routes = () => ({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/reminders': page([]),
    ...vehicleRoutes(5),
    ...vehicleRoutes(3, { assigned_to: { id: 99, name: 'Someone Else' } }),
    ...vehicleRoutes(4),
  })

  it('shows each vehicle its own full numbers when moving between vehicles', async () => {
    stubFetch({
      ...routes(),
      'GET /api/v1/vehicles/4': jsonResponse(200, makeVehicle({ id: 4, registration_number: 'KA04XX0004', chassis_number: 'MA3OTHER000000004', engine_number: 'ENG000004' })),
    })
    const { router } = renderApp('/vehicles/5')
    expect(await screen.findByText('MA3EXAMPLE654321')).toBeTruthy()
    await act(async () => {
      await router.navigate('/vehicles/4')
    })
    await screen.findByRole('heading', { name: 'KA04XX0004' })
    expect(screen.queryByText('MA3EXAMPLE654321')).toBeNull()
    expect(screen.getByText('MA3OTHER000000004')).toBeTruthy()
    expect(screen.getByText('ENG000004')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Reveal|Hide numbers/ })).toBeNull()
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

  it('fills the chassis and engine fields with the current full numbers and sends only a changed number', async () => {
    const fn = stubFetch(base(employeeUser, { 'PATCH /api/v1/vehicles/5': jsonResponse(200, makeVehicle({ engine_number: 'ENG111222' })) }))
    renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: 'Edit vehicle' }))
    const dialog = await screen.findByRole('dialog')
    expect((within(dialog).getByLabelText(/Chassis number/) as HTMLInputElement).value).toBe('MA3EXAMPLE654321')
    const engine = within(dialog).getByLabelText(/Engine number/) as HTMLInputElement
    expect(engine.value).toBe('ENG998877')
    await user.clear(engine)
    await user.type(engine, 'ENG111222')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Vehicle details saved.')
    expect(body(calls(fn, 'PATCH', '/api/v1/vehicles/5')[0])).toEqual({ engine_number: 'ENG111222' })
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
