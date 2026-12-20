import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeChecklist, makeJob, page } from '../test/fixtures'
import { SIGNATURES, UNREADABLE, fileOf, headOf, stubPictureDecoding, stubSlowDecoding, stubUndecodable } from '../test/pictures'
import { act, fireEvent } from '@testing-library/react'
import { UPLOAD_HINT } from '../lib/files'

const user = userEvent.setup({ applyAccept: false })
beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
  sessionStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

const photoType = { id: 15, code: 'photo', name: 'Passport-size photo', sensitivity: 'normal' }
const aadhaarType = { id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive' }

function doc(id: number, over: Record<string, unknown> = {}) {
  return {
    id,
    customer_id: 7,
    document_type: photoType,
    filename: `photo-${id}.jpg`,
    status: 'uploaded',
    created_at: '2026-10-01T05:00:00Z',
    verified_at: null,
    archived_at: null,
    // the backend sends reusable true for a live no-check photo; false once archived/rejected/blocked
    reusable: true,
    // false: no job using it needs it checked, so a no-check item may reuse it
    needs_verification: false,
    reuse_block_reason: null,
    job_ids: [],
    ...over,
  }
}

function checklist() {
  const base = makeChecklist().items[0]
  return {
    ...makeChecklist(),
    items: [
      { ...base, id: 31 },
      {
        ...base,
        id: 32,
        document_type_id: 15,
        document_type_code: 'photo',
        document_type_name: 'Passport-size photo',
        sensitivity: 'normal',
        needs_verification: false,
        state: 'missing',
        documents: [],
      },
    ],
  }
}

function routes(docs: unknown[], extra: Record<string, unknown> = {}, job = makeJob()) {
  return {
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/jobs/21': job,
    'GET /api/v1/jobs/21/checklist': checklist(),
    'GET /api/v1/customers/7/documents': docs,
    'GET /api/v1/jobs/21/fees': { items: [], totals: { service: '0.00', third_party: '0.00', department: '0.00', total: '0.00' } },
    'GET /api/v1/jobs/21/status-history': [],
    'GET /api/v1/jobs/21/updates': [],
    'GET /api/v1/users': page([employeeUser, adminUser]),
    'GET /api/v1/jobs/21/payments': { items: [], summary: { fees_total: '0.00', paid: '0.00', balance: '0.00', state: 'no_fees' } },
    ...extra,
  }
}

describe('reuse an earlier document', () => {
  it('uses the "earlier" label for a no-check type and lists allowed photos newest first with dates', async () => {
    stubFetch(
      routes([
        doc(60, { created_at: '2026-09-01T05:00:00Z' }),
        doc(61, { status: 'verified', needs_verification: true, created_at: '2026-11-15T05:00:00Z', verified_at: '2026-11-16T05:00:00Z' }),
        doc(62, { status: 'rejected', reusable: false, created_at: '2026-11-20T05:00:00Z' }),
        doc(63, { reusable: false, archived_at: '2026-11-21T05:00:00Z', created_at: '2026-11-21T05:00:00Z' }),
        doc(64, { reusable: false, reuse_block_reason: 'Photo is of someone else', created_at: '2026-11-22T05:00:00Z' }),
        doc(66, { status: 'rejected', created_at: '2026-11-24T05:00:00Z' }),
        doc(67, { archived_at: '2026-11-24T05:00:00Z', created_at: '2026-11-24T05:00:00Z' }),
        doc(69, { needs_verification: true, created_at: '2026-11-26T05:00:00Z' }),
        doc(68, { reusable: false, created_at: '2026-11-25T05:00:00Z' }),
        doc(65, { document_type: aadhaarType, status: 'verified', reusable: true, created_at: '2026-11-23T05:00:00Z' }),
      ]),
    )
    renderApp('/jobs/21')
    const select = await screen.findByLabelText('Reuse an earlier Passport-size photo')
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3))
    const labels = within(select).getAllByRole('option').map((o) => o.textContent)
    expect(labels).toEqual(['Choose a document', 'photo-61.jpg (first uploaded 15-11-2026)', 'photo-60.jpg (first uploaded 01-09-2026)'])
    expect(screen.queryByLabelText('Reuse a verified Passport-size photo')).toBeNull()
  })

  it('selecting an earlier photo calls the link endpoint', async () => {
    let linked: unknown
    stubFetch(
      routes([doc(60)], {
        'POST /api/v1/jobs/21/checklist/32/documents': (_u: URL, init: RequestInit) => {
          linked = JSON.parse(String(init.body))
          return jsonResponse(201, checklist())
        },
      }),
    )
    renderApp('/jobs/21')
    await user.selectOptions(await screen.findByLabelText('Reuse an earlier Passport-size photo'), '60')
    await user.click(screen.getByRole('button', { name: 'Use this document' }))
    await waitFor(() => expect(linked).toEqual({ document_id: 60 }))
  })

  it('shows the refusal message when linking fails', async () => {
    stubFetch(
      routes([doc(60)], {
        'POST /api/v1/jobs/21/checklist/32/documents': jsonResponse(409, { detail: 'This photo cannot be reused.' }),
      }),
    )
    renderApp('/jobs/21')
    await user.selectOptions(await screen.findByLabelText('Reuse an earlier Passport-size photo'), '60')
    await user.click(screen.getByRole('button', { name: 'Use this document' }))
    expect(await screen.findByText('This photo cannot be reused.')).toBeTruthy()
  })

  it('an item that needs checking still lists only verified documents under the old label', async () => {
    const aadhaar = (id: number, status: string) =>
      doc(id, { document_type: aadhaarType, filename: `aadhaar-${id}.pdf`, status, reusable: true, verified_at: '2026-10-05T00:00:00Z' })
    stubFetch(routes([aadhaar(70, 'uploaded'), aadhaar(71, 'verified'), aadhaar(72, 'needs_review')]))
    renderApp('/jobs/21')
    const select = await screen.findByLabelText('Reuse a verified Aadhaar card')
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2))
    expect(within(select).getByText('aadhaar-71.pdf (verified 05-10-2026)')).toBeTruthy()
    expect(screen.queryByLabelText('Reuse an earlier Aadhaar card')).toBeNull()
  })

  it('hides the control on a cancelled job', async () => {
    const job = makeJob({ status: 'cancelled', allowed_next_statuses: [] })
    stubFetch(routes([doc(60)], {}, job))
    renderApp('/jobs/21')
    expect(await screen.findByText('Passport-size photo')).toBeTruthy()
    expect(screen.queryByLabelText(/^Reuse /)).toBeNull()
  })

  describe('upload a different photo', () => {
    function filledChecklist(over: Record<string, unknown> = {}) {
      const c = checklist()
      c.items[1] = {
        ...c.items[1],
        state: 'received',
        documents: [{ id: 80, filename: 'old.jpg', status: 'uploaded', current_version: 1 }],
        ...over,
      } as (typeof c.items)[1]
      // the aadhaar item is filled too, so only the photo could offer an upload
      c.items[0] = { ...c.items[0], state: 'verified', documents: [{ id: 90, filename: 'a.pdf', status: 'verified', current_version: 1 }] } as (typeof c.items)[0]
      return c
    }

    it('shows for a filled no-check item on an open job, posts job and item, and refreshes', async () => {
      let form: FormData | undefined
      let checklistReads = 0
      let docReads = 0
      stubFetch(
        routes([], {
          'GET /api/v1/jobs/21/checklist': () => {
            checklistReads += 1
            return jsonResponse(200, filledChecklist())
          },
          'GET /api/v1/customers/7/documents': () => {
            docReads += 1
            return jsonResponse(200, [])
          },
          'POST /api/v1/customers/7/documents': (_u: URL, init: RequestInit) => {
            form = init.body as FormData
            return jsonResponse(201, doc(81))
          },
        }),
      )
      renderApp('/jobs/21')
      const input = await screen.findByLabelText('Upload a different Passport-size photo')
      expect(screen.getByText(/Other jobs that use the current photo keep it\./)).toBeTruthy()
      // the checked, filled item has no upload control
      expect(screen.queryByLabelText('Upload Aadhaar card')).toBeNull()
      expect(screen.queryByLabelText('Upload a different Aadhaar card')).toBeNull()
      const beforeChecklist = checklistReads
      const beforeDocs = docReads
      await user.upload(input, new File(['x'], 'new.jpg', { type: 'image/jpeg' }))
      await user.click(await screen.findByRole('button', { name: 'Upload' }))
      await waitFor(() => expect(form).toBeDefined())
      expect(form?.get('job_id')).toBe('21')
      expect(form?.get('checklist_item_id')).toBe('32')
      expect(form?.get('document_type_id')).toBe('15')
      await waitFor(() => expect(checklistReads).toBeGreaterThan(beforeChecklist))
      await waitFor(() => expect(docReads).toBeGreaterThan(beforeDocs))
    })

    it('shows the backend error when the upload is refused', async () => {
      stubFetch(
        routes([], {
          'GET /api/v1/jobs/21/checklist': filledChecklist(),
          'POST /api/v1/customers/7/documents': jsonResponse(409, { detail: 'This job is closed.' }),
        }),
      )
      renderApp('/jobs/21')
      await user.upload(await screen.findByLabelText('Upload a different Passport-size photo'), new File(['x'], 'new.jpg', { type: 'image/jpeg' }))
      await user.click(await screen.findByRole('button', { name: 'Upload' }))
      expect(await screen.findByText('This job is closed.')).toBeTruthy()
    })

    it('is hidden on a cancelled job', async () => {
      stubFetch(routes([], { 'GET /api/v1/jobs/21/checklist': filledChecklist() }, makeJob({ status: 'cancelled', allowed_next_statuses: [] })))
      renderApp('/jobs/21')
      expect((await screen.findAllByText(/old\.jpg/)).length).toBeGreaterThan(0)
      expect(screen.queryByLabelText(/^Upload/)).toBeNull()
    })

    it('is hidden for an employee on a closed job', async () => {
      const closed = makeJob({ status: 'completed', allowed_next_statuses: [] })
      stubFetch(routes([], { 'GET /api/v1/jobs/21/checklist': filledChecklist() }, closed))
      renderApp('/jobs/21')
      expect((await screen.findAllByText(/old\.jpg/)).length).toBeGreaterThan(0)
      expect(screen.queryByLabelText(/^Upload/)).toBeNull()
    })

    it('is shown to an admin on a closed job', async () => {
      const closed = makeJob({ status: 'completed', allowed_next_statuses: [] })
      stubFetch(routes([], { 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/jobs/21/checklist': filledChecklist() }, closed))
      renderApp('/jobs/21')
      expect(await screen.findByLabelText('Upload a different Passport-size photo')).toBeTruthy()
    })

    it('is not offered for a filled item of a type that needs checking', async () => {
      const c = filledChecklist({ needs_verification: true, document_type_name: 'Passport-size photo' })
      stubFetch(routes([], { 'GET /api/v1/jobs/21/checklist': c }))
      renderApp('/jobs/21')
      expect((await screen.findAllByText(/old\.jpg/)).length).toBeGreaterThan(0)
      expect(screen.queryByLabelText(/^Upload/)).toBeNull()
    })
  })
})

describe('checklist upload of a gallery or WhatsApp picture', () => {
  const restores: (() => void)[] = []
  afterEach(() => restores.splice(0).forEach((r) => r()))
  const sentFiles = () => {
    const sent: File[] = []
    stubFetch(
      routes([], {
        'POST /api/v1/customers/7/documents': (_u: URL, init: RequestInit) => {
          sent.push((init.body as FormData).get('file') as File)
          return jsonResponse(201, doc(81))
        },
      }),
    )
    return sent
  }

  it('offers every photo and PDF, renames a JPEG with no extension and turns a WebP into JPEG', async () => {
    restores.push(stubPictureDecoding().restore)
    const sent = sentFiles()
    renderApp('/jobs/21')
    const input = (await screen.findByLabelText('Upload Passport-size photo')) as HTMLInputElement
    expect(input.accept).toBe('image/*,application/pdf,.pdf,.png,.jpg,.jpeg,.webp')
    await user.upload(input, fileOf('jpeg', 'IMG-WA0011', ''))
    await user.click(await screen.findByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect([sent[0].name, sent[0].type]).toEqual(['IMG-WA0011.jpg', 'image/jpeg'])
    expect(await headOf(sent[0])).toEqual([...SIGNATURES.jpeg])
    await user.upload(await screen.findByLabelText('Upload Passport-size photo'), fileOf('webp', 'IMG-WA0012.webp', 'image/webp'))
    await user.click(await screen.findByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect([sent[1].name, sent[1].type]).toEqual(['IMG-WA0012.jpg', 'image/jpeg'])
  })

  it('shows "Getting the picture ready" at once, keeps the pick in the pages tray, and one Upload sends one file', async () => {
    const slow = stubSlowDecoding()
    restores.push(slow.restore)
    const sent = sentFiles()
    renderApp('/jobs/21')
    const input = await screen.findByLabelText('Upload Passport-size photo')
    expect(screen.getAllByText(UPLOAD_HINT).length).toBeGreaterThan(0)
    fireEvent.change(input, { target: { files: [fileOf('webp', 'face.webp', 'image/webp')] } })
    expect(await screen.findByText('Getting the picture ready...')).toBeTruthy()
    // The row's picker is locked while the picture is prepared, so one pick makes one page.
    expect((input as HTMLInputElement).disabled).toBe(true)
    await act(async () => slow.finish())
    const upload = await screen.findByRole('button', { name: 'Upload' })
    expect(sent).toHaveLength(0)
    await user.click(upload)
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].name).toBe('face.jpg')
  })

  it('says the picture cannot be read, and sends nothing', async () => {
    stubUndecodable()
    const sent = sentFiles()
    renderApp('/jobs/21')
    await user.upload(await screen.findByLabelText('Upload Passport-size photo'), fileOf('heic', 'IMG_9.HEIC', 'image/heic'))
    expect(await screen.findByText(UNREADABLE)).toBeTruthy()
    expect(sent).toHaveLength(0)
  })
})
