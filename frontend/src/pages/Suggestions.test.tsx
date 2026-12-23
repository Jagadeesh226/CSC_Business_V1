import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { category, makeChecklist, makeJob, noFees, page, requirements, service } from '../test/fixtures'

const user = userEvent.setup()
afterEach(() => vi.unstubAllGlobals())

describe('suggestions under notes and remarks', () => {
  it('fits the New job notes to the chosen service', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/services': [service],
      'GET /api/v1/service-categories': [category],
      'GET /api/v1/services/3': { ...service, name: 'New PAN', code: 'IT_NEW_PAN' },
      'GET /api/v1/services/3/document-requirements': requirements,
    })
    renderApp('/jobs/new?service_id=3')
    await user.click(await screen.findByRole('button', { name: 'Customer needs only the e-PAN.' }))
    const notes = screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement
    expect(notes.value).toBe('Customer needs only the e-PAN.')
    expect(document.activeElement).toBe(notes)
    // The second half of a double click does not also choose the phrase that moved up.
    fireEvent.click(within(screen.getByRole('group', { name: 'Suggestions' })).getAllByRole('button')[0], { detail: 2 })
    expect(notes.value).toBe('Customer needs only the e-PAN.')
    // Chosen once, it is not offered again; a second one is added after it.
    expect(screen.queryByRole('button', { name: 'Customer needs only the e-PAN.' })).toBeNull()
    await user.type(notes, ' whatsapp')
    await user.click(screen.getByRole('button', { name: 'Send updates on WhatsApp.' }))
    expect(notes.value).toBe('Customer needs only the e-PAN. Send updates on WhatsApp.')
  })

  it('sends a chosen remark and a chosen cancel reason', async () => {
    const sent: unknown[] = []
    const post = (_u: URL, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)))
      return jsonResponse(200, makeJob())
    }
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/jobs/21': makeJob(),
      'GET /api/v1/jobs/21/checklist': makeChecklist(),
      'GET /api/v1/jobs/21/fees': noFees,
      'GET /api/v1/jobs/21/payments': { items: [], summary: makeJob().payment_summary },
      'GET /api/v1/jobs/21/updates': [],
      'GET /api/v1/jobs/21/status-history': [],
      'GET /api/v1/users': page([adminUser]),
      'POST /api/v1/jobs/21/updates': post,
      'POST /api/v1/jobs/21/cancel': post,
    })
    renderApp('/jobs/21')
    const box = within(await screen.findByRole('form', { name: 'Update' }))
    const more = box.getByRole('button', { name: 'More' })
    expect(box.queryByRole('button', { name: 'Customer informed on WhatsApp.' })).toBeNull()
    await user.click(more)
    expect(box.getByRole('button', { name: 'Customer informed on WhatsApp.' })).toBeTruthy()
    await user.click(box.getByRole('button', { name: 'Waiting for the customer to bring the remaining documents.' }))
    await user.click(box.getByRole('button', { name: 'Follow-up needed' }))
    await waitFor(() => expect(sent[0]).toMatchObject({ outcome: 'follow_up', remark: 'Waiting for the customer to bring the remaining documents.' }))

    await user.click(screen.getByRole('button', { name: 'Cancel job' }))
    const cancel = within(screen.getByRole('form', { name: 'Cancel job' }))
    await user.click(cancel.getByRole('button', { name: 'Customer did not bring the documents.' }))
    await user.click(cancel.getByRole('button', { name: 'Cancel this job' }))
    await waitFor(() => expect(sent[1]).toEqual({ reason: 'Customer did not bring the documents.' }))
  })
})
