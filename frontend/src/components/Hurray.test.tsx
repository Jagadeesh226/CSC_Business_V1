import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeJob, makeChecklist } from '../test/fixtures'
import { adminUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { HURRAY_MS, Hurray } from './Hurray'

const word = () => document.querySelector('.hurray-word')?.textContent ?? null

describe('Hurray', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('shows the word for a moment, hidden from screen readers, and goes away by itself', () => {
    render(<Hurray>Job completed</Hurray>)
    expect(word()).toBe('Hurray!')
    expect(document.querySelector('.hurray')?.getAttribute('aria-hidden')).toBe('true')
    act(() => void vi.advanceTimersByTime(HURRAY_MS - 1))
    expect(word()).toBe('Hurray!')
    act(() => void vi.advanceTimersByTime(1))
    expect(word()).toBeNull()
  })

  it('leaves nothing behind when the page is left early', () => {
    const { unmount } = render(<Hurray>Job completed</Hurray>)
    unmount()
    expect(word()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('completing a job', () => {
  afterEach(() => vi.unstubAllGlobals())

  const update = async (button: string) => {
    fireEvent.change(await screen.findByRole('textbox', { name: /^Remark/ }), { target: { value: 'Done' } })
    fireEvent.click(screen.getByRole('button', { name: button }))
  }
  const open = (answer: () => Response) => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/jobs/21': makeJob(),
      'GET /api/v1/jobs/21/checklist': makeChecklist(),
      'GET /api/v1/customers/7/documents': [],
      'GET /api/v1/jobs/21/fees': { items: [], totals: { expense: '0.00', department: '0.00', total: '0.00' } },
      'GET /api/v1/jobs/21/status-history': [],
      'GET /api/v1/users': { items: [], total: 0, page: 1, page_size: 100, total_pages: 0 },
      'GET /api/v1/jobs/21/updates': [],
      'GET /api/v1/jobs/21/payments': { items: [], summary: { fees_total: '0.00', paid: '0.00', balance: '0.00', state: 'no_fees' } },
      'POST /api/v1/jobs/21/updates': answer,
    })
    renderApp('/jobs/21')
  }
  const saved = (outcome: string) => jsonResponse(201, { id: 9, remark: 'Done', outcome, follow_up_at: null, created_by: null, created_at: '2026-12-28T07:30:00Z' })

  it('says Hurray, and keeps a yellow message on the page', async () => {
    open(() => saved('end_service'))
    await update('End service')
    await waitFor(() => expect(word()).toBe('Hurray!'))
    expect(screen.getByText('Hurray! This job is completed.').className).toBe('notice notice-hurray')
  })

  it('does not say it for a follow-up', async () => {
    open(() => saved('follow_up'))
    await update('Follow-up needed')
    expect(await screen.findByText('Update saved.')).toBeTruthy()
    expect(word()).toBeNull()
  })

  it('does not say it when the job could not be completed', async () => {
    open(() => jsonResponse(409, { detail: 'This job was cancelled.' }))
    await update('End service')
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(word()).toBeNull()
  })
})
