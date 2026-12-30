import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { customer, customerSummary, makeChecklist, makeJob, noFees, page } from '../test/fixtures'
import { emptyDashboard, emptyQueue, employeeUser, jsonResponse, previewPicture, renderApp, stubFetch, stubViewport } from '../test/utils'

const user = userEvent.setup()
beforeEach(() => sessionStorage.clear())
afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

const paper = {
  id: 90,
  customer_id: 7,
  needs_verification: true,
  document_type: { id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive' },
  filename: 'aadhaar.pdf',
  content_type: 'application/pdf',
  size_bytes: 1000,
  status: 'verified',
  current_version: 1,
  page_count: 1,
  uploaded_by: { id: 2, name: 'Ravi Employee' },
  reusable: true,
  versions: [
    { version: 1, original_filename: 'aadhaar.pdf', content_type: 'application/pdf', size_bytes: 1000, sha256: 'x', page_count: 1, change_reason: null, uploaded_by: null, uploaded_at: '2026-11-28T05:00:00Z' },
  ],
  job_ids: [21, 22],
  verified_at: '2026-11-28T06:00:00Z',
  verified_by: { id: 2, name: 'Ravi Employee' },
  rejection_reason: null,
  reuse_block_reason: null,
  archived_at: null,
  archive_reason: null,
  created_at: '2026-11-28T05:00:00Z',
}
const reading = {
  document_id: 90, document_version: 1, document_status: 'verified', ocr_status: 'completed', provider: 'fake',
  failure_reason: null, fields: [], raw_text: null, reviewed_by: null, reviewed_at: null,
}
const routes = {
  'GET /api/v1/auth/me': employeeUser,
  'GET /api/v1/dashboard': emptyDashboard,
  'GET /api/v1/work-queue': emptyQueue,
  'GET /api/v1/customers': page([customerSummary]),
  'GET /api/v1/customers/7': customer,
  'GET /api/v1/customers/7/documents': [],
  'GET /api/v1/customers/7/photo': jsonResponse(404, { detail: 'No picture' }),
  'GET /api/v1/jobs': page([]),
  'GET /api/v1/jobs/21': makeJob(),
  'GET /api/v1/jobs/21/checklist': makeChecklist('verified'),
  'GET /api/v1/jobs/21/fees': noFees,
  'GET /api/v1/jobs/21/status-history': [],
  'GET /api/v1/jobs/21/updates': [],
  'GET /api/v1/jobs/21/payments': { items: [], summary: { fees_total: '1000.00', paid: '400.00', balance: '600.00', state: 'partial' } },
  'GET /api/v1/vehicles': page([]),
  'GET /api/v1/review-queue': page([
    {
      document_id: 90, filename: 'aadhaar.pdf', status: 'needs_review', current_version: 1, document_type: paper.document_type,
      customer: { id: 7, name: 'Ravi Kumar', phone: '9876543210' },
      jobs: [{ id: 21, job_number: 'J-0021', title: 'RC renewal', status: 'pending' }],
      review_kind: 'ocr_check', flagged_fields: 2, waiting_since: '2026-11-28T05:00:00Z',
    },
  ]),
  'GET /api/v1/documents/90': paper,
  'GET /api/v1/documents/90/ocr': reading,
  'GET /api/v1/documents/90/preview': previewPicture,
  'GET /api/v1/documents/90/vehicle-intake': jsonResponse(404, { detail: 'No reading' }),
  'POST /api/v1/auth/logout': jsonResponse(200, {}),
}
const main = () => within(screen.getByRole('main'))
const backLink = () => main().getByRole('link', { name: /^Back/ })
const documentShown = () => screen.findByRole('heading', { name: /^Aadhaar card version 1/ })

describe("the app's frame", () => {
  it.each([
    ['a computer', false],
    ['a phone', true],
  ])('has no Back on %s, which has its own', async (_, phone) => {
    stubViewport(phone)
    stubFetch(routes)
    const { router } = renderApp('/')
    await user.click(within(await screen.findByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Customers' }))
    await user.click(await screen.findByRole('link', { name: 'Ravi Kumar' }))
    await screen.findByRole('heading', { name: 'Ravi Kumar' })
    expect(screen.queryByRole('button', { name: /^Back/ })).toBeNull()
    // The browser's or the phone's own Back works.
    await act(() => router.navigate(-1))
    await waitFor(() => expect(router.state.location.pathname).toBe('/customers'))
  })
})

describe('the link at the top of a document', () => {
  it('returns to the job it was opened from, at the same place', async () => {
    stubFetch(routes)
    const { router } = renderApp('/jobs/21?from=list')
    const view = await screen.findByRole('link', { name: /^View\s?aadhaar\.pdf$/ })
    document.documentElement.scrollTop = 420
    window.dispatchEvent(new Event('scroll'))
    await user.click(view)
    await documentShown()
    expect(backLink().textContent).toBe('Back to the job')
    expect(backLink().getAttribute('href')).toBe('/jobs/21')
    await user.click(backLink())
    await screen.findByRole('link', { name: /^View\s?aadhaar\.pdf$/ })
    expect(router.state.location.pathname + router.state.location.search).toBe('/jobs/21?from=list')
    expect(document.documentElement.scrollTop).toBe(420)
  })

  it('returns to the list of documents when it was opened there, with its filter', async () => {
    stubFetch(routes)
    const { router } = renderApp('/documents?job_id=21')
    await user.click(await screen.findByRole('link', { name: /Aadhaar card/ }))
    await documentShown()
    expect(backLink().textContent).toBe('Back to Documents')
    await user.click(backLink())
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents'))
    expect(router.state.location.search).toBe('?job_id=21')
  })

  it('goes to the list of documents when the document was opened directly', async () => {
    stubFetch(routes)
    const { router } = renderApp('/documents/90')
    await documentShown()
    expect(backLink().textContent).toBe('Back to Documents')
    await user.click(backLink())
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents'))
  })

  it('is there too when the document cannot be opened', async () => {
    stubFetch({ ...routes, 'GET /api/v1/documents/90': jsonResponse(403, { detail: 'No' }) })
    const { router } = renderApp('/jobs/21')
    await user.click(await screen.findByRole('link', { name: /^View\s?aadhaar\.pdf$/ }))
    await screen.findByText("You don't have access to this document.")
    await user.click(backLink())
    await waitFor(() => expect(router.state.location.pathname).toBe('/jobs/21'))
  })

  it('leaves opening in another tab to the browser', async () => {
    stubFetch(routes)
    const { router } = renderApp('/jobs/21')
    await user.click(await screen.findByRole('link', { name: /^View\s?aadhaar\.pdf$/ }))
    await documentShown()
    const link = backLink()
    const click = createEvent.click(link, { metaKey: true })
    let left = false
    // jsdom cannot open a tab: note that the app left the click alone, then stop it.
    window.addEventListener('click', (e) => { left = !e.defaultPrevented; e.preventDefault() }, { once: true })
    fireEvent(link, click)
    expect(left).toBe(true)
    expect(router.state.location.pathname).toBe('/documents/90')
  })
})

describe('the pages that were visited', () => {
  it('are forgotten when the person signs out', async () => {
    stubFetch(routes)
    renderApp('/customers')
    await screen.findByRole('link', { name: 'Ravi Kumar' })
    await waitFor(() => expect(sessionStorage.getItem('csc-back-trail')).toContain('/customers'))
    await user.click(screen.getByRole('button', { name: /Ravi Employee/ }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByRole('button', { name: 'Sign in' })
    expect(sessionStorage.getItem('csc-back-trail')).toBeNull()
  })

  it('open at their top; going back returns to the place on the page before', async () => {
    stubFetch(routes)
    const { router } = renderApp('/customers')
    const link = await screen.findByRole('link', { name: 'Ravi Kumar' })
    document.documentElement.scrollTop = 420
    window.dispatchEvent(new Event('scroll'))
    await user.click(link)
    await screen.findByRole('heading', { name: 'Ravi Kumar' })
    expect(document.documentElement.scrollTop).toBe(0)
    await act(() => router.navigate(-1))
    await screen.findByRole('link', { name: 'Ravi Kumar' })
    expect(document.documentElement.scrollTop).toBe(420)
  })
})
