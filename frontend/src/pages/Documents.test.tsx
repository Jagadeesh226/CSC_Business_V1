import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { customer, page } from '../test/fixtures'

const user = userEvent.setup({ applyAccept: false })
afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'visibilityState')
})

function setTabVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

const docType = { id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive' }

function makeDoc(over: Record<string, unknown> = {}) {
  return {
    id: 90,
    customer_id: 7,
    needs_verification: true,
    document_type: docType,
    filename: 'aadhaar.png',
    content_type: 'image/png',
    size_bytes: 1000,
    page_count: 1,
    current_version: 1,
    status: 'needs_review',
    rejection_reason: null,
    uploaded_by: { id: 2, name: 'Ravi Employee' },
    created_at: '2026-11-28T05:00:00Z',
    verified_by: null,
    verified_at: null,
    archived_at: null,
    archive_reason: null,
    reusable: false,
    reuse_block_reason: null,
    job_ids: [21],
    versions: [
      { version: 1, original_filename: 'aadhaar.png', content_type: 'image/png', size_bytes: 1000, sha256: 'x', page_count: 1, change_reason: null, uploaded_by: null, uploaded_at: '2026-11-28T05:00:00Z' },
    ],
    ...over,
  }
}

function field(key: string, label: string, value: string | null, extra: Record<string, unknown> = {}) {
  return { key, label, sensitive: false, value, masked: false, confidence: 0.97, flag: 'ok', reviewed_value: null, ...extra }
}

function makeOcr(over: Record<string, unknown> = {}) {
  return {
    document_id: 90,
    document_version: 1,
    document_status: 'needs_review',
    ocr_status: 'completed',
    provider: 'fake',
    failure_reason: null,
    fields: [
      field('name', 'Name', 'Ravi K', { confidence: 0.55, flag: 'low_confidence' }),
      field('address', 'Address', null, { confidence: null, flag: 'missing' }),
      field('aadhaar_number', 'Aadhaar number', 'XXXXXXXX9012', { sensitive: true, masked: true }),
    ],
    raw_text: null,
    reviewed_by: null,
    reviewed_at: null,
    ...over,
  }
}
const revealedOcr = makeOcr({
  raw_text: 'RAW AADHAAR TEXT',
  fields: [
    field('name', 'Name', 'Ravi K', { confidence: 0.55, flag: 'low_confidence' }),
    field('address', 'Address', null, { confidence: null, flag: 'missing' }),
    field('aadhaar_number', 'Aadhaar number', '123412349012', { sensitive: true, masked: false }),
  ],
})

const queueItem = {
  document_id: 90,
  filename: 'aadhaar.png',
  status: 'needs_review',
  current_version: 1,
  document_type: docType,
  customer: { id: 7, name: 'Ravi Kumar', phone: 'XXXXXX3210' },
  jobs: [{ id: 21, job_number: 'J-0021', title: 'RC renewal', status: 'in_progress' }],
  review_kind: 'ocr_check',
  flagged_fields: 2,
  waiting_since: '2026-11-28T05:00:00Z',
}

describe('review queue', () => {
  it('lists documents with type, customer, jobs, kind, flagged fields, waiting time and a review link', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/review-queue': page([queueItem]) })
    renderApp('/documents')
    const row = await screen.findByRole('row', { name: /Aadhaar card/ })
    expect(within(row).getByRole('link', { name: /Aadhaar card/ }).getAttribute('href')).toBe('/documents/90')
    expect(within(row).getByRole('link', { name: 'Ravi Kumar' }).getAttribute('href')).toBe('/customers/7')
    expect(within(row).getByRole('link', { name: 'J-0021' }).getAttribute('href')).toBe('/jobs/21')
    expect(within(row).getByText('OCR check')).toBeTruthy()
    expect(within(row).getByText(/2 fields need a look/)).toBeTruthy()
    expect(within(row).getByText('28-11-2026')).toBeTruthy()
    expect(within(row).getByText(/ago$/)).toBeTruthy()
    expect(within(row).getByText('Ready for review')).toBeTruthy()
  })

  it('shows "Nothing to review" when the queue is empty and passes filters on', async () => {
    const seen: URLSearchParams[] = []
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/review-queue': (url: URL) => {
        seen.push(url.searchParams)
        return jsonResponse(200, page([]))
      },
    })
    renderApp('/documents?customer_id=7&job_id=21')
    expect(await screen.findByText('Nothing to review')).toBeTruthy()
    expect(seen[0].get('customer_id')).toBe('7')
    expect(seen[0].get('job_id')).toBe('21')
  })

  it('shows an error with a retry', async () => {
    let calls = 0
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/review-queue': () => (++calls === 1 ? jsonResponse(500, { detail: 'Boom' }) : jsonResponse(200, page([queueItem]))),
    })
    renderApp('/documents')
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('row', { name: /Aadhaar card/ })).toBeTruthy()
  })

  it('redirects /documents?review=ID to the review page', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/documents/90': makeDoc(),
      'GET /api/v1/documents/90/ocr': makeOcr(),
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/documents/90/vehicle-intake': jsonResponse(404, { detail: 'No reading' }),
    })
    const { router } = renderApp('/documents?review=90')
    await screen.findByRole('heading', { name: /Aadhaar card/ })
    expect(router.state.location.pathname).toBe('/documents/90')
  })
})

interface Setup {
  me?: object
  doc?: object
  ocr?: object
  extra?: Record<string, unknown>
}
function setup({ me = employeeUser, doc = makeDoc(), ocr = makeOcr(), extra = {} }: Setup = {}) {
  const reviewBodies: Record<string, unknown>[] = []
  const revealCalls: string[] = []
  const fetchMock = stubFetch({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/documents/90': doc,
    'GET /api/v1/documents/90/ocr': (url: URL) => {
      if (url.searchParams.get('reveal') === 'true') {
        revealCalls.push('reveal')
        return jsonResponse(200, revealedOcr)
      }
      return jsonResponse(200, ocr)
    },
    'GET /api/v1/customers/7': customer,
    'GET /api/v1/documents/90/vehicle-intake': jsonResponse(404, { detail: 'No reading' }),
    'POST /api/v1/documents/90/ocr/review': (_url: URL, init: RequestInit) => {
      reviewBodies.push(JSON.parse(String(init.body)))
      return jsonResponse(200, { document: makeDoc({ status: 'verified' }), ocr: makeOcr(), customer_fields_updated: ['name'] })
    },
    ...extra,
  })
  return { reviewBodies, revealCalls, fetchMock }
}

describe('review page', () => {
  it('shows the preview with a name and prefills fields, highlighting low-confidence and missing values as text', async () => {
    setup()
    renderApp('/documents/90')
    const img = await screen.findByRole('img', { name: /Preview of aadhaar.png/ })
    expect(img.getAttribute('src')).toBe('/api/v1/documents/90/preview?version=1')
    const name = await screen.findByLabelText('Name')
    expect((name as HTMLInputElement).value).toBe('Ravi K')
    expect(name.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.getElementById(name.getAttribute('aria-describedby') as string)?.textContent).toMatch(/Low confidence \(55% sure\)/)
    const address = screen.getByLabelText('Address') as HTMLInputElement
    expect(address.value).toBe('')
    expect(document.getElementById(address.getAttribute('aria-describedby') as string)?.textContent).toMatch(/Not found on the document/)
    expect(screen.getByRole('link', { name: /Download this file/ }).getAttribute('href')).toBe('/api/v1/documents/90/download?version=1')
  })

  it('keeps sensitive values masked until Reveal, then masks them again on Hide', async () => {
    const { revealCalls } = setup()
    renderApp('/documents/90')
    const aadhaar = (await screen.findByLabelText('Aadhaar number')) as HTMLInputElement
    expect(aadhaar.value).toBe('XXXXXXXX9012')
    expect(aadhaar.readOnly).toBe(true)
    expect(revealCalls).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await waitFor(() => expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012'))
    expect(revealCalls).toHaveLength(1)
    expect(screen.getByText('RAW AADHAAR TEXT')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Hide values' }))
    expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('XXXXXXXX9012')
    expect(screen.queryByText('RAW AADHAAR TEXT')).toBeNull()
  })

  it('masks revealed OCR values when the tab is hidden, and Reveal asks the server again', async () => {
    const { revealCalls } = setup()
    renderApp('/documents/90')
    await screen.findByLabelText('Aadhaar number')
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await screen.findByText('RAW AADHAAR TEXT')
    setTabVisibility('hidden')
    expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('XXXXXXXX9012')
    expect(screen.queryByText('RAW AADHAAR TEXT')).toBeNull()
    setTabVisibility('visible')
    expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('XXXXXXXX9012')
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await waitFor(() => expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012'))
    expect(revealCalls).toHaveLength(2)
  })

  it('keeps a value the person typed by hand when the tab is hidden', async () => {
    setup({ ocr: makeOcr({ fields: [field('aadhaar_number', 'Aadhaar number', null, { sensitive: true, confidence: null, flag: 'missing' })] }) })
    renderApp('/documents/90')
    const input = (await screen.findByLabelText('Aadhaar number')) as HTMLInputElement
    expect(input.readOnly).toBe(false)
    await user.type(input, '123412349012')
    setTabVisibility('hidden')
    setTabVisibility('visible')
    expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012')
  })

  it('keeps a hand-typed value in one field while a revealed value in another is cleared', async () => {
    const pan = field('pan_number', 'PAN number', null, { sensitive: true, confidence: null, flag: 'missing' })
    const aadhaar = (value: string, masked: boolean) => field('aadhaar_number', 'Aadhaar number', value, { sensitive: true, masked })
    setup({
      extra: {
        'GET /api/v1/documents/90/ocr': (url: URL) =>
          jsonResponse(200, url.searchParams.get('reveal') === 'true' ? makeOcr({ fields: [aadhaar('123412349012', false), pan] }) : makeOcr({ fields: [aadhaar('XXXXXXXX9012', true), pan] })),
      },
    })
    renderApp('/documents/90')
    await user.type(await screen.findByLabelText('PAN number'), 'ABCDE1234F')
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await waitFor(() => expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012'))
    await user.type(screen.getByLabelText('Aadhaar number'), '999')
    setTabVisibility('hidden')
    setTabVisibility('visible')
    expect((screen.getByLabelText('PAN number') as HTMLInputElement).value).toBe('ABCDE1234F')
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await waitFor(() => expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012'))
  })

  it('clears a revealed value and an edit made to it when the tab is hidden', async () => {
    setup()
    renderApp('/documents/90')
    await screen.findByLabelText('Aadhaar number')
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await waitFor(() => expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012'))
    await user.type(screen.getByLabelText('Aadhaar number'), '999')
    expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012999')
    setTabVisibility('hidden')
    setTabVisibility('visible')
    expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('XXXXXXXX9012')
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await waitFor(() => expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012')) // the edit did not come back
  })

  it('re-masks when leaving the page', async () => {
    setup({ extra: { 'GET /api/v1/review-queue': page([queueItem]) } })
    const { client, router } = renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await screen.findByText('RAW AADHAAR TEXT')
    await router.navigate('/documents')
    await screen.findByRole('heading', { level: 1, name: 'Documents to review' })
    expect(router.state.location.pathname).toBe('/documents')
    expect(screen.queryByLabelText('Aadhaar number')).toBeNull()
    // The numbers were never put in the shared cache, and coming back shows the masked values.
    expect(JSON.stringify(client.getQueryCache().getAll().map((q) => q.state.data))).not.toContain('123412349012')
    await router.navigate('/documents/90')
    expect(((await screen.findByLabelText('Aadhaar number')) as HTMLInputElement).value).toBe('XXXXXXXX9012')
  })

  it('will not verify while sensitive fields are still hidden', async () => {
    const { reviewBodies } = setup()
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Reveal the hidden values first/)
    expect(reviewBodies).toHaveLength(0)
  })

  it('verifies with every field (null for blank) and only the customer updates that were ticked', async () => {
    const { reviewBodies } = setup()
    const { client } = renderApp('/documents/90')
    const spy = vi.spyOn(client, 'invalidateQueries')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await waitFor(() => expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012'))

    // Nothing is ticked by default; the current value and the new one are both shown.
    const box = screen.getByRole('group', { name: /Also update the customer/ })
    expect((within(box).getByLabelText(/Update customer's name/) as HTMLInputElement).checked).toBe(false)
    expect(within(box).getByText('Ravi Kumar')).toBeTruthy()

    await user.clear(screen.getByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'Ravi Kumar S')
    await user.click(within(box).getByLabelText(/Update customer's name/))
    await user.click(screen.getByRole('button', { name: 'Verify document' }))

    expect(await screen.findByText(/Document verified. The customer's name was updated./)).toBeTruthy()
    expect(reviewBodies[0]).toEqual({
      decision: 'verify',
      fields: { name: 'Ravi Kumar S', address: null, aadhaar_number: '123412349012' },
      apply_to_customer: [{ customer_field: 'name', ocr_field: 'name' }],
      document_version: 1,
    })
    // The queue, the document, the customer and the job are all refreshed.
    const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
    for (const k of [['review-queue'], ['document', 90], ['customer', 7], ['job', 21], ['jobs']]) expect(keys).toContain(JSON.stringify(k))
  })

  it('sends no customer updates when nothing is ticked', async () => {
    const { reviewBodies } = setup({ ocr: makeOcr({ fields: [field('name', 'Name', 'Ravi K')] }) })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    expect(await screen.findByText(/Document verified/)).toBeTruthy()
    expect(reviewBodies[0].apply_to_customer).toEqual([])
  })

  it('requires a reason to reject, asks to confirm, and sends it', async () => {
    const bodies: unknown[] = []
    setup({
      extra: {
        'POST /api/v1/documents/90/reject': (_u: URL, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return jsonResponse(200, makeDoc({ status: 'rejected', rejection_reason: 'Blurry' }))
        },
      },
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Reject...' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Reject document' })
    await user.click(within(dialog).getByRole('button', { name: 'Reject document' }))
    expect(within(dialog).getByText('Enter a reason.')).toBeTruthy()
    expect(bodies).toHaveLength(0)
    await user.type(within(dialog).getByLabelText('Reason for rejecting'), 'Blurry')
    await user.click(within(dialog).getByRole('button', { name: 'Reject document' }))
    expect(await screen.findByText(/Document rejected/)).toBeTruthy()
    expect(bodies).toEqual([{ reason: 'Blurry', document_version: 1 }])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('explains a 403 as "only the assigned employee or an admin"', async () => {
    setup({
      ocr: makeOcr({ fields: [field('name', 'Name', 'Ravi K')] }),
      extra: { 'POST /api/v1/documents/90/ocr/review': jsonResponse(403, { detail: 'Only the employee assigned ...' }) },
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Only the employee assigned to a job that uses this document, or an admin/)
  })

  it('shows the failure reason when OCR failed, and retries', async () => {
    let retried = 0
    const failed = makeOcr({ ocr_status: 'failed', failure_reason: 'Could not read the image', fields: [field('name', 'Name', null, { flag: 'missing', confidence: null })] })
    const pending = makeOcr({ document_status: 'processing', ocr_status: 'pending', fields: [] })
    setup({
      ocr: failed,
      extra: {
        'GET /api/v1/documents/90/ocr': () => jsonResponse(200, retried ? pending : failed),
        'POST /api/v1/documents/90/ocr/retry': () => {
          retried++
          return jsonResponse(200, pending)
        },
      },
    })
    renderApp('/documents/90')
    expect(await screen.findByText(/Reading this document failed: Could not read the image/)).toBeTruthy()
    // Manual entry stays possible.
    expect(screen.getByLabelText('Name')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Retry OCR' }))
    await waitFor(() => expect(retried).toBe(1))
    expect(await screen.findByText(/Reading the document/)).toBeTruthy()
  })

  it('offers plain verify and reject for a document without OCR fields', async () => {
    const calls: string[] = []
    setup({
      doc: makeDoc({ document_type: { id: 12, code: 'photo', name: 'Photo', sensitivity: 'normal' } }),
      ocr: makeOcr({ ocr_status: 'not_applicable', fields: [] }),
      extra: {
        'POST /api/v1/documents/90/verify': () => {
          calls.push('verify')
          return jsonResponse(200, makeDoc({ status: 'verified' }))
        },
      },
    })
    renderApp('/documents/90')
    await screen.findByText(/Check it by eye/)
    expect(screen.queryByLabelText('Name')).toBeNull()
    expect(screen.getByRole('button', { name: 'Reject...' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    expect(await screen.findByText('Document verified.')).toBeTruthy()
    expect(calls).toEqual(['verify'])
  })

  it('shows a green tick confirmation that announces itself and hides after a moment', async () => {
    setup({
      doc: makeDoc({ document_type: { id: 12, code: 'photo', name: 'Photo', sensitivity: 'normal' } }),
      ocr: makeOcr({ ocr_status: 'not_applicable', fields: [] }),
      extra: { 'POST /api/v1/documents/90/verify': () => jsonResponse(200, makeDoc({ status: 'verified' })) },
    })
    renderApp('/documents/90')
    await screen.findByText(/Check it by eye/)
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    const toast = (await screen.findByText('Verified!')).closest('.toast') as HTMLElement
    // Visual only: the outcome message beside it is what screen readers announce.
    expect(toast.closest('[aria-hidden="true"]')).toBeTruthy()
    expect(screen.getByText('Document verified.').closest('[role="status"]')).toBeTruthy()
    expect(toast.querySelector('svg[data-icon="check"]')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('Verified!')).toBeNull(), { timeout: 4000 })
  })

  it('shows what the server said when a shared verified document is flagged instead of rejected', async () => {
    const shared = { status: 'verified', verified_at: '2026-11-28T06:00:00Z', verified_by: { id: 1, name: 'Asha Admin' }, job_ids: [21, 22] }
    let flagged = false
    setup({
      me: adminUser,
      ocr: makeOcr({ document_status: 'verified' }),
      extra: {
        'GET /api/v1/documents/90': () => jsonResponse(200, makeDoc({ ...shared, reuse_block_reason: flagged ? 'Photo is of someone else' : null })),
        'POST /api/v1/documents/90/reject': () => {
          flagged = true
          return jsonResponse(200, makeDoc({ ...shared, reuse_block_reason: 'Photo is of someone else' }))
        },
      },
    })
    renderApp('/documents/90')
    await user.click(await screen.findByRole('button', { name: 'Reject...' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.type(within(dialog).getByLabelText('Reason for rejecting'), 'Photo is of someone else')
    await user.click(within(dialog).getByRole('button', { name: 'Reject document' }))
    expect(await screen.findByText(/stays verified for them/)).toBeTruthy()
    await waitFor(() => expect(screen.getByText(/cannot be reused for new jobs/)).toBeTruthy())
    expect(screen.getByText(/Photo is of someone else/, { selector: 'div' })).toBeTruthy()
  })
})

describe('vehicle intake on the review page', () => {
  const intake = {
    document_id: 90,
    document_version: 1,
    status: 'needs_check',
    vehicle: null,
    check_fields: [{ key: 'chassis_number', reason: 'low_confidence', read_value: 'XXXXXXXXXXXXX1234' }],
    pending_changes: [{ key: 'owner_name', current: 'Old Owner', proposed: 'New Owner' }],
    values_masked: true,
    created_at: '2026-11-28T05:00:00Z',
    resolved_by: null,
    resolved_at: null,
  }

  it('lets a person fix the doubtful fields and accept new values', async () => {
    const resolved: unknown[] = []
    let done = false
    setup({
      doc: makeDoc({ document_type: { id: 13, code: 'rc', name: 'Registration certificate', sensitivity: 'sensitive' } }),
      ocr: makeOcr({ fields: [field('owner_name', 'Owner name', 'New Owner')] }),
      extra: {
        'GET /api/v1/documents/90/vehicle-intake': (url: URL) =>
          jsonResponse(200, done ? { ...intake, status: 'resolved', check_fields: [], pending_changes: [] } : url.searchParams.get('reveal') === 'true' ? { ...intake, values_masked: false, check_fields: [{ ...intake.check_fields[0], read_value: 'MA1TEST0000001234' }] } : intake),
        'POST /api/v1/documents/90/vehicle-intake/resolve': (_u: URL, init: RequestInit) => {
          resolved.push(JSON.parse(String(init.body)))
          done = true
          return jsonResponse(200, { ...intake, status: 'resolved', check_fields: [], pending_changes: [] })
        },
        'GET /api/v1/vehicles': page([]),
      },
    })
    renderApp('/documents/90')
    expect(await screen.findByText(/could not be read with confidence/)).toBeTruthy()
    expect(screen.getByText('OCR was unsure about this value.')).toBeTruthy()
    const chassis = screen.getByLabelText('Chassis number') as HTMLInputElement
    expect(chassis.value).toBe('') // masked reading is not copied into the field
    expect(screen.getByText(/Old Owner/)).toBeTruthy()
    // Nothing is accepted until it is ticked.
    expect((screen.getByLabelText(/Accept new values/) as HTMLInputElement).checked).toBe(false)

    await user.type(chassis, 'MA1TEST0000001234')
    await user.click(screen.getByLabelText(/Accept new values/))
    await user.click(screen.getByRole('button', { name: 'Save vehicle details' }))
    await screen.findByText('A person checked these vehicle details.')
    expect(resolved).toEqual([{ values: { chassis_number: 'MA1TEST0000001234' }, accept_changes: true, document_version: 1 }])
  })

  it('sends accept_changes false unless it was ticked', async () => {
    const resolved: { accept_changes: boolean }[] = []
    setup({
      extra: {
        'GET /api/v1/documents/90/vehicle-intake': intake,
        'POST /api/v1/documents/90/vehicle-intake/resolve': (_u: URL, init: RequestInit) => {
          resolved.push(JSON.parse(String(init.body)))
          return jsonResponse(200, intake)
        },
      },
    })
    renderApp('/documents/90')
    await screen.findByText(/could not be read with confidence/)
    await user.click(screen.getByRole('button', { name: 'Save vehicle details' }))
    await waitFor(() => expect(resolved).toHaveLength(1))
    expect(resolved[0].accept_changes).toBe(false)
  })

  it('hides the vehicle form once the document is rejected', async () => {
    setup({
      doc: makeDoc({ status: 'rejected', rejection_reason: 'Blurred' }),
      extra: { 'GET /api/v1/documents/90/vehicle-intake': intake },
    })
    renderApp('/documents/90')
    await screen.findByText(/vehicle details are not used/)
    expect(screen.queryByRole('button', { name: 'Save vehicle details' })).toBeNull()
  })

  it('reveals the full numbers only on request', async () => {
    let revealed = 0
    setup({
      extra: {
        'GET /api/v1/documents/90/vehicle-intake': (url: URL) => {
          if (url.searchParams.get('reveal') === 'true') revealed++
          return jsonResponse(200, { ...intake, values_masked: url.searchParams.get('reveal') !== 'true', check_fields: [{ ...intake.check_fields[0], read_value: url.searchParams.get('reveal') === 'true' ? 'MA1TEST0000001234' : 'XXXX1234' }] })
        },
      },
    })
    renderApp('/documents/90')
    await screen.findByText(/could not be read with confidence/)
    expect(revealed).toBe(0)
    await user.click(screen.getByRole('button', { name: /Reveal chassis and engine numbers/ }))
    await waitFor(() => expect((screen.getByLabelText('Chassis number') as HTMLInputElement).value).toBe('MA1TEST0000001234'))
    expect(revealed).toBe(1)
  })

  it('hides the revealed chassis and engine numbers when the tab is hidden', async () => {
    let revealed = 0
    setup({
      extra: {
        'GET /api/v1/documents/90/vehicle-intake': (url: URL) => {
          if (url.searchParams.get('reveal') === 'true') revealed++
          return jsonResponse(200, { ...intake, values_masked: url.searchParams.get('reveal') !== 'true', check_fields: [{ ...intake.check_fields[0], read_value: url.searchParams.get('reveal') === 'true' ? 'MA1TEST0000001234' : 'XXXX1234' }] })
        },
      },
    })
    renderApp('/documents/90')
    await screen.findByText(/could not be read with confidence/)
    await user.click(screen.getByRole('button', { name: /Reveal chassis and engine numbers/ }))
    await waitFor(() => expect((screen.getByLabelText('Chassis number') as HTMLInputElement).value).toBe('MA1TEST0000001234'))
    setTabVisibility('hidden')
    expect((screen.getByLabelText('Chassis number') as HTMLInputElement).value).toBe('') // masked: not editable from the mask
    setTabVisibility('visible')
    await user.click(screen.getByRole('button', { name: /Reveal chassis and engine numbers/ }))
    await waitFor(() => expect((screen.getByLabelText('Chassis number') as HTMLInputElement).value).toBe('MA1TEST0000001234'))
    expect(revealed).toBe(2)
  })
})

describe('document actions', () => {
  function replaceSetup(me: object) {
    const forms: FormData[] = []
    setup({
      me,
      extra: {
        'POST /api/v1/documents/90/versions': (_u: URL, init: RequestInit) => {
          forms.push(init.body as FormData)
          return jsonResponse(201, makeDoc({ current_version: 2, status: 'uploaded' }))
        },
      },
    })
    return forms
  }

  it('replaces a file only with a file and a reason, after warning that it un-verifies', async () => {
    const forms = replaceSetup(employeeUser)
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: /^Replace/ }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Replace file' })
    expect(within(dialog).getByText(/no longer be verified/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Replace file' }))
    expect(within(dialog).getByText('Choose the new file.')).toBeTruthy()
    expect(within(dialog).getByText('Enter a reason.')).toBeTruthy()
    expect(forms).toHaveLength(0)

    await user.upload(within(dialog).getByLabelText('New file'), new File(['abc'], 'new.pdf', { type: 'application/pdf' }))
    await user.type(within(dialog).getByLabelText('Why is the file being replaced?'), 'Sharper scan')
    await user.click(within(dialog).getByRole('button', { name: 'Replace file' }))
    expect(await screen.findByText(/The document needs to be checked again/)).toBeTruthy()
    expect(forms[0].get('change_reason')).toBe('Sharper scan')
    expect((forms[0].get('file') as File).name).toBe('new.pdf')
  })

  it('shows the refusal when an employee replaces a document that other jobs use', async () => {
    const msg = 'This document is used by other jobs, so only an admin can replace its file. Upload a new document for this job instead.'
    setup({ extra: { 'POST /api/v1/documents/90/versions': jsonResponse(409, { detail: msg }) } })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: /^Replace/ }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Replace file' })
    await user.upload(within(dialog).getByLabelText('New file'), new File(['abc'], 'new.pdf', { type: 'application/pdf' }))
    await user.type(within(dialog).getByLabelText('Why is the file being replaced?'), 'Sharper scan')
    await user.click(within(dialog).getByRole('button', { name: 'Replace file' }))
    expect(await within(dialog).findByText(msg)).toBeTruthy()
  })

  it('clears the "Document rejected" notice once the file is replaced', async () => {
    let version = 1
    const v = makeDoc().versions[0]
    setup({
      extra: {
        'GET /api/v1/documents/90': () =>
          jsonResponse(200, makeDoc({ current_version: version, status: version > 1 ? 'uploaded' : 'needs_review', versions: version > 1 ? [v, { ...v, version }] : [v] })),
        'GET /api/v1/documents/90/ocr': () => jsonResponse(200, makeOcr({ document_version: version })),
        'POST /api/v1/documents/90/reject': () => jsonResponse(200, makeDoc({ status: 'rejected', rejection_reason: 'Blurry' })),
        'POST /api/v1/documents/90/versions': () => {
          version = 2
          return jsonResponse(201, makeDoc({ current_version: 2, status: 'uploaded' }))
        },
      },
    })
    renderApp('/documents/90')
    await user.click(await screen.findByRole('button', { name: 'Reject...' }))
    const reject = await screen.findByRole('alertdialog', { name: 'Reject document' })
    await user.type(within(reject).getByLabelText('Reason for rejecting'), 'Blurry')
    await user.click(within(reject).getByRole('button', { name: 'Reject document' }))
    expect(await screen.findByText(/Document rejected\. The employee can upload a new file\./)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: /^Replace/ }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Replace file' })
    await user.upload(within(dialog).getByLabelText('New file'), new File(['abc'], 'new.pdf', { type: 'application/pdf' }))
    await user.type(within(dialog).getByLabelText('Why is the file being replaced?'), 'Sharper scan')
    await user.click(within(dialog).getByRole('button', { name: 'Replace file' }))
    expect(await screen.findByText(/New file uploaded/)).toBeTruthy()
    expect(screen.queryByText(/Document rejected/)).toBeNull()
  })

  it('closes a dialog with Escape and returns focus to the button that opened it', async () => {
    replaceSetup(employeeUser)
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    const opener = screen.getByRole('button', { name: /^Replace/ })
    await user.click(opener)
    await screen.findByRole('alertdialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(document.activeElement).toBe(opener)
  })

  it('offers Archive to admins only, with a reason', async () => {
    const bodies: unknown[] = []
    setup({
      me: employeeUser,
    })
    const first = renderApp('/documents/90')
    await screen.findByLabelText('Name')
    expect(screen.queryByRole('button', { name: /^Archive/ })).toBeNull()
    first.unmount()
    vi.unstubAllGlobals()

    setup({
      me: adminUser,
      extra: {
        'POST /api/v1/documents/90/archive': (_u: URL, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return jsonResponse(200, makeDoc({ archived_at: '2026-11-29T00:00:00Z', archive_reason: 'Duplicate' }))
        },
      },
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: /^Archive/ }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Archive document' })
    await user.click(within(dialog).getByRole('button', { name: 'Archive document' }))
    expect(within(dialog).getByText('Enter a reason.')).toBeTruthy()
    await user.type(within(dialog).getByLabelText('Why is it being archived?'), 'Duplicate')
    await user.click(within(dialog).getByRole('button', { name: 'Archive document' }))
    expect(await screen.findByText('Document archived.')).toBeTruthy()
    expect(bodies).toEqual([{ reason: 'Duplicate' }])
  })

  it('shows Preview, Download and Replace on Customer 360 document rows', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/document-types': [],
      'GET /api/v1/customers/7/documents': [makeDoc({ status: 'verified' })],
    })
    renderApp('/customers/7?tab=documents')
    const row = await screen.findByRole('row', { name: /aadhaar.png/ })
    expect(within(row).getByRole('link', { name: /Preview/ }).getAttribute('href')).toBe('/documents/90')
    expect(within(row).getByRole('link', { name: /Download/ }).getAttribute('href')).toBe('/api/v1/documents/90/download')
    expect(await within(row).findByRole('button', { name: /Replace/ })).toBeTruthy()
    expect(within(row).queryByRole('button', { name: /Archive/ })).toBeNull()
  })
})

describe('review hardening', () => {
  it('offers plain verify and reject for an "uploaded" document that no OCR is reading', async () => {
    setup({
      doc: makeDoc({ status: 'uploaded' }),
      ocr: makeOcr({ document_status: 'uploaded', ocr_status: 'not_applicable', fields: [] }),
    })
    renderApp('/documents/90')
    expect(await screen.findByRole('button', { name: 'Verify document' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reject...' })).toBeTruthy()
    expect(screen.queryByText(/Reading the document/)).toBeNull()
  })

  it('also offers Retry OCR and plain verify when an uploaded document was never read', async () => {
    setup({
      doc: makeDoc({ status: 'uploaded' }),
      ocr: makeOcr({ document_status: 'uploaded', ocr_status: 'not_started', fields: [] }),
    })
    renderApp('/documents/90')
    expect(await screen.findByRole('button', { name: 'Retry OCR' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Verify document' })).toBeTruthy()
  })

  it('still shows "reading" while the server processes the document', async () => {
    setup({ doc: makeDoc({ status: 'processing' }), ocr: makeOcr({ document_status: 'processing', ocr_status: 'pending', fields: [] }) })
    renderApp('/documents/90')
    expect(await screen.findByText(/Reading the document/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Verify document' })).toBeNull()
  })

  it('drops the form, typed values and revealed numbers when a new version arrives, and will not verify it', async () => {
    let version = 1
    const { reviewBodies } = setup({
      extra: {
        'GET /api/v1/documents/90': () =>
          jsonResponse(200, makeDoc({ current_version: version, versions: [{ ...makeDoc().versions[0], version: 1 }, ...(version > 1 ? [{ ...makeDoc().versions[0], version }] : [])] })),
        'GET /api/v1/documents/90/ocr': (url: URL) =>
          jsonResponse(200, url.searchParams.get('reveal') === 'true' ? revealedOcr : makeOcr({ document_version: version })),
      },
    })
    const { client } = renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    await waitFor(() => expect((screen.getByLabelText('Aadhaar number') as HTMLInputElement).value).toBe('123412349012'))

    // Someone uploads version 2; Verify must not send version 1's values.
    version = 2
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    await waitFor(() => expect(screen.getByText(/A new version was uploaded/)).toBeTruthy())
    expect(reviewBodies).toHaveLength(0)
    expect(screen.queryByLabelText('Aadhaar number')).toBeNull()
    expect(document.body.textContent).not.toContain('123412349012')

    await user.click(screen.getByRole('button', { name: 'Review the new version' }))
    expect(((await screen.findByLabelText('Aadhaar number')) as HTMLInputElement).value).toBe('XXXXXXXX9012')
    expect(client.getQueryData<{ current_version: number }>(['document', 90])?.current_version).toBe(2)
  })

  it('reloads with the server message when verify answers 409', async () => {
    let docCalls = 0
    setup({
      ocr: makeOcr({ fields: [field('name', 'Name', 'Ravi K')] }),
      extra: {
        'GET /api/v1/documents/90': () => {
          docCalls++
          return jsonResponse(200, makeDoc())
        },
        'POST /api/v1/documents/90/ocr/review': jsonResponse(409, { detail: 'A newer version exists.' }),
      },
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    const before = docCalls
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    expect((await screen.findByText('A newer version exists.')).getAttribute('role') ?? 'x').toBeTruthy()
    await waitFor(() => expect(docCalls).toBeGreaterThan(before + 1)) // one check before sending, one reload after the 409
  })

  it('moves focus to the result after verifying', async () => {
    setup({ ocr: makeOcr({ fields: [field('name', 'Name', 'Ravi K')] }) })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    await screen.findByText(/Document verified/)
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/Document verified/))
  })

  it('disables Verify while saving', async () => {
    let release: (r: Response) => void = () => {}
    setup({
      ocr: makeOcr({ fields: [field('name', 'Name', 'Ravi K')] }),
      extra: { 'POST /api/v1/documents/90/ocr/review': () => new Promise<Response>((r) => (release = r)) },
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    const busy = await screen.findByRole('button', { name: 'Verifying...' })
    expect((busy as HTMLButtonElement).disabled).toBe(true)
    release(jsonResponse(200, { document: makeDoc({ status: 'verified' }), ocr: makeOcr(), customer_fields_updated: [] }))
    await screen.findByText(/Document verified/)
  })

  it('suggests no source for customer fields without a matching OCR field, and sends the chosen one', async () => {
    const { reviewBodies } = setup({
      ocr: makeOcr({ fields: [field('name', 'Name', 'Ravi K'), field('registration_number', 'Registration number', 'KA01AB1234'), field('mobile', 'Mobile', '9876500000')] }),
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    const box = screen.getByRole('group', { name: /Also update the customer/ })
    // Exact key and alias are suggested; address has nothing to match, so it stays empty.
    expect((within(box).getByLabelText(/Take the new name from/) as HTMLSelectElement).value).toBe('name')
    expect((within(box).getByLabelText(/Take the new mobile number from/) as HTMLSelectElement).value).toBe('mobile')
    const addressSource = within(box).getByLabelText(/Take the new address from/) as HTMLSelectElement
    expect(addressSource.value).toBe('')

    // Ticking address without choosing a source is refused.
    await user.click(within(box).getByLabelText(/Update customer's address/))
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    expect((await screen.findByText(/value to use for the customer's address is empty/))).toBeTruthy()
    expect(reviewBodies).toHaveLength(0)

    await user.selectOptions(addressSource, 'registration_number')
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    await screen.findByText(/Document verified/)
    expect(reviewBodies[0].apply_to_customer).toEqual([{ customer_field: 'address', ocr_field: 'registration_number' }])
  })

  it('does not claim values are showing when OCR failed and nothing was hidden', async () => {
    setup({
      ocr: makeOcr({
        ocr_status: 'failed',
        failure_reason: 'x',
        fields: [field('aadhaar_number', 'Aadhaar number', null, { sensitive: true, flag: 'missing', confidence: null })],
      }),
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Aadhaar number')
    expect(screen.queryByText(/Hidden values are showing/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Hide values' })).toBeNull()
  })

  it('drops typed sensitive values on Hide and never shows raw text without Reveal', async () => {
    setup({ ocr: makeOcr({ raw_text: 'LEAKED RAW TEXT' }) })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    expect(screen.queryByText('LEAKED RAW TEXT')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    const aadhaar = (await screen.findByDisplayValue('123412349012')) as HTMLInputElement
    await user.type(aadhaar, '0000')
    expect(aadhaar.value).toBe('1234123490120000')
    await user.click(screen.getByRole('button', { name: 'Hide values' }))
    await user.click(screen.getByRole('button', { name: 'Reveal hidden values' }))
    expect(((await screen.findByLabelText('Aadhaar number')) as HTMLInputElement).value).toBe('123412349012')
  })

  it('makes the page behind a dialog inert and describes the dialog', async () => {
    setup()
    const { container } = renderApp('/documents/90')
    await screen.findByLabelText('Name')
    expect(container.querySelector('.shell')?.hasAttribute('inert')).toBe(false)
    await user.click(screen.getByRole('button', { name: /^Replace/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(container.querySelector('.shell')?.hasAttribute('inert')).toBe(true)
    const described = document.getElementById(dialog.getAttribute('aria-describedby') as string)
    expect(described?.textContent).toMatch(/no longer be verified/)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(container.querySelector('.shell')?.hasAttribute('inert')).toBe(false))
  })

  it('does not offer Reject on a verified document that is already flagged', async () => {
    setup({
      doc: makeDoc({ status: 'verified', job_ids: [21, 22], reuse_block_reason: 'Wrong person' }),
      ocr: makeOcr({ document_status: 'verified' }),
    })
    renderApp('/documents/90')
    expect(await screen.findByText(/Wrong person/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reject...' })).toBeNull()
  })

  it('previews an older version with ?version=', async () => {
    const v = makeDoc().versions[0]
    setup({ doc: makeDoc({ current_version: 2, versions: [v, { ...v, version: 2 }] }), ocr: makeOcr({ document_version: 2 }) })
    renderApp('/documents/90')
    expect((await screen.findByRole('img', { name: /version 2/ })).getAttribute('src')).toBe('/api/v1/documents/90/preview?version=2')
    await user.selectOptions(screen.getByLabelText('Version'), '1')
    expect(screen.getByRole('img', { name: /version 1/ }).getAttribute('src')).toBe('/api/v1/documents/90/preview?version=1')
  })

  it('looks at the new version straight away after replacing the file', async () => {
    let version = 1
    const v = makeDoc().versions[0]
    setup({
      extra: {
        'GET /api/v1/documents/90': () => jsonResponse(200, makeDoc({ current_version: version, status: version > 1 ? 'processing' : 'needs_review', versions: version > 1 ? [v, { ...v, version }] : [v] })),
        'GET /api/v1/documents/90/ocr': () => jsonResponse(200, version > 1 ? makeOcr({ document_version: version, document_status: 'processing', ocr_status: 'pending', fields: [] }) : makeOcr()),
        'POST /api/v1/documents/90/versions': () => {
          version = 2
          return jsonResponse(201, makeDoc({ current_version: 2, status: 'processing' }))
        },
      },
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: /^Replace/ }))
    const dialog = await screen.findByRole('alertdialog')
    await user.upload(within(dialog).getByLabelText('New file'), new File(['abc'], 'new.pdf', { type: 'application/pdf' }))
    await user.type(within(dialog).getByLabelText('Why is the file being replaced?'), 'Sharper')
    await user.click(within(dialog).getByRole('button', { name: 'Replace file' }))
    expect(await screen.findByText(/Reading the document/)).toBeTruthy()
    expect(screen.queryByText(/A new version was uploaded/)).toBeNull()
  })

  it('gives the new version its own preview and download address after replacing the file', async () => {
    let version = 1
    const v = makeDoc().versions[0]
    setup({
      extra: {
        'GET /api/v1/documents/90': () => jsonResponse(200, makeDoc({ current_version: version, versions: version > 1 ? [v, { ...v, version }] : [v] })),
        'GET /api/v1/documents/90/ocr': () => jsonResponse(200, makeOcr({ document_version: version })),
        'POST /api/v1/documents/90/versions': () => {
          version = 2
          return jsonResponse(201, makeDoc({ current_version: 2 }))
        },
      },
    })
    renderApp('/documents/90')
    const first = (await screen.findByRole('img', { name: /version 1/ })).getAttribute('src')
    expect(first).toContain('version=1')
    await user.click(screen.getByRole('button', { name: /^Replace/ }))
    const dialog = await screen.findByRole('alertdialog')
    await user.upload(within(dialog).getByLabelText('New file'), new File(['abc'], 'new.png', { type: 'image/png' }))
    await user.type(within(dialog).getByLabelText('Why is the file being replaced?'), 'Sharper')
    await user.click(within(dialog).getByRole('button', { name: 'Replace file' }))
    const second = (await screen.findByRole('img', { name: /version 2/ })).getAttribute('src')
    expect(second).toContain('version=2')
    expect(second).not.toBe(first)
    expect(screen.getByRole('link', { name: /Download this file/ }).getAttribute('href')).toContain('version=2')
  })
})

describe('document_version on review actions', () => {
  const v3 = (over: Record<string, unknown> = {}) => makeDoc({ current_version: 3, ...over })
  const plainOcr = makeOcr({ document_version: 3, ocr_status: 'not_applicable', fields: [] })
  const newer = () => jsonResponse(409, { detail: 'A newer version of this document was uploaded (version 4). Reload and review that one.' })
  const intakeV3 = {
    document_id: 90,
    document_version: 3,
    status: 'needs_check',
    vehicle: null,
    check_fields: [{ key: 'chassis_number', reason: 'low_confidence', read_value: null }],
    pending_changes: [],
    values_masked: false,
    created_at: '2026-11-28T05:00:00Z',
    resolved_by: null,
    resolved_at: null,
  }

  it('OCR verify sends the version shown, and reloads with the server message on 409', async () => {
    let docCalls = 0
    const bodies: Record<string, unknown>[] = []
    let answer: (() => Response) | null = null
    setup({
      doc: v3(),
      ocr: makeOcr({ document_version: 3, fields: [field('name', 'Name', 'Ravi K')] }),
      extra: {
        'GET /api/v1/documents/90': () => {
          docCalls++
          return jsonResponse(200, v3())
        },
        'POST /api/v1/documents/90/ocr/review': (_u: URL, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return answer?.() ?? jsonResponse(200, { document: v3({ status: 'verified' }), ocr: makeOcr(), customer_fields_updated: [] })
        },
      },
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    answer = newer
    const before = docCalls
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    expect(await screen.findByText(/A newer version of this document was uploaded \(version 4\)/)).toBeTruthy()
    expect(bodies[0].document_version).toBe(3)
    await waitFor(() => expect(docCalls).toBeGreaterThan(before + 1))
  })

  it('plain verify sends a JSON body with the version, and shows the server message on 409', async () => {
    const bodies: unknown[] = []
    let answer: (() => Response) | null = null
    setup({
      doc: v3(),
      ocr: plainOcr,
      extra: {
        'POST /api/v1/documents/90/verify': (_u: URL, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return answer?.() ?? jsonResponse(200, v3({ status: 'verified' }))
        },
      },
    })
    renderApp('/documents/90')
    answer = newer
    await user.click(await screen.findByRole('button', { name: 'Verify document' }))
    expect(await screen.findByText(/version 4/)).toBeTruthy()
    expect(bodies).toEqual([{ document_version: 3 }])
  })

  it('reject sends the version, and shows the server message on 409', async () => {
    const bodies: unknown[] = []
    setup({
      doc: v3(),
      ocr: plainOcr,
      extra: {
        'POST /api/v1/documents/90/reject': (_u: URL, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return newer()
        },
      },
    })
    renderApp('/documents/90')
    await user.click(await screen.findByRole('button', { name: 'Reject...' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.type(within(dialog).getByLabelText('Reason for rejecting'), 'Blurry')
    await user.click(within(dialog).getByRole('button', { name: 'Reject document' }))
    expect(await within(dialog).findByText(/version 4/)).toBeTruthy()
    expect(bodies).toEqual([{ reason: 'Blurry', document_version: 3 }])
  })

  it('vehicle-intake resolve sends the version, and shows the server message on 409', async () => {
    const bodies: Record<string, unknown>[] = []
    setup({
      doc: v3(),
      ocr: makeOcr({ document_version: 3, fields: [field('owner_name', 'Owner name', 'X')] }),
      extra: {
        'GET /api/v1/documents/90/vehicle-intake': intakeV3,
        'POST /api/v1/documents/90/vehicle-intake/resolve': (_u: URL, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return newer()
        },
      },
    })
    renderApp('/documents/90')
    await user.click(await screen.findByRole('button', { name: 'Save vehicle details' }))
    expect(await screen.findByText(/version 4/)).toBeTruthy()
    expect(bodies[0].document_version).toBe(3)
  })

  it('after replacing the file, review actions send the new version', async () => {
    let version = 1
    const bodies: unknown[] = []
    const v = makeDoc().versions[0]
    setup({
      extra: {
        'GET /api/v1/documents/90': () =>
          jsonResponse(200, makeDoc({ current_version: version, status: version > 1 ? 'needs_review' : 'needs_review', versions: [v] })),
        'GET /api/v1/documents/90/ocr': () =>
          jsonResponse(200, version > 1 ? makeOcr({ document_version: version, ocr_status: 'not_applicable', fields: [] }) : makeOcr()),
        'POST /api/v1/documents/90/versions': () => {
          version = 2
          return jsonResponse(201, makeDoc({ current_version: 2 }))
        },
        'POST /api/v1/documents/90/verify': (_u: URL, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return jsonResponse(200, makeDoc({ current_version: 2, status: 'verified' }))
        },
      },
    })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: /^Replace/ }))
    const dialog = await screen.findByRole('alertdialog')
    await user.upload(within(dialog).getByLabelText('New file'), new File(['abc'], 'new.pdf', { type: 'application/pdf' }))
    await user.type(within(dialog).getByLabelText('Why is the file being replaced?'), 'Sharper')
    await user.click(within(dialog).getByRole('button', { name: 'Replace file' }))
    await user.click(await screen.findByRole('button', { name: 'Verify document' }))
    await waitFor(() => expect(bodies).toEqual([{ document_version: 2 }]))
  })
})

describe('PDF preview', () => {
  const pdfDoc = (over: Record<string, unknown> = {}) => {
    const v = { ...makeDoc().versions[0], content_type: 'application/pdf', original_filename: 'a.pdf' }
    return makeDoc({ content_type: 'application/pdf', filename: 'a.pdf', versions: [v], ...over })
  }
  function stubUrls() {
    let n = 0
    const create = vi.fn(() => `blob:pdf-${++n}`)
    const revoke = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }))
    return { create, revoke }
  }
  afterEach(() => {
    delete (URL as unknown as Record<string, unknown>).createObjectURL
    delete (URL as unknown as Record<string, unknown>).revokeObjectURL
  })

  it('fetches the PDF with the session, shows it from a blob address and revokes it afterwards', async () => {
    const { create, revoke } = stubUrls()
    const inits: RequestInit[] = []
    const asked: (string | null)[] = []
    const v = pdfDoc().versions[0]
    setup({
      doc: pdfDoc({ current_version: 2, versions: [v, { ...v, version: 2 }] }),
      ocr: makeOcr({ document_version: 2 }),
      extra: {
        'GET /api/v1/documents/90/preview': (url: URL, init: RequestInit) => {
          inits.push(init)
          asked.push(url.searchParams.get('version'))
          return new Response(`%PDF-${url.searchParams.get('version') ?? 'cur'}`, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
        },
      },
    })
    const { unmount } = renderApp('/documents/90')
    const obj = await waitFor(() => {
      const el = document.querySelector('object[type="application/pdf"]')
      if (!el) throw new Error('no object yet')
      return el
    })
    expect(obj.getAttribute('data')).toBe('blob:pdf-1')
    expect(obj.getAttribute('aria-label')).toMatch(/Preview of a.pdf/)
    expect(inits[0].credentials).toBe('include')
    // The current version is asked for by number too.
    expect(asked[0]).toBe('2')
    expect(revoke).not.toHaveBeenCalled()

    // Another version: the old address is released and a new one made.
    await user.selectOptions(screen.getByLabelText('Version'), '1')
    await waitFor(() => expect(document.querySelector('object')?.getAttribute('data')).toBe('blob:pdf-2'))
    expect(revoke).toHaveBeenCalledWith('blob:pdf-1')
    expect(create).toHaveBeenCalledTimes(2)

    unmount()
    expect(revoke).toHaveBeenCalledWith('blob:pdf-2')
  })

  it('shows an error and keeps the download link when the PDF cannot be fetched', async () => {
    stubUrls()
    setup({ doc: pdfDoc(), extra: { 'GET /api/v1/documents/90/preview': jsonResponse(500, { detail: 'x' }) } })
    renderApp('/documents/90')
    expect((await screen.findByText(/preview could not be loaded/)).getAttribute('role')).toBe('alert')
    expect(document.querySelector('object')).toBeNull()
    expect(screen.getByRole('link', { name: /Download this file/ })).toBeTruthy()
  })
})

describe('vehicle block of an unusable document', () => {
  it('shows a neutral line and no reveal for a rejected RC', async () => {
    setup({
      doc: makeDoc({ status: 'rejected', rejection_reason: 'Blurred' }),
      extra: {
        'GET /api/v1/documents/90/vehicle-intake': {
          document_id: 90, document_version: 1, status: 'needs_check', vehicle: null,
          check_fields: [{ key: 'chassis_number', reason: 'low_confidence', read_value: null }],
          pending_changes: [], values_masked: true, created_at: '2026-11-28T05:00:00Z', resolved_by: null, resolved_at: null,
        },
      },
    })
    renderApp('/documents/90')
    expect(await screen.findByText('This document was rejected, so its vehicle details are not used.')).toBeTruthy()
    expect(screen.queryByText(/A person needs to check/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Reveal chassis/ })).toBeNull()
  })
})
