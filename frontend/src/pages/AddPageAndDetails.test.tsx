import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { customer, makeChecklist, makeJob, noFees, page } from '../test/fixtures'
import { fileOf, stubPictureDecoding } from '../test/pictures'
import { employeeUser, jsonResponse, previewPicture, renderApp, stubFetch } from '../test/utils'

// The back of a card forgotten at first, and the details it brings to the customer.
const user = userEvent.setup({ applyAccept: false })
let restore = () => {}
beforeEach(() => {
  sessionStorage.clear()
  restore = stubPictureDecoding().restore
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  restore()
})

const version = (n: number, filename = 'front.jpg') => ({ version: n, original_filename: filename, content_type: 'image/jpeg', size_bytes: 10, sha256: 'x', page_count: n, change_reason: null, uploaded_by: null, uploaded_at: '2026-12-26T05:00:00Z' })
const makeDoc = (over: Record<string, unknown> = {}) => ({
  id: 90, customer_id: 7, needs_verification: true,
  document_type: { id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive' },
  filename: 'front.jpg', content_type: 'image/jpeg', size_bytes: 10, page_count: 1, current_version: 1, status: 'needs_review',
  rejection_reason: null, uploaded_by: { id: 2, name: 'Ravi Employee' }, created_at: '2026-12-26T05:00:00Z', verified_by: null, verified_at: null,
  archived_at: null, archive_reason: null, reusable: false, reuse_block_reason: null, job_ids: [21], versions: [version(1)],
  ...over,
})
const field = (key: string, label: string, value: string | null, extra: object = {}) => ({ key, label, sensitive: false, value, masked: false, confidence: 0.97, flag: 'ok', reviewed_value: null, ...extra })
const makeOcr = (fields: object[], over: object = {}) => ({
  document_id: 90, document_version: 1, document_status: 'needs_review', ocr_status: 'completed', provider: 'fake', failure_reason: null, fields, raw_text: null, reviewed_by: null, reviewed_at: null, ...over,
})
const bare = { ...customer, address: null, date_of_birth: null }

function setup({ doc = makeDoc(), ocr = makeOcr([]), who = bare, extra = {} }: { doc?: object; ocr?: object; who?: object; extra?: Record<string, unknown> } = {}) {
  const reviews: { apply_to_customer: object[] }[] = []
  const pages: FormData[] = []
  const saved: object[] = []
  let shown: object = who
  let current: object = doc
  stubFetch({
    'GET /api/v1/documents/90/preview': previewPicture,
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/documents/90': () => jsonResponse(200, current),
    'GET /api/v1/documents/90/ocr': () => jsonResponse(200, pages.length ? { ...ocr, document_version: 2, document_status: 'processing', ocr_status: 'queued', fields: [] } : ocr),
    'GET /api/v1/documents/90/vehicle-intake': jsonResponse(404, { detail: 'No reading' }),
    'GET /api/v1/customers/7': () => jsonResponse(200, shown),
    'PATCH /api/v1/customers/7': (_u: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as object
      saved.push(body)
      shown = { ...shown, ...body }
      return jsonResponse(200, shown)
    },
    'POST /api/v1/documents/90/ocr/review': (_u: URL, init: RequestInit) => {
      reviews.push(JSON.parse(String(init.body)))
      return jsonResponse(200, { document: makeDoc({ status: 'verified' }), ocr, customer_fields_updated: ['address'] })
    },
    'POST /api/v1/documents/90/pages': (_u: URL, init: RequestInit) => {
      pages.push(init.body as FormData)
      current = makeDoc({ status: 'processing', current_version: 2, page_count: 2, versions: [version(1), version(2)] })
      return jsonResponse(201, current)
    },
    'GET /api/v1/jobs/21': makeJob(),
    'GET /api/v1/jobs/21/checklist': () => jsonResponse(200, makeChecklist('needs_review')),
    'GET /api/v1/jobs/21/fees': noFees,
    'GET /api/v1/jobs': page([]),
    'GET /api/v1/customers/7/documents': [],
    ...extra,
  })
  return { reviews, pages, saved }
}
const addPage = async (scope: HTMLElement = document.body) => {
  await user.upload(await within(scope).findByLabelText(/^Choose another page for/), fileOf('jpeg', 'back.jpg', 'image/jpeg'))
  expect(await screen.findByText('New page')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Add to this document' }))
}

describe('another page for a document already uploaded', () => {
  it('from the created job: the page goes into the same document, for the version on screen', async () => {
    const { pages } = setup()
    renderApp('/jobs/new?job=21')
    expect(await screen.findByRole('heading', { name: 'Job J-0021 created' })).toBeTruthy()
    expect(await screen.findByRole('button', { name: /^Add another page to / })).toBeTruthy()
    await addPage()
    expect(await screen.findByText('Page added.')).toBeTruthy()
    expect((pages[0].get('file') as File).name).toBe('back.jpg')
    expect(pages[0].get('document_version')).toBe('1')
  })

  it('from the review page: the document is read again, and the old values are gone from the screen', async () => {
    const { pages } = setup({ ocr: makeOcr([field('name', 'Name', 'Ravi Kumar')]) })
    renderApp('/documents/90')
    await screen.findByLabelText('Name')
    await addPage()
    await waitFor(() => expect(pages).toHaveLength(1))
    expect((await screen.findAllByText(/reading/i)).length).toBeGreaterThan(0)
  })

  it('keeps the picture and says why when the page is refused', async () => {
    setup({ extra: { 'POST /api/v1/documents/90/pages': jsonResponse(422, { detail: 'A document can have at most 20 pages.' }) } })
    renderApp('/documents/90')
    await addPage()
    expect(await screen.findByText('A document can have at most 20 pages.')).toBeTruthy()
    expect(screen.getByText('New page')).toBeTruthy()
  })

  it('is not offered for a photo, or for an archived document', async () => {
    setup({ doc: makeDoc({ document_type: { id: 12, code: 'PHOTO', name: 'Photo', sensitivity: 'normal' } }) })
    const { unmount } = renderApp('/documents/90')
    await screen.findByRole('heading', { name: /^Photo/ })
    await screen.findByRole('img', { name: /Preview of/ })
    expect(screen.queryByRole('button', { name: /^Add another page/ })).toBeNull()
    unmount()
    setup({ doc: makeDoc({ archived_at: '2026-12-26T06:00:00Z' }) })
    renderApp('/documents/90')
    await screen.findByRole('heading', { name: /^Aadhaar card/ })
    expect(screen.queryByRole('button', { name: /^Add another page/ })).toBeNull()
  })
})

describe('details the customer does not have', () => {
  const back = makeOcr([field('address', 'Address', '12, MG Road, Panaji')])

  it('the back of a card fills the empty address without anything being ticked by hand', async () => {
    const { reviews } = setup({ ocr: back })
    renderApp('/documents/90')
    const box = (await screen.findByLabelText(/Update customer's address/)) as HTMLInputElement
    await waitFor(() => expect(box.checked).toBe(true))
    document.documentElement.scrollTop = 900
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    await screen.findByText(/customer's address was updated/)
    expect(reviews[0].apply_to_customer).toEqual([{ customer_field: 'address', ocr_field: 'address', only_if_empty: true }])
    // the page goes to its top, where the message is and the one way back: no second one appears under the message
    expect(document.documentElement.scrollTop).toBe(0)
    expect(document.activeElement?.textContent).toMatch(/customer's address was updated/)
    const main = within(screen.getByRole('main'))
    expect(main.getAllByText(/^Back to/).map((e) => e.tagName)).toEqual(['A'])
    expect(main.queryByRole('button', { name: /^Back/ })).toBeNull()
  })

  it('never says a detail is missing in the moment after it was saved', async () => {
    const seen: boolean[] = []
    const watch = new MutationObserver(() => seen.push(document.body.textContent?.includes('Not on the customer yet') ?? false))
    let verified = false
    setup({
      extra: {
        'GET /api/v1/documents/90/ocr': () => jsonResponse(200, makeOcr([field('address', 'Address', '12, MG Road, Panaji', { reviewed_value: verified ? '12, MG Road, Panaji' : null })])),
        'GET /api/v1/customers/7': async () => {
          if (verified) await new Promise((r) => setTimeout(r, 60)) // the slowest answer of all
          return jsonResponse(200, verified ? { ...bare, address: '12, MG Road, Panaji' } : bare)
        },
        'GET /api/v1/documents/90': () => jsonResponse(200, makeDoc(verified ? { status: 'verified' } : {})),
        'POST /api/v1/documents/90/ocr/review': () => {
          verified = true
          return jsonResponse(200, { document: makeDoc({ status: 'verified' }), ocr: makeOcr([]), customer_fields_updated: ['address'] })
        },
      },
    })
    renderApp('/documents/90')
    const box = (await screen.findByLabelText(/Update customer's address/)) as HTMLInputElement
    await waitFor(() => expect(box.checked).toBe(true))
    watch.observe(document.body, { subtree: true, childList: true, characterData: true })
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    await screen.findByText(/customer's address was updated/)
    watch.disconnect()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen).not.toContain(true)
  })

  it('an unticked detail stays unticked, and one the customer has is never ticked by itself', async () => {
    const { reviews } = setup({ ocr: makeOcr([field('address', 'Address', '12, MG Road, Panaji'), field('name', 'Name', 'Ravi Kumar'), field('email', 'Email', 'new@example.com')]) })
    renderApp('/documents/90')
    const box = (await screen.findByLabelText(/Update customer's address/)) as HTMLInputElement
    await waitFor(() => expect(box.checked).toBe(true))
    expect((screen.getByLabelText(/Update customer's email/) as HTMLInputElement).checked).toBe(false)
    await user.click(box)
    await user.click(screen.getByRole('button', { name: 'Verify document' }))
    await screen.findByText(/Document verified/)
    expect(reviews[0].apply_to_customer).toEqual([])
  })

  it('another person\u2019s card fills nothing', async () => {
    setup({ ocr: makeOcr([field('name', 'Name', 'Meena Shet'), field('address', 'Address', '4, Church Road, Margao')]) })
    renderApp('/documents/90')
    expect(await screen.findByText(/name on this document is not this customer/)).toBeTruthy()
    expect((screen.getByLabelText(/Update customer's address/) as HTMLInputElement).checked).toBe(false)
  })

  it('a date of birth is offered only when the document has one', async () => {
    setup({ ocr: makeOcr([field('date_of_birth', 'Date of birth', '1991-08-14')]) })
    const { unmount } = renderApp('/documents/90')
    const box = (await screen.findByLabelText(/Update customer's date of birth/)) as HTMLInputElement
    await waitFor(() => expect(box.checked).toBe(true))
    unmount()
    setup({ ocr: back })
    renderApp('/documents/90')
    await screen.findByLabelText(/Update customer's address/)
    expect(screen.queryByLabelText(/Update customer's date of birth/)).toBeNull()
  })

  it('a document verified before: its missing address is saved to the customer with one press', async () => {
    const { saved } = setup({
      doc: makeDoc({ status: 'verified', verified_by: { id: 2, name: 'Ravi Employee' }, verified_at: '2026-12-26T06:00:00Z' }),
      ocr: makeOcr([field('address', 'Address', '12 MG Rod', { reviewed_value: '12, MG Road, Panaji' }), field('email', 'Email', 'x@example.com', { reviewed_value: 'x@example.com' })], { document_status: 'verified' }),
    })
    renderApp('/documents/90')
    const box = await screen.findByRole('region', { name: 'Not on the customer yet' })
    expect(within(box).getByText('12, MG Road, Panaji')).toBeTruthy()
    await user.click(within(box).getByRole('button', { name: 'Save to the customer' }))
    expect(await screen.findByText('Saved to Ravi Kumar.')).toBeTruthy()
    expect(saved).toEqual([{ address: '12, MG Road, Panaji' }]) // the email they have is untouched
  })
})
