import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { category, makeChecklist, makeJob, noFees, page, requirements, service } from '../test/fixtures'

const user = userEvent.setup()
afterEach(() => vi.unstubAllGlobals())

/** The grey words of the only box that offers some. */
const offer = () => document.querySelector('.suggest-rest')?.textContent ?? undefined

describe('suggestions inside notes and remarks', () => {
  const newJob = async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/services': [service],
      'GET /api/v1/service-categories': [category],
      'GET /api/v1/services/3': { ...service, name: 'New PAN', code: 'IT_NEW_PAN' },
      'GET /api/v1/services/3/document-requirements': requirements,
    })
    renderApp('/jobs/new?service_id=3')
    const notes = (await screen.findByLabelText('Notes (optional)')) as HTMLTextAreaElement
    await screen.findByText('Name to be printed exactly as in Aadhaar.')
    return notes
  }

  it('fits the New job notes to the chosen service; Tab fills one in, and the next Tab leaves', async () => {
    const notes = await newJob()
    // The grey words are only an offer.
    expect(notes.value).toBe('')
    await user.click(notes)
    await user.tab()
    expect(notes.value).toBe('Name to be printed exactly as in Aadhaar.')
    expect(document.activeElement).toBe(notes)
    expect(offer()).toBeUndefined()
    await user.tab()
    expect(notes.value).toBe('Name to be printed exactly as in Aadhaar.')
    expect(document.activeElement).not.toBe(notes)

    // Typing on finds the phrase that begins that way, and keeps what is already there.
    await user.type(notes, ' send')
    expect(offer()).toBe(' updates on WhatsApp.')
    await user.tab()
    expect(notes.value).toBe('Name to be printed exactly as in Aadhaar. Send updates on WhatsApp.')
    await user.type(notes, ' Something of my own')
    expect(offer()).toBeUndefined()
  })

  it('leaves the box empty with Shift+Tab, or with Escape and then Tab', async () => {
    const notes = await newJob()
    await user.click(notes)
    await user.tab({ shift: true })
    expect(notes.value).toBe('')
    expect(document.activeElement).not.toBe(notes)
    await user.click(notes)
    await user.keyboard('{Escape}')
    await user.tab()
    expect(notes.value).toBe('')
    expect(document.activeElement).not.toBe(notes)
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
    // The owner wants no button for it anywhere on a computer: Tab fills it in.
    expect(box.getByText('Waiting for the customer to bring the remaining documents.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Use suggestion/ })).toBeNull()
    expect(screen.queryByText(/tab to use/i)).toBeNull()
    await user.click(box.getByRole('textbox'))
    await user.tab()
    await user.click(box.getByRole('button', { name: 'Follow-up needed' }))
    await waitFor(() => expect(sent[0]).toMatchObject({ outcome: 'follow_up', remark: 'Waiting for the customer to bring the remaining documents.' }))

    await user.click(screen.getByRole('button', { name: 'Cancel job' }))
    const cancel = within(screen.getByRole('form', { name: 'Cancel job' }))
    expect(cancel.queryByRole('button', { name: /^Use suggestion/ })).toBeNull()
    await user.click(cancel.getByRole('textbox'))
    await user.tab()
    await user.click(cancel.getByRole('button', { name: 'Cancel this job' }))
    await waitFor(() => expect(sent[1]).toEqual({ reason: 'Customer did not bring the documents.' }))
  })
})
