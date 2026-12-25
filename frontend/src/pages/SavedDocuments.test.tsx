import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { customer, makeChecklist, makeJob, noFees, page } from '../test/fixtures'
import { readPollConfig } from '../lib/documentRead'

const user = userEvent.setup({ applyAccept: false })
beforeEach(() => {
  readPollConfig.ms = 10
  readPollConfig.limitMs = 1500
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const type = (id: number, code: string, name: string, vehicle_role: string | null = null) => ({ id, code, name, vehicle_role, is_active: true })
const types = [type(1, 'AADHAAR', 'Aadhaar card'), type(17, 'VOTER_ID', 'Voter ID card (EPIC)'), type(11, 'OTHER_DOCUMENT', 'Other document'), type(10, 'SHOT', 'Vehicle status screenshot', 'vehicle_status_screenshot')]

describe('the document used to fill in a new customer', () => {
  const open = async (read: Record<string, unknown> | null) => {
    let sent: Record<string, unknown> | undefined
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([]),
      'GET /api/v1/document-types': types,
      'POST /api/v1/document-reads': jsonResponse(202, { id: 5, status: 'pending' }),
      'GET /api/v1/document-reads/5': read === null ? jsonResponse(500, { detail: 'Server error' }) : { id: 5, status: 'done', document_type: 'other', document_type_id: 11, fields: {}, ...read },
      'POST /api/v1/customers': (_u: URL, init: RequestInit) => {
        sent = JSON.parse(String(init.body)) as Record<string, unknown>
        return jsonResponse(201, { customer, possible_duplicates: [] })
      },
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/jobs': page([]),
    })
    renderApp('/customers')
    await user.click(await screen.findByRole('button', { name: 'New customer' }))
    expect(screen.queryByLabelText('Save this document as')).toBeNull()
    await user.type(screen.getByLabelText('Name'), 'Jagu Fakename')
    await user.upload(screen.getByLabelText('Choose the document file'), new File(['x'], 'card.png', { type: 'image/png' }))
    await user.click(await screen.findByRole('button', { name: 'Read the document' }))
    const box = (await screen.findByRole('combobox', { name: 'Save this document as' })) as HTMLInputElement
    await waitFor(() => expect(box.disabled).toBe(false))
    const names = () => within(screen.getByRole('listbox', { name: 'Documents', hidden: true })).queryAllByRole('option').map((o) => o.textContent)
    const choose = async (typed: string, name: string) => {
      await user.click(box)
      if (typed) await user.keyboard(typed)
      await user.click(screen.getByRole('option', { name }))
    }
    return { box, names, choose, save: async () => {
      await user.click(screen.getByRole('button', { name: 'Save customer' }))
      await waitFor(() => expect(sent).toBeTruthy())
      return sent
    } }
  }

  it('is saved as what was recognised, without naming a type', async () => {
    const { box, save } = await open({ document_type: 'aadhaar', document_type_id: 1 })
    expect(box.value).toBe('Aadhaar card')
    const sent = await save()
    expect(sent).toMatchObject({ document_read_id: 5 })
    expect(sent).not.toHaveProperty('document_type_id')
  })

  it('can be named by the person when it was not recognised', async () => {
    const { box, names, save } = await open({})
    expect(box.value).toBe('Other document')
    await user.click(box)
    // Opened, it shows them all; a screenshot belongs to a vehicle.
    expect(names()).toEqual(['Aadhaar card', 'Voter ID card (EPIC)', 'Other document'])
    // Typing searches. Enter picks, and does not send the form.
    await user.keyboard('vote')
    expect(names()).toEqual(['Voter ID card (EPIC)'])
    await user.keyboard('{Enter}')
    expect(box.value).toBe('Voter ID card (EPIC)')
    expect(names()).toEqual([])
    expect(await save()).toMatchObject({ document_read_id: 5, document_type_id: 17 })
  })

  it('asks what it is when the reading takes too long', async () => {
    readPollConfig.limitMs = 30
    const { box, choose, save } = await open({ status: 'pending' })
    expect([box.value, box.placeholder]).toEqual(['', 'Search or choose the document'])
    expect(screen.getByText(/Choose what it is, so that jobs/)).toBeTruthy()
    await choose('aadhar', 'Aadhaar card')
    expect(screen.queryByText(/Choose what it is, so that jobs/)).toBeNull()
    expect(await save()).toMatchObject({ document_read_id: 5, document_type_id: 1 })
  })

  it('is kept when the result could not be fetched', async () => {
    const { choose, save } = await open(null)
    await choose('', 'Aadhaar card')
    expect(await save()).toMatchObject({ document_read_id: 5, document_type_id: 1 })
  }, 10000)

  it('is kept when it could not be read', async () => {
    const { choose, save } = await open({ status: 'failed' })
    expect(screen.getByText(/The picture will still be saved with this customer/)).toBeTruthy()
    await choose('card', 'Aadhaar card')
    expect(await save()).toMatchObject({ document_read_id: 5, document_type_id: 1 })
  })

  it('keeps what was chosen when a search finds nothing or is left with Escape', async () => {
    const { box, names, save } = await open({ document_type: 'aadhaar', document_type_id: 1 })
    await user.click(box)
    await user.keyboard('zebra')
    expect(names()).toEqual([])
    expect(screen.getAllByText('No document matches "zebra".')).toHaveLength(2) // shown, and read out
    await user.keyboard('{Enter}{Escape}')
    expect(box.value).toBe('Aadhaar card')
    expect(await save()).not.toHaveProperty('document_type_id')
  })
})

describe('a saved document on a job', () => {
  const withDoc = (from_customer: boolean) => {
    const list = makeChecklist('needs_review')
    return { ...list, items: list.items.map((i) => ({ ...i, documents: i.documents.map((d) => ({ ...d, from_customer, can_remove: from_customer })) })) }
  }
  const open = async (list: object, calls: string[] = []) => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/jobs/21': makeJob(),
      'GET /api/v1/jobs/21/checklist': list,
      'GET /api/v1/customers/7/documents': [],
      'GET /api/v1/jobs/21/fees': noFees,
      'GET /api/v1/jobs/21/payments': { items: [], summary: makeJob().payment_summary },
      'GET /api/v1/jobs/21/updates': [],
      'GET /api/v1/jobs/21/status-history': [],
      'DELETE /api/v1/jobs/21/checklist/31/documents/90': (u: URL) => {
        calls.push(u.pathname)
        return jsonResponse(200, makeChecklist())
      },
    })
    renderApp('/jobs/21')
    await screen.findByText(/aadhaar\.pdf/, { selector: 'span:not(.visually-hidden)' })
  }

  it('says where it came from, still asks for a review, and can be swapped after a confirmation', async () => {
    const calls: string[] = []
    await open(withDoc(true), calls)
    expect(screen.getByText(/From the customer's saved documents/)).toBeTruthy()
    expect(screen.getByRole('link', { name: /^Review/ })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /^Use a different one/ }))
    await user.click(screen.getByRole('button', { name: 'Keep it' }))
    expect(calls).toEqual([])
    await user.click(screen.getByRole('button', { name: /^Use a different one/ }))
    await user.click(screen.getByRole('button', { name: 'Yes, take it off' }))
    await waitFor(() => expect(calls).toHaveLength(1))
  })

  it('has no such button for a file uploaded for the job', async () => {
    await open(withDoc(false))
    expect(screen.queryByText(/saved documents/)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Use a different one/ })).toBeNull()
  })
})
