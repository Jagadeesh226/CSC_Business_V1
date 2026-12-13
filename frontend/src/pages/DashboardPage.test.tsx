import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { adminUser, emptyDashboard, emptyQueue, renderApp, stubFetch } from '../test/utils'

afterEach(() => vi.unstubAllGlobals())

function tile(label: string): HTMLElement {
  return screen.getByText(label).closest('li') as HTMLElement
}

describe('dashboard', () => {
  it('says whose jobs are shown', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': { ...emptyDashboard, scope: 'mine' },
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/')
    expect(await screen.findByText(/Showing your own jobs\./)).toBeTruthy()
    expect(screen.queryByText(/Showing all jobs\./)).toBeNull()
  })

  it('says all jobs for the whole-centre view and flags overdue work in text', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': emptyDashboard, // overdue: 2
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/')
    expect(await screen.findByText(/Showing all jobs\./)).toBeTruthy()
    expect(tile('Overdue').className).toContain('tile-attention')
    expect(tile('Overdue').textContent).toContain('(needs attention)')
    expect(tile('Due today').textContent).not.toContain('needs attention')
  })

  it('does not flag overdue when there are none', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': { ...emptyDashboard, jobs: { ...emptyDashboard.jobs, overdue: 0 } },
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/')
    await screen.findByText(/Showing all jobs\./)
    expect(tile('Overdue').className).not.toContain('tile-attention')
    expect(tile('Overdue').textContent).not.toContain('needs attention')
  })

  it('shows a Follow-ups due tile that links to the filtered jobs list and flags it', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue, // jobs_follow_up_due: 3
    })
    renderApp('/')
    await screen.findByText(/Showing all jobs\./)
    const li = await screen.findByText('Follow-ups due').then((e) => e.closest('li') as HTMLElement)
    expect(li.className).toContain('tile-attention')
    expect(li.querySelector('.value')?.textContent).toBe('3')
    expect(screen.getAllByText('Follow-ups due')).toHaveLength(1) // one source: the dashboard
    expect(li.querySelector('a')?.getAttribute('href')).toBe('/jobs?follow_up_due=true')
  })

  it('shows Pending as the only open status and no old status tiles', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/')
    await screen.findByText(/Showing all jobs\./)
    expect(tile('Pending').querySelector('.value')?.textContent).toBe('1')
    expect(tile('Follow-ups due').querySelector('.value')?.textContent).toBe('3')
    for (const old of ['In progress', 'Waiting for documents', 'Submitted', 'Jobs ready to resume', 'Open jobs by status']) {
      expect(screen.queryByText(old)).toBeNull()
    }
  })
})
