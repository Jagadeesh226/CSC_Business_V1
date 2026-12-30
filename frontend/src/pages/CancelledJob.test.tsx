import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { adminUser, employeeUser, jsonResponse, previewPicture, renderApp, stubFetch } from '../test/utils'
import { makeChecklist, makeJob, page } from '../test/fixtures'
import type { Job } from '../lib/types'

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
  sessionStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

const receipt = {
  id: 61,
  receipt_number: 'RCP-2026-000001',
  issued_at: '2026-11-28T06:00:00Z',
  issued_by: { id: 2, name: 'Ravi Employee' },
  cancelled: false,
  cancelled_at: null,
  cancel_reason: null,
}
const payment = {
  id: 51,
  job_id: 21,
  amount: '400.00',
  method: 'upi',
  reference_number: '123456789012',
  notes: null,
  status: 'received',
  received_at: '2026-11-28T06:00:00Z',
  recorded_by: { id: 2, name: 'Ravi Employee' },
  voided_at: null,
  voided_by: null,
  void_reason: null,
  receipt,
}
const summary = { fees_total: '1000.00', paid: '400.00', balance: '600.00', state: 'partial' as const }
const fee = { id: 5, fee_type: 'service', description: 'Service charge', amount: '1000.00', created_by: null, created_at: '2026-11-28T00:00:00Z', deleted_by: null, deleted_at: null }

function cancelledJob(over: Record<string, unknown> = {}): Job {
  return { ...makeJob({ status: 'cancelled', allowed_next_statuses: [], payment_summary: summary }), ...over } as Job
}

function routes(me: object, job: Job, extra: Record<string, unknown> = {}) {
  return {
    'GET /api/v1/auth/me': me,
    'GET /api/v1/jobs/21': job,
    // One requirement with no file yet, so an upload control would show if allowed.
    'GET /api/v1/jobs/21/checklist': makeChecklist(),
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/jobs/21/fees': { items: [fee], totals: { service: '1000.00', third_party: '0.00', department: '0.00', total: '1000.00' } },
    'GET /api/v1/jobs/21/status-history': [],
    'GET /api/v1/jobs/21/updates': [],
    'GET /api/v1/users': page([employeeUser, adminUser]),
    'GET /api/v1/jobs/21/payments': { items: [payment], summary },
    ...extra,
  }
}

describe('cancelled job is read-only', () => {
  for (const [who, me] of [
    ['admin', adminUser],
    ['employee', employeeUser],
  ] as const) {
    it(`shows the banner and hides every change control for an ${who}`, async () => {
      stubFetch(routes(me, cancelledJob()))
      renderApp('/jobs/21')
      const banner = await screen.findByTestId('cancelled-banner')
      expect(banner.textContent).toMatch(/This job was cancelled\./)
      expect(banner.textContent).toMatch(/It is read-only\./)

      // Wait for every panel to load before asserting absence.
      expect(await screen.findByText('Aadhaar card')).toBeTruthy()
      expect(await screen.findByText('Service charge')).toBeTruthy()
      expect(await screen.findByRole('link', { name: 'RCP-2026-000001' })).toBeTruthy()

      // Documents
      expect(screen.queryByLabelText(/^Upload /)).toBeNull()
      expect(screen.queryByText(/^Reuse a verified/)).toBeNull()
      // Fees
      expect(screen.queryByRole('button', { name: 'Edit job' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Add fee' })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Edit(?! job)/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
      // Money
      expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull()
      expect(screen.queryByRole('form', { name: 'Record a payment' })).toBeNull()
      // The ₹400 received before the cancel is to be given back.
      expect(screen.getByText(/This job was cancelled, but ₹400\.00 was received\./).textContent).toMatch(
        who === 'admin' ? /Give it back, then void the payment\.$/ : /An admin gives it back and voids the payment\.$/,
      )
      // Status and assignment
      expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull()
      expect(screen.queryByRole('group', { name: 'Change status' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'End service' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Follow-up needed' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Assign' })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Unassign/ })).toBeNull()
    })
  }

  it('says that payments cannot be recorded when nothing was received', async () => {
    const nothing = { fees_total: '1000.00', paid: '0.00', balance: '1000.00', state: 'unpaid' as const }
    stubFetch(routes(adminUser, cancelledJob({ payment_summary: nothing }), { 'GET /api/v1/jobs/21/payments': { items: [], summary: nothing } }))
    renderApp('/jobs/21')
    expect(await screen.findByText(/This job is cancelled, so payments cannot be recorded/)).toBeTruthy()
    expect(screen.queryByText(/was received\./)).toBeNull()
  })

  it('does not show the banner on an open job', async () => {
    stubFetch(routes(adminUser, makeJob({ payment_summary: summary })))
    renderApp('/jobs/21')
    await screen.findByRole('button', { name: 'Add fee' })
    expect(screen.queryByTestId('cancelled-banner')).toBeNull()
  })

  it('still lets an admin void a payment recorded before the cancel, and shows the receipt link', async () => {
    stubFetch(routes(adminUser, cancelledJob()))
    renderApp('/jobs/21')
    expect(await screen.findByRole('button', { name: /Void/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'RCP-2026-000001' }).getAttribute('href')).toBe('/receipts/61')
  })

  it('gives an employee no Void button but keeps the receipt link', async () => {
    stubFetch(routes(employeeUser, cancelledJob()))
    renderApp('/jobs/21')
    expect(await screen.findByRole('link', { name: 'RCP-2026-000001' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Void/ })).toBeNull()
  })

  it('keeps the receipt print button on the receipt page of a cancelled job', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/receipts/61': {
        id: 61,
        receipt_number: 'RCP-2026-000001',
        status: 'issued',
        payment_id: 51,
        job_id: 21,
        customer_id: 7,
        issued_at: '2026-11-28T06:00:00Z',
        issued_by: { id: 2, name: 'Ravi Employee' },
        cancelled_at: null,
        cancel_reason: null,
        print_count: 0,
        amount_in_words: 'Rupees Four Hundred Only',
        snapshot: {
          customer: { id: 7, name: 'Ravi Kumar', phone: '9876543210' },
          job: { id: 21, job_number: 'J-0021', title: 'RC renewal', service_name: 'RC renewal' },
          fees: [{ fee_type: 'service', description: 'Service charge', amount: '1000.00' }],
          fees_total: '1000.00',
          paid_before: '0.00',
          amount: '400.00',
          balance_after: '600.00',
          method: 'upi',
          reference_number: '123456789012',
          received_by: 'Ravi Employee',
        },
      },
    })
    renderApp('/receipts/61')
    expect(await screen.findByRole('button', { name: /Print receipt/ })).toBeTruthy()
  })
})

describe('completed job keeps today\'s behaviour', () => {
  const completed = () => makeJob({ status: 'completed', allowed_next_statuses: [], payment_summary: { ...summary, balance: '600.00' } })

  it('lets an admin upload, add, edit and remove fees, and record a payment', async () => {
    stubFetch(routes(adminUser, completed()))
    renderApp('/jobs/21')
    expect(await screen.findByLabelText(/^Upload Aadhaar card/)).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Add fee' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Edit(?! job)/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Remove/ })).toBeTruthy()
    expect(await screen.findByRole('form', { name: 'Record a payment' })).toBeTruthy()
    expect(screen.queryByTestId('cancelled-banner')).toBeNull()
  })

  it('keeps an employee read-only on a completed job', async () => {
    stubFetch(routes(employeeUser, completed()))
    renderApp('/jobs/21')
    await screen.findByText('Service charge')
    expect(screen.queryByLabelText(/^Upload /)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add fee' })).toBeNull()
  })
})

// The document review page, reached from a job.
const docType = { id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive' }
const doc = {
  id: 90,
  customer_id: 7, needs_verification: true,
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
  versions: [],
}
const ocr = {
  document_id: 90,
  document_version: 1,
  document_status: 'needs_review',
  ocr_status: 'completed',
  provider: 'fake',
  failure_reason: null,
  fields: [{ key: 'name', label: 'Name', sensitive: false, value: 'Ravi K', masked: false, confidence: 0.97, flag: 'ok', reviewed_value: null }],
  raw_text: null,
  reviewed_by: null,
  reviewed_at: null,
}
function reviewRoutes(me: object, extra: Record<string, unknown>, d: object = doc) {
  return {
    'GET /api/v1/auth/me': me,
    'GET /api/v1/documents/90': d,
    'GET /api/v1/documents/90/ocr': ocr,
    'GET /api/v1/customers/7': { id: 7, name: 'Ravi Kumar', phone: '9876543210', email: null, address: null, notes: null, created_at: '2026-11-01T00:00:00Z' },
    'GET /api/v1/documents/90/preview': previewPicture,
    'GET /api/v1/documents/90/vehicle-intake': jsonResponse(404, { detail: 'No reading' }),
    ...extra,
  }
}

describe('document review page for a cancelled job', () => {
  for (const [who, me] of [
    ['admin', adminUser],
    ['employee', employeeUser],
  ] as const) {
    it(`has no verify, reject, replace or archive for an ${who}, but keeps preview and download`, async () => {
      stubFetch(reviewRoutes(me, { 'GET /api/v1/jobs/21': cancelledJob() }))
      renderApp('/documents/90')
      expect(await screen.findByText(/It is read-only: it cannot be verified, rejected, replaced or changed/)).toBeTruthy()
      expect(await screen.findByRole('img', { name: /Preview of aadhaar.png/ })).toBeTruthy()
      expect(screen.getByRole('link', { name: /Download\s?aadhaar.png/ })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Verify document' })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Reject/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Replace/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Archive/ })).toBeNull()
    })
  }

  it('stays editable when one of the jobs using the document is still open', async () => {
    stubFetch(
      reviewRoutes(adminUser, { 'GET /api/v1/jobs/21': cancelledJob(), 'GET /api/v1/jobs/22': makeJob({ id: 22 }) }, { ...doc, job_ids: [21, 22] }),
    )
    renderApp('/documents/90')
    expect(await screen.findByRole('button', { name: 'Verify document' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Replace/ })).toBeTruthy()
    expect(screen.queryByText(/It is read-only/)).toBeNull()
  })

  it('stays editable when the job cannot be read, leaving the server to refuse', async () => {
    stubFetch(reviewRoutes(employeeUser, { 'GET /api/v1/jobs/21': jsonResponse(404, { detail: 'Job not found' }) }))
    renderApp('/documents/90')
    expect(await screen.findByRole('button', { name: 'Verify document' })).toBeTruthy()
  })

  it('shows the backend refusal when a verify on a cancelled job is refused', async () => {
    const { default: userEvent } = await import('@testing-library/user-event')
    const user = userEvent.setup({ applyAccept: false })
    stubFetch(
      reviewRoutes(
        employeeUser,
        {
          'GET /api/v1/jobs/21': jsonResponse(404, { detail: 'Job not found' }),
          'POST /api/v1/documents/90/ocr/review': jsonResponse(409, { detail: 'This job was cancelled, so its documents cannot be changed.' }),
        },
      ),
    )
    renderApp('/documents/90')
    await user.click(await screen.findByRole('button', { name: 'Verify document' }))
    const alert = await screen.findByText(/This job was cancelled, so its documents cannot be changed\./)
    expect(within(alert.closest('[role="alert"]') as HTMLElement).getByText(/cannot be changed/)).toBeTruthy()
  })
})

describe('customer documents tab for a cancelled job', () => {
  const customerDoc = (over: Record<string, unknown> = {}) => ({ ...doc, status: 'verified', ...over })
  const tabRoutes = (me: object, docs: object[], extra: Record<string, unknown> = {}) => ({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/customers/7': { id: 7, name: 'Ravi Kumar', phone: '9876543210', email: null, address: null, notes: null, created_at: '2026-11-01T00:00:00Z' },
    'GET /api/v1/document-types': [],
    'GET /api/v1/customers/7/documents': docs,
    ...extra,
  })

  it('hides Replace and Archive when every job using the file was cancelled, keeps Download and Preview', async () => {
    const fn = stubFetch(tabRoutes(adminUser, [customerDoc()], { 'GET /api/v1/jobs/21': cancelledJob() }))
    renderApp('/customers/7?tab=documents')
    const row = await screen.findByRole('row', { name: /aadhaar\.png/ })
    expect(within(row).getByRole('link', { name: /Download\s?aadhaar.png/ })).toBeTruthy()
    expect(within(row).getByRole('link', { name: /Preview/ })).toBeTruthy()
    await waitFor(() => expect(fn.mock.calls.some(([u]) => String(u).endsWith('/jobs/21'))).toBe(true))
    await new Promise((r) => setTimeout(r, 50))
    expect(within(row).queryByRole('button', { name: /^Replace/ })).toBeNull()
    expect(within(row).queryByRole('button', { name: /^Archive/ })).toBeNull()
  })

  it('shows Replace and Archive when a linked job is still open', async () => {
    stubFetch(
      tabRoutes(adminUser, [customerDoc({ job_ids: [21, 22] })], { 'GET /api/v1/jobs/21': cancelledJob(), 'GET /api/v1/jobs/22': makeJob({ id: 22 }) }),
    )
    renderApp('/customers/7?tab=documents')
    const row = await screen.findByRole('row', { name: /aadhaar\.png/ })
    expect(await within(row).findByRole('button', { name: /^Replace/ })).toBeTruthy()
    expect(within(row).getByRole('button', { name: /^Archive/ })).toBeTruthy()
  })
})

describe('document review page while jobs load', () => {
  it('shows no edit controls until the jobs have answered, then the values read-only for a cancelled job', async () => {
    let release: (r: Response) => void = () => {}
    const slow = new Promise<Response>((res) => {
      release = res
    })
    stubFetch(reviewRoutes(adminUser, { 'GET /api/v1/jobs/21': () => slow }))
    renderApp('/documents/90')
    await screen.findByText(/Checking the jobs this document belongs to/)
    expect(screen.getByText(/Checking the jobs this document belongs to/).closest('.visually-hidden')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Verify document' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Replace/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Archive/ })).toBeNull()
    release(jsonResponse(200, cancelledJob()))
    expect(await screen.findByText(/It is read-only/)).toBeTruthy()
    // The OCR values are still shown, read-only.
    const values = screen.getByLabelText('What was read')
    expect(within(values).getByText('Name')).toBeTruthy()
    expect(within(values).getByText('Ravi K')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Verify document' })).toBeNull()
  })
})
