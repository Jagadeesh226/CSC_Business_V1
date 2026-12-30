import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, previewPicture, renderApp, stubFetch } from '../test/utils'
import { customer, makeNotification, makeVehicle, page } from '../test/fixtures'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const readingRow = {
  document_id: 90,
  filename: 'status.png',
  status: 'uploaded',
  current_version: 1,
  document_type: { id: 21, code: 'vstatus', name: 'Vehicle status screenshot', sensitivity: 'normal' },
  customer: { id: 7, name: 'Ravi Kumar', phone: '9876543210' },
  jobs: [],
  review_kind: 'vehicle_reading',
  reading_kind: 'vehicle_status_screenshot',
  reading_status: 'needs_check',
  flagged_fields: null,
  waiting_since: '2026-11-28T05:00:00Z',
}

describe('vehicle readings list', () => {
  it('asks the review queue for vehicle readings in the Vehicle readings tab and links each to its document', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/review-queue': page([readingRow, { ...readingRow, document_id: 91, reading_kind: 'registration_certificate', reading_status: 'mismatch' }]),
    })
    renderApp('/documents?view=readings')
    await screen.findAllByRole('row', { name: /Vehicle status screenshot/ })
    const row = screen.getAllByRole('row', { name: /Vehicle status screenshot/ })[0]
    expect(within(row).getByRole('link', { name: /Vehicle status screenshot/ }).getAttribute('href')).toBe('/documents/90')
    expect(within(row).getByText('Vehicle reading')).toBeTruthy()
    expect(within(row).getByText(/Status screenshot: Needs checking/)).toBeTruthy()
    expect(screen.getByText(/Registration certificate: Wrong vehicle or vehicle not added/)).toBeTruthy()
    const q = fn.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost')).find((u) => u.pathname === '/api/v1/review-queue')!
    expect(q.searchParams.get('vehicle_readings')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Vehicle readings' }).getAttribute('aria-selected')).toBe('true')
  })

  it('labels every reading kind in the list, including insurance, PUC, permit, fitness and tax receipt', async () => {
    const kinds: [string, string][] = [
      ['insurance', 'Insurance policy'],
      ['puc', 'PUC certificate'],
      ['permit', 'Permit'],
      ['fitness', 'Fitness certificate'],
      ['tax_receipt', 'Tax receipt'],
    ]
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/review-queue': page(kinds.map(([kind], i) => ({ ...readingRow, document_id: 100 + i, reading_kind: kind }))),
    })
    renderApp('/documents?view=readings')
    for (const [, label] of kinds) expect(await screen.findByText(new RegExp(`${label}: Needs checking`))).toBeTruthy()
  })

  it('switches between the lists and keeps the choice in the address', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/review-queue': (url: URL) => jsonResponse(200, page(url.searchParams.has('vehicle_readings') ? [readingRow] : [])),
    })
    const { router } = renderApp('/documents')
    expect(await screen.findByText('Nothing to review')).toBeTruthy()
    await user.click(screen.getByRole('tab', { name: 'Vehicle readings' }))
    expect(await screen.findByRole('row', { name: /Vehicle status screenshot/ })).toBeTruthy()
    expect(router.state.location.search).toBe('?view=readings')
    await user.click(screen.getByRole('tab', { name: 'Documents' }))
    expect(await screen.findByText('Nothing to review')).toBeTruthy()
    expect(router.state.location.search).toBe('')
    expect(fn).toBeTruthy()
  })

  it('has an empty message of its own', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/review-queue': page([]) })
    renderApp('/documents?view=readings')
    expect(await screen.findByText('No vehicle readings to check')).toBeTruthy()
  })
})

describe('vehicle reading notifications', () => {
  it('opens the document page from a mismatch notification', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/notifications': {
        items: [makeNotification({ id: 9, kind: 'vehicle_reading_mismatch', job_id: null, document_id: 90, title: 'Screenshot does not match', body: 'No vehicle with the number on this screenshot (GA01AB1234) has been added.' })],
        page: 1, page_size: 20, total: 1, total_pages: 1, unread_count: 1,
      },
    })
    renderApp('/notifications')
    const link = await screen.findByRole('link', { name: /Open vehicle reading/ })
    expect(link.getAttribute('href')).toBe('/documents/90')
  })
})

const uploaded = {
  id: 90, customer_id: 7, needs_verification: false,
  document_type: { id: 21, code: 'vstatus', name: 'Vehicle status screenshot', sensitivity: 'normal' },
  filename: 'status.png', content_type: 'image/png', size_bytes: 1000, page_count: 1, current_version: 1, status: 'uploaded',
  rejection_reason: null, uploaded_by: { id: 2, name: 'Ravi Employee' }, created_at: '2026-11-28T05:00:00Z', verified_by: null, verified_at: null,
  archived_at: null, archive_reason: null, reusable: false, reuse_block_reason: null, job_ids: [], versions: [],
}
const ocrDone = { document_id: 90, document_version: 1, document_status: 'uploaded', ocr_status: 'completed', provider: 'fake', failure_reason: null, fields: [], raw_text: null, reviewed_by: null, reviewed_at: null }
const base = {
  document_id: 90, document_version: 1, kind: 'vehicle_status_screenshot', message: null, values_masked: false,
  created_at: '2026-11-28T05:00:00Z', resolved_by: null, resolved_at: null,
}
const NOT_ADDED = 'No vehicle with the number on this screenshot (KA01AB1234) has been added for this customer yet. Nothing was applied. Add the vehicle (for example by uploading its RC); this reading is matched to it when it is next opened.'
const DIFFERENT = 'The vehicle number on this screenshot (KA01AB1234) belongs to a different vehicle, not this customer\'s vehicle for this work. Nothing was applied; upload the screenshot of the right vehicle.'
const mismatch = (message: string) => ({ ...base, status: 'mismatch', message, vehicle: null, check_fields: [], pending_changes: [] })
const matched = {
  ...base, status: 'needs_check', vehicle: { id: 5, registration_number: 'KA01AB1234', customer_id: 7 }, check_fields: [],
  pending_changes: [{ key: 'insurance_valid_until', current: null, proposed: '2027-12-19' }],
}

function docSetup(intakeNow: () => object, extra: Record<string, unknown> = {}) {
  return stubFetch({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/documents/90': uploaded,
    'GET /api/v1/documents/90/preview': previewPicture,
    'GET /api/v1/documents/90/ocr': ocrDone,
    'GET /api/v1/customers/7': customer,
    'GET /api/v1/documents/90/vehicle-intake': () => jsonResponse(200, intakeNow()),
    ...extra,
  })
}

describe('a reading that matches only now', () => {
  it('reloads after a 409 and shows the server words and the offered values', async () => {
    let rematched = false
    docSetup(() => (rematched ? matched : { ...matched, pending_changes: [{ key: 'fuel_type', current: null, proposed: 'Diesel' }] }), {
      'POST /api/v1/documents/90/vehicle-intake/resolve': () => {
        rematched = true
        return jsonResponse(409, { detail: "This reading now matches the customer's vehicle. Open it again and check what it offers." })
      },
    })
    renderApp('/documents/90')
    await user.click(await screen.findByRole('button', { name: 'Save selected' }))
    expect((await screen.findAllByText(/This reading now matches the customer's vehicle/)).length).toBeGreaterThan(0)
    expect(await screen.findByRole('checkbox', { name: 'Save Insurance' })).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'Save Fuel type' })).toBeNull()
  })
})

describe('adding the missing vehicle from a mismatch', () => {
  it('offers Add vehicle with the number filled in, adds it, and reads the reading again', async () => {
    let added = false
    const fn = docSetup(() => (added ? matched : mismatch(NOT_ADDED)), {
      'POST /api/v1/vehicles': () => {
        added = true
        return jsonResponse(201, makeVehicle({ id: 5 }))
      },
      'GET /api/v1/vehicles': page([]),
    })
    renderApp('/documents/90')
    await user.click(await screen.findByRole('button', { name: 'Add vehicle' }))
    const dialog = await screen.findByRole('dialog', { name: /Add vehicle for/ })
    expect((within(dialog).getByLabelText('Registration number') as HTMLInputElement).value).toBe('KA01AB1234')
    // The document is already here: no second upload box that could file it twice.
    expect(within(dialog).queryByText(/Fill from a vehicle document/)).toBeNull()
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'two_wheeler')
    await user.click(within(dialog).getByRole('button', { name: 'Add vehicle' }))
    await waitFor(() => expect(fn.mock.calls.some(([u, i]) => String(u).endsWith('/vehicles') && (i as RequestInit).method === 'POST')).toBe(true))
    const post = fn.mock.calls.find(([u, i]) => String(u).endsWith('/vehicles') && (i as RequestInit).method === 'POST')
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toMatchObject({ customer_id: 7, registration_number: 'KA01AB1234', category: 'two_wheeler' })
    expect(await screen.findByRole('checkbox', { name: 'Save Insurance' })).toBeTruthy()
  })

  it('offers no Add vehicle when the number belongs to a different vehicle', async () => {
    docSetup(() => mismatch(DIFFERENT))
    renderApp('/documents/90')
    expect((await screen.findByRole('alert')).textContent).toContain('belongs to a different vehicle')
    expect(screen.queryByRole('button', { name: 'Add vehicle' })).toBeNull()
  })
})

describe('clicking a row', () => {
  it.each(['/documents?view=readings', '/documents'])('opens the document from anywhere on the row in %s', async (path) => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/review-queue': page([readingRow]),
      'GET /api/v1/documents/90': uploaded,
      'GET /api/v1/documents/90/preview': previewPicture,
      'GET /api/v1/documents/90/ocr': ocrDone,
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/documents/90/vehicle-intake': matched,
    })
    const { router } = renderApp(path)
    const row = (await screen.findAllByRole('row', { name: /Vehicle status screenshot/ }))[0]
    await user.click(within(row).getByText('Needs checking', { exact: false }) ?? row)
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents/90'))
  })
})

describe('earlier readings on the vehicle page', () => {
  const second = { ...readingRow, document_id: 91 }
  const other = { ...readingRow, document_id: 92 }
  const unsure = { ...base, document_id: 93, status: 'needs_check', vehicle: null, check_fields: [{ key: 'registration_number', reason: 'low_confidence', read_value: 'ka 01 ab-1234' }], pending_changes: [{ key: 'fuel_type', current: null, proposed: 'Diesel' }] }
  it('shows this vehicle\'s unsaved readings with the review panel, and not other vehicles\'', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicles/5': makeVehicle(),
      'GET /api/v1/reminders': page([]),
      'GET /api/v1/document-types': [],
      'GET /api/v1/review-queue': page([second, other, { ...readingRow, document_id: 93 }]),
      'GET /api/v1/documents/91': { ...uploaded, id: 91 },
      'GET /api/v1/documents/92': { ...uploaded, id: 92 },
      'GET /api/v1/documents/93': { ...uploaded, id: 93 },
      'GET /api/v1/documents/91/ocr': { ...ocrDone, document_id: 91 },
      'GET /api/v1/documents/92/ocr': { ...ocrDone, document_id: 92 },
      'GET /api/v1/documents/93/ocr': { ...ocrDone, document_id: 93 },
      'GET /api/v1/documents/91/vehicle-intake': { ...matched, document_id: 91 },
      'GET /api/v1/documents/92/vehicle-intake': { ...matched, document_id: 92, vehicle: { id: 6, registration_number: 'KA02ZZ0001', customer_id: 7 } },
      'GET /api/v1/documents/93/vehicle-intake': unsure,
    })
    renderApp('/vehicles/5')
    expect(await screen.findByText('Earlier readings waiting for you')).toBeTruthy()
    await waitFor(() => expect(screen.getAllByRole('form', { name: 'Values read from the screenshot' })).toHaveLength(2))
    expect(screen.getAllByRole('button', { name: 'Save selected' })).toHaveLength(2)
    const q = fn.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost')).find((u) => u.pathname === '/api/v1/review-queue')!
    expect(q.searchParams.get('vehicle_readings')).toBe('true')
    expect(q.searchParams.get('customer_id')).toBe('7')
    expect(screen.queryByText('KA02ZZ0001')).toBeNull()
  })

  it('shows an earlier insurance reading with its label and the document wording', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicles/5': makeVehicle(),
      'GET /api/v1/reminders': page([]),
      'GET /api/v1/document-types': [],
      'GET /api/v1/review-queue': page([{ ...readingRow, document_id: 91, reading_kind: 'insurance' }]),
      'GET /api/v1/documents/91': { ...uploaded, id: 91 },
      'GET /api/v1/documents/91/ocr': { ...ocrDone, document_id: 91 },
      'GET /api/v1/documents/91/vehicle-intake': { ...matched, document_id: 91, kind: 'insurance' },
    })
    renderApp('/vehicles/5')
    expect(await screen.findByText('Earlier readings waiting for you')).toBeTruthy()
    const form = await screen.findByRole('form', { name: 'Values read from the document' })
    expect(within(form).getByRole('checkbox', { name: 'Save Insurance' })).toBeTruthy()
    expect(screen.getAllByText('Insurance policy').length).toBeGreaterThan(0)
  })

  it('shows nothing extra when there are no open readings', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicles/5': makeVehicle(),
      'GET /api/v1/reminders': page([]),
      'GET /api/v1/document-types': [],
      'GET /api/v1/review-queue': page([]),
    })
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    expect(screen.queryByText('Earlier readings waiting for you')).toBeNull()
  })
})
