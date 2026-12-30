import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeChecklist, makeJob, noFees, page } from '../test/fixtures'

const user = userEvent.setup({ applyAccept: false })

const unpaid = { fees_total: '1000.00', paid: '0.00', balance: '1000.00', state: 'unpaid' as const }
const afterPay = { fees_total: '1000.00', paid: '400.00', balance: '600.00', state: 'partial' as const }
const receipt = {
  id: 61,
  receipt_number: 'RCP-2026-000001',
  issued_at: '2026-11-28T06:00:00Z',
  issued_by: { id: 2, name: 'Ravi Employee' },
  cancelled: false,
  cancelled_at: null,
  cancel_reason: null,
}
function makePayment(over: Record<string, unknown> = {}) {
  return {
    id: 51,
    job_id: 21,
    amount: '400.00',
    method: 'upi',
    reference_number: 'UTR123',
    notes: null,
    balance_after: '600.00',
    status: 'received',
    received_at: '2026-11-28T06:00:00Z',
    recorded_by: { id: 2, name: 'Ravi Employee' },
    voided_at: null,
    voided_by: null,
    void_reason: null,
    receipt,
    ...over,
  }
}
const recordedBody = (over: Record<string, unknown> = {}) => ({ ...makePayment(), summary: afterPay, replayed: false, ...over })

function routes(me: object, job = makeJob({ payment_summary: unpaid }), extra: Record<string, unknown> = {}) {
  return {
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
  }
}

function postsTo(fn: ReturnType<typeof stubFetch>) {
  return fn.mock.calls.filter(([u, i]) => String(u).endsWith('/jobs/21/payments') && (i as RequestInit).method === 'POST') as [string, RequestInit][]
}
const keyOf = (call: [string, RequestInit]) => (call[1].headers as Record<string, string>)['Idempotency-Key']

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
  sessionStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

describe('record payment', () => {
  it('prefills the balance, sends an Idempotency-Key and shows the receipt with a Print button', async () => {
    const fn = stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(201, recordedBody()) }))
    renderApp('/jobs/21')
    const amount = await screen.findByLabelText('Amount received (INR)')
    expect((amount as HTMLInputElement).value).toBe('1000.00')
    await user.clear(amount)
    await user.type(amount, '400')
    await user.selectOptions(screen.getByLabelText('Method'), 'upi')
    await user.type(screen.getByLabelText('UPI transaction ID (12 digits)'), '123456789012')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))

    expect(await screen.findByText(/Payment of ₹400\.00 recorded\. Receipt RCP-2026-000001/)).toBeTruthy()
    const [call] = postsTo(fn)
    expect(keyOf(call)).toMatch(/^[A-Za-z0-9._:-]{8,100}$/)
    expect((call[1].headers as Record<string, string>)['X-CSRF-Token']).toBe('tok')
    expect(JSON.parse(String(call[1].body))).toEqual({ amount: '400.00', method: 'upi', reference_number: '123456789012', notes: null, allow_used_reference: false })
    expect(screen.getByRole('button', { name: /Print receipt/ })).toBeTruthy()
    // The receipt itself opens from its row in the table.
    expect(screen.queryByRole('link', { name: /Open receipt/ })).toBeNull()
    // nothing was printed automatically
    expect(fn.mock.calls.some(([u]) => String(u).includes('/print'))).toBe(false)
  })

  it('reuses the same key when the same payment is retried after a network failure, then uses a new key after success', async () => {
    let n = 0
    const fn = stubFetch(
      routes(employeeUser, undefined, {
        'POST /api/v1/jobs/21/payments': () => {
          n += 1
          if (n === 1) throw new TypeError('network down')
          return jsonResponse(201, recordedBody())
        },
      }),
    )
    renderApp('/jobs/21')
    await screen.findByLabelText('Amount received (INR)')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText(/We couldn't confirm this payment/)).toBeTruthy()
    expect(screen.getByText(/won't record it twice/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/Payment of ₹400\.00 recorded/)
    const [first, second] = postsTo(fn)
    expect(keyOf(second)).toBe(keyOf(first))

    // A genuinely new payment gets a new key.
    await user.click(screen.getByRole('button', { name: 'Record another payment' }))
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(postsTo(fn).length).toBe(3))
    expect(keyOf(postsTo(fn)[2])).not.toBe(keyOf(first))
  })

  it('sends one request with one key on a double click', async () => {
    let release: (r: Response) => void = () => {}
    const fn = stubFetch(
      routes(employeeUser, undefined, {
        'POST /api/v1/jobs/21/payments': () => new Promise<Response>((res) => (release = res)),
      }),
    )
    renderApp('/jobs/21')
    const button = await screen.findByRole('button', { name: 'Record payment' })
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(postsTo(fn).length).toBe(1))
    expect((screen.getByRole('button', { name: 'Recording...' }) as HTMLButtonElement).disabled).toBe(true)
    release(jsonResponse(201, recordedBody()))
    await screen.findByText(/Payment of/)
    expect(postsTo(fn).length).toBe(1)
  })

  it('sends one request when the form is submitted twice while the first is pending (useOnce)', async () => {
    let release: (r: Response) => void = () => {}
    const fn = stubFetch(
      routes(employeeUser, undefined, {
        'POST /api/v1/jobs/21/payments': () => new Promise<Response>((res) => (release = res)),
      }),
    )
    renderApp('/jobs/21')
    const form = await screen.findByRole('form', { name: 'Record a payment' })
    fireEvent.submit(form)
    fireEvent.submit(form)
    await waitFor(() => expect(postsTo(fn).length).toBe(1))
    await new Promise((r) => setTimeout(r, 30))
    expect(postsTo(fn).length).toBe(1)
    release(jsonResponse(201, recordedBody()))
    await screen.findByText(/Payment of/)
    expect(postsTo(fn).length).toBe(1)
  })

  it('uses a fresh key after a definite refusal (nothing was recorded)', async () => {
    const fn = stubFetch(
      routes(employeeUser, undefined, {
        'POST /api/v1/jobs/21/payments': jsonResponse(422, { detail: 'The amount is more than the balance due (Rs 600.00).' }),
      }),
    )
    renderApp('/jobs/21')
    await screen.findByLabelText('Amount received (INR)')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText('The amount is more than the balance due (Rs 600.00).')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(postsTo(fn).length).toBe(2))
    expect(keyOf(postsTo(fn)[1])).not.toBe(keyOf(postsTo(fn)[0]))
  })

  it('keeps the key after a lost response even when the person edits the notes (S1)', async () => {
    let n = 0
    const fn = stubFetch(
      routes(employeeUser, undefined, {
        'POST /api/v1/jobs/21/payments': () => {
          n += 1
          if (n === 1) throw new TypeError('network down')
          return jsonResponse(201, recordedBody())
        },
      }),
    )
    renderApp('/jobs/21')
    await screen.findByLabelText('Amount received (INR)')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/We couldn't confirm this payment/)
    await user.type(screen.getByLabelText('Notes (optional)'), 'paid at counter')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/Payment of/)
    expect(keyOf(postsTo(fn)[1])).toBe(keyOf(postsTo(fn)[0]))
  })

  it('keeps the key and the typed values when a refetch changes the balance after a lost response (B1)', async () => {
    let n = 0
    let balanceNow: typeof unpaid | typeof afterPay = unpaid
    const fn = stubFetch(
      routes(employeeUser, undefined, {
        'GET /api/v1/jobs/21': () => jsonResponse(200, makeJob({ payment_summary: balanceNow })),
        'GET /api/v1/jobs/21/payments': () => jsonResponse(200, { items: [], summary: balanceNow }),
        'POST /api/v1/jobs/21/payments': () => {
          n += 1
          if (n === 1) {
            balanceNow = afterPay // the server did record it, we just never heard back
            throw new TypeError('network down')
          }
          return jsonResponse(200, recordedBody({ replayed: true }))
        },
      }),
    )
    renderApp('/jobs/21')
    const amount = await screen.findByLabelText('Amount received (INR)')
    await user.clear(amount)
    await user.type(amount, '400')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/We couldn't confirm this payment/)
    // the refetch brought the new balance; the form must not have been reset
    await screen.findByText('Balance due: ₹600.00')
    expect((screen.getByLabelText('Amount received (INR)') as HTMLInputElement).value).toBe('400')
    expect(screen.getByText(/We couldn't confirm this payment/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/already recorded earlier/)
    expect(keyOf(postsTo(fn)[1])).toBe(keyOf(postsTo(fn)[0]))
  })

  it('keeps the key after a server error (5xx)', async () => {
    let n = 0
    const fn = stubFetch(
      routes(employeeUser, undefined, {
        'POST /api/v1/jobs/21/payments': () => (++n === 1 ? jsonResponse(500, { detail: 'boom' }) : jsonResponse(201, recordedBody())),
      }),
    )
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    await screen.findByText(/We couldn't confirm this payment/)
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/Payment of/)
    expect(keyOf(postsTo(fn)[1])).toBe(keyOf(postsTo(fn)[0]))
  })

  it('on 409 says it was already recorded, refetches, and clears the key (S2)', async () => {
    let n = 0
    const fn = stubFetch(
      routes(employeeUser, undefined, {
        'POST /api/v1/jobs/21/payments': () => {
          n += 1
          if (n === 1) return jsonResponse(409, { detail: 'This Idempotency-Key was already used for a different payment request.' })
          return jsonResponse(201, recordedBody())
        },
      }),
    )
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText('This payment was already recorded. Check the payments list below.')).toBeTruthy()
    expect(screen.queryByText(/Idempotency/)).toBeNull()
    await waitFor(() => expect(fn.mock.calls.filter(([u, i]) => String(u).endsWith('/jobs/21/payments') && (i as RequestInit).method === 'GET').length).toBeGreaterThan(1))
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/Payment of/)
    expect(keyOf(postsTo(fn)[1])).not.toBe(keyOf(postsTo(fn)[0]))
  })

  it('moves focus to the amount after "Record another payment"', async () => {
    stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(201, recordedBody()) }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    await user.click(await screen.findByRole('button', { name: 'Record another payment' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Amount received (INR)')))
  })

  it('requires a reference for every method except cash', async () => {
    const fn = stubFetch(routes(employeeUser))
    renderApp('/jobs/21')
    await screen.findByLabelText('Amount received (INR)')
    await user.selectOptions(screen.getByLabelText('Method'), 'card')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText(/A card approval code must be exactly 6 letters or digits./)).toBeTruthy()
    expect(screen.getByLabelText('Card approval code (6 letters or digits)').getAttribute('aria-invalid')).toBe('true')
    expect(postsTo(fn).length).toBe(0)
  })

  it('does not send an amount above the balance, and shows the balance', async () => {
    const fn = stubFetch(routes(employeeUser))
    renderApp('/jobs/21')
    const amount = await screen.findByLabelText('Amount received (INR)')
    await user.clear(amount)
    await user.type(amount, '1000.01')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText(/more than the balance due \(₹1,000\.00\)/)).toBeTruthy()
    expect(postsTo(fn).length).toBe(0)
  })

  it('shows the server message when it refuses', async () => {
    stubFetch(
      routes(employeeUser, undefined, {
        'POST /api/v1/jobs/21/payments': jsonResponse(422, { detail: 'Payments cannot be recorded for a cancelled job.' }),
      }),
    )
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText('Payments cannot be recorded for a cancelled job.')).toBeTruthy()
  })

  it('treats a replayed result as success and says so neutrally', async () => {
    stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(200, recordedBody({ replayed: true })) }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText(/already recorded earlier, so nothing new was added\. Receipt RCP-2026-000001/)).toBeTruthy()
  })

  it('hides the form on a cancelled job', async () => {
    stubFetch(routes(adminUser, makeJob({ status: 'cancelled', payment_summary: unpaid })))
    renderApp('/jobs/21')
    expect(await screen.findByText(/This job is cancelled, so payments cannot be recorded/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull()
  })

  it('shows a retry notice, not a query error, when the payments reply has no body', async () => {
    // test/setup.ts fails any test that logs to console.error, which is where React Query reports undefined data.
    stubFetch(routes(employeeUser, makeJob({ payment_summary: unpaid }), { 'GET /api/v1/jobs/21/payments': new Response(null, { status: 204 }) }))
    renderApp('/jobs/21')
    expect(await screen.findByRole('button', { name: /try again|retry/i })).toBeTruthy()
  })

  it('allows recording on a completed job', async () => {
    stubFetch(routes(employeeUser, makeJob({ status: 'completed', payment_summary: unpaid })))
    renderApp('/jobs/21')
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeTruthy()
  })

  it('hides the form for an employee who is not assigned, but not for an admin', async () => {
    const job = makeJob({ assignees: [{ id: 99, name: 'Someone Else' }], payment_summary: unpaid })
    stubFetch(routes(employeeUser, job))
    const { unmount } = renderApp('/jobs/21')
    await screen.findByText('No payments recorded yet.')
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull()
    unmount()
    stubFetch(routes(adminUser, job))
    renderApp('/jobs/21')
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeTruthy()
  })

  it('hides the form when nothing is due', async () => {
    stubFetch(routes(employeeUser, makeJob({ payment_summary: { fees_total: '500.00', paid: '500.00', balance: '0.00', state: 'paid' as const } })))
    renderApp('/jobs/21')
    expect(await screen.findByText('Nothing is due on this job.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull()
  })
})

describe('payment list and void', () => {
  const listed = {
    items: [
      makePayment(),
      makePayment({
        id: 52,
        status: 'voided',
        void_reason: 'Wrong amount',
        receipt: { ...receipt, id: 62, receipt_number: 'RCP-2026-000002', cancelled: true, cancel_reason: 'Wrong amount' },
      }),
    ],
    summary: afterPay,
  }

  it('lists payments with receipt links and the voided state', async () => {
    stubFetch(routes(employeeUser, undefined, { 'GET /api/v1/jobs/21/payments': listed }))
    renderApp('/jobs/21')
    const link = await screen.findByRole('link', { name: 'RCP-2026-000001' })
    expect(link.getAttribute('href')).toBe('/receipts/61')
    const row = screen.getByRole('row', { name: /RCP-2026-000002/ })
    expect(within(row).getByText('Voided')).toBeTruthy()
    expect(within(row).getByText(/Wrong amount/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Void/ })).toBeNull()
  })

  it('shows Receipt, Service, Amount, Balance, Type and Status, and opens the receipt from a row click', async () => {
    stubFetch(routes(employeeUser, undefined, { 'GET /api/v1/jobs/21/payments': listed }))
    const { router } = renderApp('/jobs/21')
    const row = await screen.findByRole('row', { name: /RCP-2026-000001/ })
    const table = row.closest('table') as HTMLElement
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Receipt', 'Service', 'Amount', 'Balance', 'Type', 'Status'])
    expect(within(row).getByText('UPI')).toBeTruthy()
    expect(within(row).getByText('₹600.00')).toBeTruthy()
    await user.click(within(row).getByText('Received'))
    expect(router.state.location.pathname).toBe('/receipts/61')
  })

  it('keeps the admin Void button working without opening the receipt', async () => {
    stubFetch(routes(adminUser, undefined, { 'GET /api/v1/jobs/21/payments': { items: [makePayment()], summary: afterPay } }))
    const { router } = renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: /Void/ }))
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
    expect(router.state.location.pathname).toBe('/jobs/21')
  })

  it('returns focus to the Void button when the dialog is cancelled', async () => {
    stubFetch(routes(adminUser, undefined, { 'GET /api/v1/jobs/21/payments': { items: [makePayment()], summary: afterPay } }))
    renderApp('/jobs/21')
    const button = await screen.findByRole('button', { name: /Void/ })
    await user.click(button)
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('lets an admin void with a reason and refreshes', async () => {
    let voided = false
    const fn = stubFetch(
      routes(adminUser, undefined, {
        'GET /api/v1/jobs/21/payments': () => jsonResponse(200, voided ? { items: [makePayment({ status: 'voided', void_reason: 'Mistake' })], summary: unpaid } : { items: [makePayment()], summary: afterPay }),
        'POST /api/v1/payments/51/void': (_u: URL, init: RequestInit) => {
          voided = true
          expect(JSON.parse(String(init.body))).toEqual({ reason: 'Mistake' })
          return jsonResponse(200, { ...makePayment({ status: 'voided' }), summary: unpaid })
        },
      }),
    )
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: /Void/ }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Void payment' }))
    expect(await within(dialog).findByText('Enter a reason.')).toBeTruthy()
    expect(fn.mock.calls.some(([u]) => String(u).includes('/void'))).toBe(false)
    await user.type(within(dialog).getByLabelText('Reason for voiding'), 'Mistake')
    await user.click(within(dialog).getByRole('button', { name: 'Void payment' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(await screen.findByText(/Reason: Mistake/)).toBeTruthy()
    const notice = screen.getByText(/Payment of ₹400\.00 voided\. Receipt RCP-2026-000001 is now cancelled\./)
    expect(notice.getAttribute('role')).toBe('status')
    expect(document.activeElement).toBe(notice)
  })
})

describe('unconfirmed payment survives a reload (sessionStorage)', () => {
  const storeKey = (jobId = 21) => `csc.pendingPayment.${jobId}`
  const stored = (over: Record<string, unknown> = {}) =>
    JSON.stringify({ key: 'stored-key-12345', amount: '400.00', method: 'upi', reference: '987654321098', notes: 'n1', savedAt: Date.now(), ...over })

  it('restores key and values after a reload and resubmits with the SAME key', async () => {
    let n = 0
    const fn = stubFetch(
      routes(employeeUser, undefined, {
        'POST /api/v1/jobs/21/payments': () => {
          n += 1
          if (n === 1) throw new TypeError('network down')
          return jsonResponse(200, recordedBody({ replayed: true }))
        },
      }),
    )
    const first = renderApp('/jobs/21')
    const amount = await screen.findByLabelText('Amount received (INR)')
    await user.clear(amount)
    await user.type(amount, '400')
    await user.selectOptions(screen.getByLabelText('Method'), 'upi')
    await user.type(screen.getByLabelText('UPI transaction ID (12 digits)'), '987654321098')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/We couldn't confirm this payment/)
    const sentKey = keyOf(postsTo(fn)[0])
    expect(JSON.parse(sessionStorage.getItem(storeKey()) ?? '{}')).toMatchObject({ key: sentKey, amount: '400.00', method: 'upi', reference: '987654321098' })
    first.unmount() // a reload

    renderApp('/jobs/21')
    expect(await screen.findByText(/We couldn't confirm this payment/)).toBeTruthy()
    expect((await screen.findByLabelText('Amount received (INR)') as HTMLInputElement).value).toBe('400.00')
    expect((screen.getByLabelText('Method') as HTMLSelectElement).value).toBe('upi')
    expect((screen.getByLabelText('UPI transaction ID (12 digits)') as HTMLInputElement).value).toBe('987654321098')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/already recorded earlier/)
    expect(keyOf(postsTo(fn)[1])).toBe(sentKey)
    expect(sessionStorage.getItem(storeKey())).toBeNull() // success clears
  })

  it('retries an attempt kept with a type that is no longer offered as cash, with the same key', async () => {
    sessionStorage.setItem(storeKey(), stored({ method: 'cheque', reference: '123456' }))
    const fn = stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(409, { detail: 'Key reused.' }) }))
    renderApp('/jobs/21')
    await screen.findByText(/We couldn't confirm this payment/)
    expect((screen.getByLabelText('Method') as HTMLSelectElement).value).toBe('cash')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(postsTo(fn).length).toBe(1))
    expect(keyOf(postsTo(fn)[0])).toBe('stored-key-12345')
    expect(JSON.parse(String(postsTo(fn)[0][1].body))).toMatchObject({ method: 'cash', reference_number: null })
    await waitFor(() => expect(sessionStorage.getItem(storeKey())).toBeNull())
  })

  it('loads the payments list when it restores an attempt', async () => {
    sessionStorage.setItem(storeKey(), stored())
    const fn = stubFetch(routes(employeeUser))
    renderApp('/jobs/21')
    await screen.findByText(/We couldn't confirm this payment/)
    await waitFor(() => expect(fn.mock.calls.filter(([u, i]) => String(u).endsWith('/jobs/21/payments') && (i as RequestInit).method === 'GET').length).toBeGreaterThanOrEqual(1))
  })

  it('uses the stored key on the next submit', async () => {
    sessionStorage.setItem(storeKey(), stored())
    const fn = stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(201, recordedBody()) }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    await screen.findByText(/Payment of/)
    expect(keyOf(postsTo(fn)[0])).toBe('stored-key-12345')
  })

  it('clears storage on a definite refusal and on 409', async () => {
    for (const [status, detail] of [[422, 'Nothing is due.'], [409, 'key used']] as const) {
      sessionStorage.clear()
      stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(status, { detail }) }))
      const { unmount } = renderApp('/jobs/21')
      await user.click(await screen.findByRole('button', { name: 'Record payment' }))
      await waitFor(() => expect(screen.queryByText('Recording...')).toBeNull())
      await screen.findByRole('alert')
      expect(sessionStorage.getItem(storeKey())).toBeNull()
      unmount()
    }
  })

  it('keeps the entry after a server error', async () => {
    stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(503, { detail: 'down' }) }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    await screen.findByText(/We couldn't confirm this payment/)
    expect(sessionStorage.getItem(storeKey())).not.toBeNull()
  })

  it('ignores and removes an entry older than 24 hours, or a malformed one', async () => {
    sessionStorage.setItem(storeKey(), stored({ savedAt: Date.now() - 25 * 3600 * 1000 }))
    const fn = stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(201, recordedBody()) }))
    const first = renderApp('/jobs/21')
    await screen.findByLabelText('Amount received (INR)')
    expect(screen.queryByText(/We couldn't confirm this payment/)).toBeNull()
    expect(sessionStorage.getItem(storeKey())).toBeNull()
    first.unmount()
    sessionStorage.setItem(storeKey(), '{not json')
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    await screen.findByText(/Payment of/)
    expect(keyOf(postsTo(fn)[0])).not.toBe('stored-key-12345')
  })

  it('keeps entries per job', async () => {
    sessionStorage.setItem(storeKey(22), stored())
    stubFetch(routes(employeeUser))
    renderApp('/jobs/21')
    await screen.findByLabelText('Amount received (INR)')
    expect(screen.queryByText(/We couldn't confirm this payment/)).toBeNull()
    expect(sessionStorage.getItem(storeKey(22))).not.toBeNull()
  })

  it('still records when sessionStorage throws', async () => {
    const blocked = () => {
      throw new Error('blocked')
    }
    const spies = [
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked),
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked),
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked),
    ]
    const fn = stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(201, recordedBody()) }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    await screen.findByText(/Payment of/)
    expect(postsTo(fn).length).toBe(1)
    spies.forEach((spy) => spy.mockRestore())
  })

  it('never uses localStorage', async () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem')
    stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': () => { throw new TypeError('x') } }))
    renderApp('/jobs/21')
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    await screen.findByText(/We couldn't confirm/)
    expect(localStorage.length).toBe(0)
    spy.mockRestore()
  })
})

describe('transaction reference rules', () => {
  const refLabel: Record<string, string> = {
    upi: 'UPI transaction ID (12 digits)',
    card: 'Card approval code (6 letters or digits)',
  }
  const refError: Record<string, string> = {
    upi: 'A UPI transaction ID must be exactly 12 digits.',
    card: 'A card approval code must be exactly 6 letters or digits.',
  }

  async function submitWith(method: string, typed: string, extra: Record<string, unknown> = {}) {
    const fn = stubFetch(routes(employeeUser, undefined, { 'POST /api/v1/jobs/21/payments': jsonResponse(201, recordedBody()), ...extra }))
    renderApp('/jobs/21')
    await screen.findByLabelText('Amount received (INR)')
    await user.selectOptions(screen.getByLabelText('Method'), method)
    if (typed) await user.type(screen.getByLabelText(refLabel[method]), typed)
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    return fn
  }

  it('shows a per-method label and hint, and no reference field for cash', async () => {
    stubFetch(routes(employeeUser))
    renderApp('/jobs/21')
    await screen.findByLabelText('Amount received (INR)')
    expect(screen.queryByLabelText(/reference|transaction ID|Cheque number|approval code/i)).toBeNull()
    for (const method of ['upi', 'card']) {
      await user.selectOptions(screen.getByLabelText('Method'), method)
      const input = screen.getByLabelText(refLabel[method])
      expect(input.getAttribute('aria-describedby')).toBeTruthy()
    }
    await user.selectOptions(screen.getByLabelText('Method'), 'card')
    expect(screen.getByText(/approval code on the card-machine slip/)).toBeTruthy()
    await user.selectOptions(screen.getByLabelText('Method'), 'cash')
    expect(screen.queryByLabelText(refLabel.card)).toBeNull()
  })

  it('offers only cash, UPI and card', async () => {
    stubFetch(routes(employeeUser))
    renderApp('/jobs/21')
    const method = (await screen.findByLabelText('Method')) as HTMLSelectElement
    expect([...method.options].map((o) => [o.value, o.text])).toEqual([['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card']])
  })

  it('sends no reference for cash', async () => {
    const fn = await submitWith('cash', '')
    await screen.findByText(/recorded\. Receipt/)
    expect(JSON.parse(String(postsTo(fn)[0][1].body))).toMatchObject({ method: 'cash', reference_number: null })
  })

  const valid: [string, string, string][] = [
    ['upi', '123456789012', '123456789012'],
    ['upi', '1234 5678-9012', '123456789012'], // spaces and dashes are removed
    ['card', 'AB12cd', 'AB12CD'], // codes are sent upper-case
    ['card', 'ab 12-34', 'AB1234'],
  ]
  it.each(valid)('accepts %s reference %j and sends the normalised value', async (method, typed, sent) => {
    const fn = await submitWith(method, typed)
    await screen.findByText(/recorded\. Receipt/)
    expect(JSON.parse(String(postsTo(fn)[0][1].body)).reference_number).toBe(sent)
  })

  const invalid: [string, string][] = [
    ['upi', ''],
    ['upi', '12345678901'], // 11 digits
    ['upi', '12345678901A'],
    ['card', ''],
    ['card', '   '],
    ['card', 'AB12C'],
    ['card', 'AB12CDE'],
    ['card', 'AB12C!'],
  ]
  it.each(invalid)('rejects %s reference %j with an inline error and does not submit', async (method, typed) => {
    const fn = await submitWith(method, typed)
    expect(await screen.findByText(refError[method])).toBeTruthy()
    expect(screen.getByLabelText(refLabel[method]).getAttribute('aria-invalid')).toBe('true')
    expect(postsTo(fn).length).toBe(0)
  })

  it('the UPI box takes digits only and stops at 12', async () => {
    const fn = await submitWith('upi', 'UPI 1234567890123')
    await screen.findByText(/recorded\. Receipt/)
    // Letters and the 13th digit were never taken.
    expect(JSON.parse(String(postsTo(fn)[0][1].body)).reference_number).toBe('123456789012')
  })

  it('a longer number pasted into the UPI box is not cut to 12: nothing is taken, and it says why', async () => {
    const fn = await submitWith('upi', '')
    const box = screen.getByLabelText(refLabel.upi) as HTMLInputElement
    await user.click(box)
    await user.paste('T2612261234567890123456')
    expect(box.value).toBe('')
    expect(screen.getByText('That number has 22 digits. A UPI transaction ID has 12.')).toBeTruthy()
    await user.paste('UTR: 4123 4567 8901')
    expect(box.value).toBe('412345678901')
    expect(screen.queryByText(/That number has/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await screen.findByText(/recorded\. Receipt/)
    expect(JSON.parse(String(postsTo(fn)[0][1].body)).reference_number).toBe('412345678901')
  })

  it('correcting a digit in the middle keeps the cursor there', async () => {
    await submitWith('upi', '')
    const box = screen.getByLabelText(refLabel.upi) as HTMLInputElement
    await user.type(box, '123456789012')
    await user.type(box, '9', { initialSelectionStart: 4, initialSelectionEnd: 4 }) // full: not taken
    expect([box.value, box.selectionStart]).toEqual(['123456789012', 4])
    await user.type(box, '9', { initialSelectionStart: 4, initialSelectionEnd: 5 }) // over the 5
    expect([box.value, box.selectionStart]).toEqual(['123496789012', 5])
  })

  it('changing the method empties the box', async () => {
    await submitWith('card', 'AB12C')
    await user.selectOptions(screen.getByLabelText('Method'), 'upi')
    expect((screen.getByLabelText(refLabel.upi) as HTMLInputElement).value).toBe('')
  })

  it('shows the real FastAPI reference 422 at the reference field, without "Value error, "', async () => {
    await submitWith('upi', '123456789012', {
      'POST /api/v1/jobs/21/payments': jsonResponse(422, {
        detail: [{ type: 'value_error', loc: ['body'], msg: 'Value error, A UPI transaction ID must be exactly 12 digits.', input: { method: 'upi' } }],
      }),
    })
    const field = await screen.findByLabelText('UPI transaction ID (12 digits)')
    const err = await screen.findByText('A UPI transaction ID must be exactly 12 digits.')
    expect(err.id).toBeTruthy()
    expect(field.getAttribute('aria-describedby')).toContain(err.id)
    expect(screen.queryByText(/Value error/)).toBeNull()
    expect(err.closest('.notice-error')).toBeNull()
  })

  it('shows the backend 422 detail when it refuses a reference', async () => {
    await submitWith('upi', '123456789012', {
      'POST /api/v1/jobs/21/payments': jsonResponse(422, { detail: 'That UPI transaction ID was already used.' }),
    })
    expect(await screen.findByText('That UPI transaction ID was already used.')).toBeTruthy()
  })
})
