import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, previewPicture, renderApp, stubFetch } from '../test/utils'
import { makeChecklist, makeJob, page } from '../test/fixtures'
import type { Job } from '../lib/types'

const user = userEvent.setup({ applyAccept: false })
beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
  sessionStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

// ---------- checklist panel ----------

type Item = ReturnType<typeof makeChecklist>['items'][number]
function checklistWith(items: Partial<Item>[], extra: Record<string, unknown> = {}) {
  const base = makeChecklist().items[0]
  return { ...makeChecklist(), items: items.map((i, n) => ({ ...base, id: 31 + n, ...i })), ...extra }
}
const photo = {
  document_type_id: 15,
  document_type_code: 'photo',
  document_type_name: 'Passport-size photo',
  sensitivity: 'normal',
  needs_verification: false,
  state: 'received',
  documents: [{ id: 95, filename: 'photo.jpg', status: 'uploaded', current_version: 1 }],
}

function jobRoutes(me: object, checklist: object, job: Job = makeJob(), extra: Record<string, unknown> = {}) {
  return {
    'GET /api/v1/auth/me': me,
    'GET /api/v1/jobs/21': job,
    'GET /api/v1/jobs/21/checklist': checklist,
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/jobs/21/fees': { items: [], totals: { service: '0.00', third_party: '0.00', department: '0.00', total: '0.00' } },
    'GET /api/v1/jobs/21/status-history': [],
    'GET /api/v1/jobs/21/updates': [],
    'GET /api/v1/users': page([employeeUser, adminUser]),
    'GET /api/v1/jobs/21/payments': { items: [], summary: { fees_total: '0.00', paid: '0.00', balance: '0.00', state: 'no_fees' } },
    ...extra,
  }
}

describe('checklist: received items and document links', () => {
  it('labels the state received as "Received (no check needed)" and links to View without polling', async () => {
    stubFetch(jobRoutes(employeeUser, checklistWith([photo], { required_verified: 1, complete: true })))
    renderApp('/jobs/21')
    expect(await screen.findByText('Received (no check needed)')).toBeTruthy()
    const link = screen.getByRole('link', { name: /View\s*photo\.jpg/ })
    expect(link.getAttribute('href')).toBe('/documents/95')
    // a received photo stays "uploaded" for good: it is not "being read"
    expect(screen.queryByText(/Reading documents/)).toBeNull()
    expect(screen.getByText('Uploaded')).toBeTruthy()
  })

  it('says View for every document that is not waiting for a check, and Review when it is', async () => {
    const needsCheck = (id: number, status: string, name: string): Partial<Item> => ({
      document_type_name: name,
      state: status === 'verified' ? 'verified' : 'pending',
      documents: [{ id, filename: `${name}.pdf`, status, current_version: 1 }],
    })
    stubFetch(
      jobRoutes(
        employeeUser,
        checklistWith([
          needsCheck(91, 'needs_review', 'a-review'),
          needsCheck(92, 'verified', 'b-verified'),
          needsCheck(93, 'rejected', 'c-rejected'),
          needsCheck(94, 'processing', 'd-processing'),
          photo,
        ]),
      ),
    )
    renderApp('/jobs/21')
    const review = await screen.findByRole('link', { name: /^Review\s*a-review\.pdf/ })
    expect(review.getAttribute('href')).toBe('/documents/91')
    for (const [id, name] of [
      [92, 'b-verified\\.pdf'],
      [93, 'c-rejected\\.pdf'],
      [94, 'd-processing\\.pdf'],
      [95, 'photo\\.jpg'],
    ] as const) {
      const link = screen.getByRole('link', { name: new RegExp(`^View\\s*${name}`) })
      expect(link.getAttribute('href')).toBe(`/documents/${id}`)
    }
    expect(screen.getAllByRole('link', { name: /^Review/ })).toHaveLength(1)
    // Only the verified document gets a green tick.
    expect(screen.getAllByTestId('verified-tick')).toHaveLength(1)
  })

  it('a no-check document whose status is needs_review still says View', async () => {
    stubFetch(jobRoutes(employeeUser, checklistWith([{ ...photo, documents: [{ id: 95, filename: 'photo.jpg', status: 'needs_review', current_version: 1 }] }])))
    renderApp('/jobs/21')
    expect(await screen.findByRole('link', { name: /^View\s*photo\.jpg/ })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /^Review/ })).toBeNull()
    expect(screen.queryByText('Ready for review')).toBeNull()
  })

  it('lets the service end when the only open required item is a received photo, with no override step', async () => {
    const bodies: unknown[] = []
    const job = makeJob({ document_progress: { required_total: 2, verified: 2, to_review: 0, processing: 0, rejected: 0, missing: 0, complete: true } })
    const verified = { state: 'verified', documents: [{ id: 90, filename: 'aadhaar.pdf', status: 'verified', current_version: 1 }] }
    stubFetch(
      jobRoutes(adminUser, checklistWith([verified, photo], { required_verified: 2, required_total: 2, complete: true }), job, {
        'POST /api/v1/jobs/21/updates': (_u: URL, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return jsonResponse(201, { id: 1, job_id: 21, remark: 'Done', outcome: 'end_service', follow_up_at: null, created_by: null, created_at: '2026-12-13T05:00:00Z' })
        },
      }),
    )
    renderApp('/jobs/21')
    expect(await screen.findAllByText(/2 of 2/)).toBeTruthy()
    await user.type(await screen.findByLabelText('Remark'), 'Done')
    const end = await screen.findByRole('button', { name: 'End service' })
    expect((end as HTMLButtonElement).disabled).toBe(false)
    await user.click(end)
    // No override_document_check is sent any more: documents never block completing.
    await waitFor(() => expect(bodies).toEqual([{ remark: 'Done', outcome: 'end_service' }]))
    expect(screen.queryByText(/documents are not verified/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Override/ })).toBeNull()
  })
})

// ---------- document review page ----------

const typeRef = (over: Record<string, unknown> = {}) => ({ id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive', ...over })
function makeDoc(over: Record<string, unknown> = {}) {
  return {
    needs_verification: true,
    id: 90,
    customer_id: 7,
    document_type: typeRef(),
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
function reviewRoutes(me: object, d: object, extra: Record<string, unknown> = {}) {
  return {
    'GET /api/v1/auth/me': me,
    'GET /api/v1/documents/90': d,
    'GET /api/v1/documents/90/ocr': ocr,
    'GET /api/v1/customers/7': { id: 7, name: 'Ravi Kumar', phone: '9876543210', email: null, address: null, notes: null, created_at: '2026-11-01T00:00:00Z' },
    'GET /api/v1/documents/90/preview': previewPicture,
    'GET /api/v1/documents/90/vehicle-intake': jsonResponse(404, { detail: 'No reading' }),
    'GET /api/v1/jobs/21': makeJob(),
    ...extra,
  }
}
const noCheckDoc = () =>
  makeDoc({ document_type: typeRef({ id: 15, code: 'photo', name: 'Passport-size photo' }), filename: 'photo.jpg', content_type: 'image/jpeg', status: 'uploaded', needs_verification: false })

describe('review page for a document type that needs no checking', () => {
  for (const [who, me] of [
    ['admin', adminUser],
    ['employee', employeeUser],
  ] as const) {
    it(`for an ${who}: shows the note, preview, download and Replace, but no Verify, Reject or OCR form`, async () => {
      stubFetch(reviewRoutes(me, noCheckDoc()))
      renderApp('/documents/90')
      expect(await screen.findByText('This document does not need checking. You can view it or replace it.')).toBeTruthy()
      expect(await screen.findByRole('img', { name: /Preview of photo\.jpg/ })).toBeTruthy()
      expect(screen.getByRole('link', { name: /Download\s?photo\.jpg/ })).toBeTruthy()
      expect(screen.getByRole('button', { name: /^Replace/ })).toBeTruthy()
      if (who === 'admin') expect(screen.getByRole('button', { name: /^Archive/ })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Verify document' })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Reject/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /Retry OCR/ })).toBeNull()
      expect(screen.queryByLabelText('Name')).toBeNull()
    })
  }

  it('keeps the cancelled-job read-only rule: no Replace or Archive, and the cancelled note', async () => {
    stubFetch(reviewRoutes(adminUser, noCheckDoc(), { 'GET /api/v1/jobs/21': makeJob({ status: 'cancelled', allowed_next_statuses: [] }) }))
    renderApp('/documents/90')
    expect(await screen.findByText(/It is read-only: it cannot be verified, rejected, replaced or changed/)).toBeTruthy()
    expect(screen.queryByText(/does not need checking/)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Replace/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Archive/ })).toBeNull()
    expect(screen.getByRole('link', { name: /Download\s?photo\.jpg/ })).toBeTruthy()
  })

  it('a type that needs checking is unchanged: the OCR form with Reject, no note', async () => {
    stubFetch(reviewRoutes(employeeUser, makeDoc()))
    renderApp('/documents/90')
    expect(await screen.findByLabelText('Name')).toBeTruthy()
    expect(screen.queryByText(/does not need checking/)).toBeNull()
    expect(screen.getByRole('button', { name: /^Reject/ })).toBeTruthy()
  })

  it('a document that says needs_verification true shows Verify, with no type list requested', async () => {
    const fn = stubFetch(
      reviewRoutes(employeeUser, makeDoc({ ...noCheckDoc(), needs_verification: true }), { 'GET /api/v1/documents/90/ocr': { ...ocr, fields: [] } }),
    )
    renderApp('/documents/90')
    expect(await screen.findByRole('button', { name: 'Verify document' })).toBeTruthy()
    expect(screen.queryByText(/does not need checking/)).toBeNull()
    expect(fn.mock.calls.some(([u]) => String(u).includes('document-types'))).toBe(false)
  })

  it('shows the note and no Verify when the document says false', async () => {
    const fn = stubFetch(reviewRoutes(employeeUser, noCheckDoc()))
    renderApp('/documents/90')
    expect(await screen.findByText(/does not need checking/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Verify document' })).toBeNull()
    expect(fn.mock.calls.some(([u]) => String(u).includes('document-types'))).toBe(false)
  })
})
