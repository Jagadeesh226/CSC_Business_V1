import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeChecklist, makeJob, page } from '../test/fixtures'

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
    reusable: false,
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
        doc(61, { status: 'verified', created_at: '2026-11-15T05:00:00Z', verified_at: '2026-11-16T05:00:00Z' }),
        doc(62, { status: 'rejected', created_at: '2026-11-20T05:00:00Z' }),
        doc(63, { archived_at: '2026-11-21T05:00:00Z', created_at: '2026-11-21T05:00:00Z' }),
        doc(64, { reuse_block_reason: 'Photo is of someone else', created_at: '2026-11-22T05:00:00Z' }),
        doc(65, { document_type: aadhaarType, status: 'verified', reusable: true, created_at: '2026-11-23T05:00:00Z' }),
      ]),
    )
    renderApp('/jobs/21')
    const select = await screen.findByLabelText('Reuse an earlier Passport-size photo')
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3))
    const labels = within(select).getAllByRole('option').map((o) => o.textContent)
    expect(labels).toEqual(['Choose a document', 'photo-61.jpg (uploaded 15-11-2026)', 'photo-60.jpg (uploaded 01-09-2026)'])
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
})
