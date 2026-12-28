import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { makeChecklist, makeJob, page } from '../test/fixtures'
import { makeMine } from '../test/performance'
import { debounceConfig } from '../lib/hooks'
import { toIstLocal } from '../lib/followUp'

/** A time a month ahead, as the picker holds it (India time). */
const inAMonth = () => toIstLocal(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000))

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  debounceConfig.ms = 5
})
afterEach(() => vi.unstubAllGlobals())

describe('jobs page', () => {
  function listRoutes(me: object) {
    const queries: URLSearchParams[] = []
    const routes = {
      'GET /api/v1/auth/me': me,
      'GET /api/v1/users': page([employeeUser, adminUser]),
      'GET /api/v1/jobs': (url: URL) => {
        queries.push(url.searchParams)
        return jsonResponse(200, page([makeJob({ payment_summary: { fees_total: '1500.00', paid: '500.00', balance: '1000.00', state: 'partial' } })]))
      },
    }
    return { routes, queries }
  }

  it('opens the job when the row is clicked, but not when an inner link is', async () => {
    const { routes } = listRoutes(adminUser)
    stubFetch({ ...routes, 'GET /api/v1/customers/7': { id: 7, name: 'Ravi Kumar' } })
    const { router } = renderApp('/jobs')
    const row = await screen.findByRole('row', { name: /J-0021/ })
    await user.click(within(row).getByText('Pending'))
    expect(router.state.location.pathname).toBe('/jobs/21')
    await router.navigate('/jobs')
    const again = await screen.findByRole('row', { name: /J-0021/ })
    await user.click(within(again).getByRole('link', { name: 'Ravi Kumar' }))
    expect(router.state.location.pathname).toBe('/customers/7')
  })

  it('shows the job table with status as text, due date, documents, payment and assignees', async () => {
    const { routes } = listRoutes(adminUser)
    stubFetch(routes)
    renderApp('/jobs')
    const row = await screen.findByRole('row', { name: /J-0021/ })
    expect(within(row).getByText('Pending')).toBeTruthy()
    expect(within(row).getByText('05-12-2026')).toBeTruthy()
    expect(within(row).getByText(/0 of 1 ready, 1 missing/)).toBeTruthy()
    expect(within(row).getByText(/Part paid/)).toBeTruthy()
    expect(within(row).getByText(/₹1,000\.00/)).toBeTruthy()
    expect(within(row).getByText('Ravi Employee')).toBeTruthy()
    expect(within(row).getByRole('link', { name: 'Ravi Kumar' }).getAttribute('href')).toBe('/customers/7')
  })

  it('keeps filters in the URL and sends them to the server', async () => {
    const { routes, queries } = listRoutes(adminUser)
    stubFetch(routes)
    const { router } = renderApp('/jobs')
    await screen.findByRole('row', { name: /J-0021/ })

    await user.selectOptions(screen.getByLabelText('Status'), 'completed')
    await user.selectOptions(screen.getByLabelText('Payment'), 'due')
    await user.selectOptions(screen.getByLabelText('Due date'), 'overdue')
    await user.selectOptions(screen.getByLabelText('Documents'), 'ready_to_submit')
    await user.selectOptions(screen.getByLabelText('Sort by'), 'urgency')
    await user.click(screen.getByLabelText('Only jobs nobody is assigned to'))
    await user.click(screen.getByLabelText('Follow-ups due'))
    await user.type(screen.getByLabelText('Search jobs'), 'RC')

    await waitFor(() => {
      const search = new URLSearchParams(router.state.location.search)
      expect(Object.fromEntries(search)).toEqual({
        status: 'completed',
        payment: 'due',
        due: 'overdue',
        readiness: 'ready_to_submit',
        sort: 'urgency',
        unassigned: '1',
        follow_up_due: 'true',
      })
    })
    await waitFor(() => {
      const last = queries[queries.length - 1]
      expect(last.get('status')).toBe('completed')
      expect(last.get('unassigned')).toBe('true')
      expect(last.get('follow_up_due')).toBe('true')
      expect(last.get('search')).toBe('RC')
    })
    // free text stays out of the address bar
    expect(router.state.location.search).not.toContain('RC')
  })

  it('restores filters from the URL', async () => {
    const { routes, queries } = listRoutes(adminUser)
    stubFetch(routes)
    renderApp('/jobs?status=cancelled&assigned_to=me&page=2')
    await screen.findByRole('row', { name: /J-0021/ })
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('cancelled')
    expect((screen.getByLabelText('Assigned to') as HTMLSelectElement).value).toBe('me')
    expect(queries[0].get('status')).toBe('cancelled')
    expect(queries[0].get('assigned_to')).toBe('me')
    expect(queries[0].get('page')).toBe('2')
  })

  it('shows a Follow-up due chip only on pending jobs whose follow-up is due', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/jobs': page([
        makeJob({ id: 21, job_number: 'J-0021', follow_up_due: true, follow_up_at: '2026-12-13T04:30:00Z' }),
        makeJob({ id: 22, job_number: 'J-0022', follow_up_due: false }),
      ]),
    })
    renderApp('/jobs')
    expect(within(await screen.findByRole('row', { name: /J-0021/ })).getByText('Follow-up due')).toBeTruthy()
    expect(within(screen.getByRole('row', { name: /J-0022/ })).queryByText('Follow-up due')).toBeNull()
  })

  it('offers only the three statuses', async () => {
    const { routes } = listRoutes(employeeUser)
    stubFetch(routes)
    renderApp('/jobs')
    await screen.findByRole('row', { name: /J-0021/ })
    const options = [...(screen.getByLabelText('Status') as HTMLSelectElement).options].map((o) => o.text)
    expect(options).toEqual(['Any', 'Pending', 'Completed', 'Cancelled'])
    const docs = [...(screen.getByLabelText('Documents') as HTMLSelectElement).options].map((o) => o.value)
    expect(docs).not.toContain('ready_to_resume')
  })

  it('does not offer admin-only filters to employees', async () => {
    const { routes } = listRoutes(employeeUser)
    stubFetch(routes)
    renderApp('/jobs')
    await screen.findByRole('row', { name: /J-0021/ })
    expect(screen.queryByLabelText('Assigned to')).toBeNull()
    expect(screen.queryByLabelText('Only jobs nobody is assigned to')).toBeNull()
  })

  it('employees never ask for the user list or send assigned_to', async () => {
    const { routes, queries } = listRoutes(employeeUser)
    const fetchMock = stubFetch(routes)
    renderApp('/jobs?assigned_to=me&unassigned=1')
    await screen.findByRole('row', { name: /J-0021/ })
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/v1/users'))).toBe(false)
    expect(queries.every((q) => !q.has('assigned_to') && !q.has('unassigned'))).toBe(true)
  })

  it('shows an empty state for filters that match nothing and can clear them', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/users': page([]), 'GET /api/v1/jobs': page([]) })
    const { router } = renderApp('/jobs?status=cancelled')
    expect(await screen.findByText('No jobs match these filters.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(router.state.location.search).toBe('')
    expect(await screen.findByText(/No jobs yet/)).toBeTruthy()
  })
})

describe('job detail', () => {
  function detailRoutes(me: object, job = makeJob(), extra: Record<string, unknown> = {}) {
    return {
      'GET /api/v1/auth/me': me,
      'GET /api/v1/jobs/21': job,
      'GET /api/v1/jobs/21/checklist': makeChecklist(),
      'GET /api/v1/customers/7/documents': [],
      'GET /api/v1/jobs/21/fees': {
        items: [{ id: 5, fee_type: 'expense', description: 'Service charge', amount: '250.00', created_by: null, created_at: '2026-11-28T00:00:00Z', deleted_by: null, deleted_at: null }],
        totals: { expense: '250.00', department: '0.00', total: '250.00' },
      },
      'GET /api/v1/jobs/21/status-history': [
        { id: 1, old_status: null, new_status: 'pending', changed_by: { id: 2, name: 'Ravi Employee' }, reason: null, changed_at: '2026-11-28T05:00:00Z' },
      ],
      'GET /api/v1/users': page([employeeUser, adminUser]),
      'GET /api/v1/jobs/21/updates': [],
      'GET /api/v1/jobs/21/payments': { items: [], summary: { fees_total: '250.00', paid: '0.00', balance: '250.00', state: 'unpaid' } },
      ...extra,
    }
  }

  it('shows the header, fees with Indian formatting, history and payment summary', async () => {
    stubFetch(detailRoutes(adminUser))
    renderApp('/jobs/21')
    expect(await screen.findByRole('heading', { name: /J-0021: RC renewal/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Ravi Kumar' }).getAttribute('href')).toBe('/customers/7')
    expect(screen.getByText('05-12-2026')).toBeTruthy()
    expect((await screen.findAllByText('₹250.00')).length).toBeGreaterThan(0)
    expect(await screen.findByText('28-11-2026 10:30')).toBeTruthy() // 05:00Z is 10:30 in India
    expect(await screen.findByText('No payments recorded yet.')).toBeTruthy()
  })

  it('shows old statuses in the history with readable labels', async () => {
    stubFetch(detailRoutes(adminUser, makeJob(), {
      'GET /api/v1/jobs/21/status-history': [
        { id: 1, old_status: 'submitted', new_status: 'completed', changed_by: null, reason: null, changed_at: '2026-11-28T05:00:00Z' },
        { id: 2, old_status: 'in_progress', new_status: 'waiting_for_documents', changed_by: null, reason: null, changed_at: '2026-11-27T05:00:00Z' },
      ],
    }))
    renderApp('/jobs/21')
    expect(await screen.findByText('Submitted to Completed')).toBeTruthy()
    expect(screen.getByText('In progress to Waiting for documents')).toBeTruthy()
  })

  it('shows a not-found message for a job the employee cannot see', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/jobs/21': jsonResponse(404, { detail: 'Job not found' }) })
    renderApp('/jobs/21')
    expect(await screen.findByRole('heading', { name: 'Job not found' })).toBeTruthy()
    expect(screen.getByText(/not assigned to it/)).toBeTruthy()
  })

  describe('roles', () => {
    it('gives admins assignment, fee edit/remove and cancel', async () => {
      stubFetch(detailRoutes(adminUser, makeJob()))
      renderApp('/jobs/21')
      expect(await screen.findByLabelText('Assign to')).toBeTruthy()
      expect(await screen.findByRole('button', { name: /^Edit(?! job)/ })).toBeTruthy()
      expect(screen.getByRole('button', { name: /Remove/ })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Cancel job' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Add fee' })).toBeTruthy()
    })

    it('hides those from employees, who can still add fees before a payment', async () => {
      stubFetch(detailRoutes(employeeUser, makeJob()))
      renderApp('/jobs/21')
      await screen.findByText('Service charge')
      expect(screen.queryByLabelText('Assign to')).toBeNull()
      expect(screen.queryByRole('button', { name: /Unassign/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Edit(?! job)/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Add fee' })).toBeTruthy()
      expect(screen.getByText('Ravi Employee', { selector: 'li span' })).toBeTruthy()
    })

    it('stops employees adding fees once a payment is received, but not admins', async () => {
      const paid = makeJob({ payment_summary: { fees_total: '250.00', paid: '100.00', balance: '150.00', state: 'partial' } })
      stubFetch(detailRoutes(employeeUser, paid))
      const { unmount } = renderApp('/jobs/21')
      await screen.findByText('Service charge')
      expect(screen.queryByRole('button', { name: 'Add fee' })).toBeNull()
      expect(screen.getByText(/only an admin can add fees now/)).toBeTruthy()
      unmount()
      vi.unstubAllGlobals()
      stubFetch(detailRoutes(adminUser, paid))
      renderApp('/jobs/21')
      expect(await screen.findByRole('button', { name: 'Add fee' })).toBeTruthy()
    })

    it('makes a closed job read-only for employees', async () => {
      stubFetch(detailRoutes(employeeUser, makeJob({ status: 'completed', allowed_next_statuses: [] })))
      renderApp('/jobs/21')
      expect(await screen.findByText(/closed: reopen it in the Update box/)).toBeTruthy()
      await screen.findByText('Service charge')
      expect(screen.queryByLabelText(/^Upload/)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Add fee' })).toBeNull()
      // The status is no longer a set of buttons: an assigned employee can only reopen it.
      expect(screen.queryByRole('group', { name: 'Change status' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'End service' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Reopen' })).toBeTruthy()
    })
  })

  describe('update box', () => {
    const upd = (over: Record<string, unknown> = {}) => ({
      id: 1, job_id: 21, remark: 'x', outcome: 'follow_up', follow_up_at: null,
      created_by: { id: 2, name: 'Ravi Employee' }, created_at: '2026-12-13T05:00:00Z', ...over,
    })
    const withUpdates = (me: object, job = makeJob(), extra: Record<string, unknown> = {}) =>
      detailRoutes(me, job, { 'GET /api/v1/jobs/21/updates': [], ...extra })

    it('has no old status buttons, no override and no submit step', async () => {
      stubFetch(withUpdates(employeeUser))
      renderApp('/jobs/21')
      expect(await screen.findByRole('button', { name: 'Follow-up needed' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'End service' })).toBeTruthy()
      expect(screen.queryByRole('group', { name: 'Change status' })).toBeNull()
      const actions = screen.queryAllByRole('button', { name: /Override|submitted|Start work/i })
      expect(actions).toEqual([])
    })

    it('needs a remark before either button posts anything', async () => {
      let posts = 0
      stubFetch(withUpdates(employeeUser, makeJob(), { 'POST /api/v1/jobs/21/updates': () => { posts += 1; return jsonResponse(201, upd()) } }))
      renderApp('/jobs/21')
      await user.click(await screen.findByRole('button', { name: 'End service' }))
      expect(await screen.findByText('Write a short remark first.')).toBeTruthy()
      await user.click(screen.getByRole('button', { name: 'Follow-up needed' }))
      expect(posts).toBe(0)
    })

    it('ends the service with a remark and no follow-up time', async () => {
      let body: unknown
      stubFetch(withUpdates(employeeUser, makeJob(), {
        'POST /api/v1/jobs/21/updates': (_u: URL, init: RequestInit) => {
          body = JSON.parse(String(init.body))
          return jsonResponse(201, upd({ outcome: 'end_service' }))
        },
      }))
      renderApp('/jobs/21')
      await user.type(await screen.findByLabelText('Remark'), 'Certificate handed over')
      await user.click(screen.getByRole('button', { name: 'End service' }))
      await waitFor(() => expect(body).toEqual({ remark: 'Certificate handed over', outcome: 'end_service' }))
      expect(await screen.findByText('Hurray! This job is completed.')).toBeTruthy()
      expect((screen.getByLabelText('Remark') as HTMLTextAreaElement).value).toBe('')
    })

    it('tells an employee how far today is, with the number after this job, not before it', async () => {
      let answer: (r: Response) => void = () => {}
      const asked = new Promise<Response>((resolve) => (answer = resolve))
      stubFetch(withUpdates(employeeUser, makeJob(), {
        'POST /api/v1/jobs/21/updates': jsonResponse(201, upd({ outcome: 'end_service' })),
        'GET /api/v1/performance/me': () => asked,
      }))
      const { client } = renderApp('/jobs/21')
      // Home was open a moment ago, before this job was finished.
      client.setQueryData(['performance', 'me'], makeMine({ completed_today: 18 }), { updatedAt: Date.now() - 5000 })
      await user.type(await screen.findByLabelText('Remark'), 'Certificate handed over')
      await user.click(screen.getByRole('button', { name: 'End service' }))
      const saved = await screen.findByText('Hurray! This job is completed.')
      expect(saved.textContent).toBe('Hurray! This job is completed.')
      answer(jsonResponse(200, makeMine({ completed_today: 19 })))
      expect(await screen.findByText('19 of 20 jobs today, 1 to go.')).toBeTruthy()
    })

    it('says when the job just finished reaches the target, and leaves admins and follow-ups out of it', async () => {
      const routes = (me: object) => withUpdates(me, makeJob(), {
        'POST /api/v1/jobs/21/updates': (_u: URL, init: RequestInit) => jsonResponse(201, upd({ outcome: JSON.parse(String(init.body)).outcome })),
        'GET /api/v1/performance/me': makeMine({ completed_today: 20 }),
      })
      const finish = async (button: string) => {
        await user.type(await screen.findByLabelText('Remark'), 'Done')
        await user.click(screen.getByRole('button', { name: button }))
        await screen.findByText(button === 'End service' ? 'Hurray! This job is completed.' : 'Update saved.')
      }
      stubFetch(routes(employeeUser))
      const first = renderApp('/jobs/21')
      await finish('Follow-up needed')
      expect(screen.queryByText(/of 20 jobs today/)).toBeNull()
      await finish('End service')
      expect(await screen.findByText('20 of 20 jobs today, target reached!')).toBeTruthy()
      first.unmount()

      const fn = stubFetch(routes(adminUser))
      renderApp('/jobs/21')
      await finish('End service')
      expect(screen.queryByText(/of 20 jobs today/)).toBeNull()
      expect(fn.mock.calls.some(([u]) => String(u).includes('/performance/'))).toBe(false)
    })

    it('asks for a follow-up with the default time (nothing sent but the remark)', async () => {
      let body: unknown
      stubFetch(withUpdates(employeeUser, makeJob(), {
        'POST /api/v1/jobs/21/updates': (_u: URL, init: RequestInit) => {
          body = JSON.parse(String(init.body))
          return jsonResponse(201, upd())
        },
      }))
      renderApp('/jobs/21')
      await user.type(await screen.findByLabelText('Remark'), 'Customer will bring the original')
      await user.click(screen.getByRole('button', { name: 'Follow-up needed' }))
      await waitFor(() => expect(body).toEqual({ remark: 'Customer will bring the original', outcome: 'follow_up' }))
    })

    it('shows 10:00 on the due date as the default when the due date is ahead, else 24 hours', async () => {
      stubFetch(withUpdates(employeeUser, makeJob({ due_date: '2099-01-05' })))
      const { unmount } = renderApp('/jobs/21')
      expect(await screen.findByText(/remind you 10:00 on the due date, 05-01-2099/)).toBeTruthy()
      unmount()
      vi.unstubAllGlobals()
      stubFetch(withUpdates(employeeUser, makeJob({ due_date: '2020-01-05' })))
      renderApp('/jobs/21')
      expect(await screen.findByText(/remind you in 24 hours/)).toBeTruthy()
    })

    it('sends a picked follow-up time as India time with its offset', async () => {
      let body: unknown
      stubFetch(withUpdates(employeeUser, makeJob(), {
        'POST /api/v1/jobs/21/updates': (_u: URL, init: RequestInit) => {
          body = JSON.parse(String(init.body))
          return jsonResponse(201, upd())
        },
      }))
      renderApp('/jobs/21')
      await user.type(await screen.findByLabelText('Remark'), 'Call back')
      const picked = inAMonth()
      fireEvent.change(screen.getByLabelText(/Ask me again on/), { target: { value: picked } })
      await user.click(screen.getByRole('button', { name: 'Follow-up needed' }))
      await waitFor(() => expect(body).toEqual({ remark: 'Call back', outcome: 'follow_up', follow_up_at: `${picked}:00+05:30` }))
    })

    it('refuses a follow-up time that is not in the future', async () => {
      let posts = 0
      stubFetch(withUpdates(employeeUser, makeJob(), { 'POST /api/v1/jobs/21/updates': () => { posts += 1; return jsonResponse(201, upd()) } }))
      renderApp('/jobs/21')
      await user.type(await screen.findByLabelText('Remark'), 'Call back')
      fireEvent.change(screen.getByLabelText(/Ask me again on/), { target: { value: '2020-01-02T15:30' } })
      await user.click(screen.getByRole('button', { name: 'Follow-up needed' }))
      expect(await screen.findByText(/still ahead/)).toBeTruthy()
      expect(posts).toBe(0)
    })

    it('shows the server message on 409 (cancelled meanwhile) and reloads the job', async () => {
      let jobReads = 0
      stubFetch(withUpdates(employeeUser, makeJob(), {
        'GET /api/v1/jobs/21': () => { jobReads += 1; return jsonResponse(200, makeJob({ status: jobReads > 1 ? 'cancelled' : 'pending' })) },
        'POST /api/v1/jobs/21/updates': jsonResponse(409, { detail: 'This job was cancelled.' }),
      }))
      renderApp('/jobs/21')
      await user.type(await screen.findByLabelText('Remark'), 'Done')
      await user.click(screen.getByRole('button', { name: 'End service' }))
      expect((await screen.findByRole('alert')).textContent).toContain('This job was cancelled.')
      await waitFor(() => expect(jobReads).toBeGreaterThan(1))
      expect(screen.getByRole('alert').textContent).toContain('Your remark was not saved: Done')
    })

    it('keeps the Hurray message and moves focus to the heading when the job comes back completed', async () => {
      let posted = false
      stubFetch(withUpdates(employeeUser, makeJob(), {
        'GET /api/v1/jobs/21': () => jsonResponse(200, makeJob({ status: posted ? 'completed' : 'pending' })),
        'POST /api/v1/jobs/21/updates': () => { posted = true; return jsonResponse(201, upd({ outcome: 'end_service' })) },
      }))
      renderApp('/jobs/21')
      await user.type(await screen.findByLabelText('Remark'), 'Done')
      await user.click(screen.getByRole('button', { name: 'End service' }))
      expect(await screen.findByRole('button', { name: 'Reopen' })).toBeTruthy()
      expect(screen.getByText('Hurray! This job is completed.')).toBeTruthy()
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Update' }))
    })

    it('shows an error for a half-filled follow-up time instead of using the default', async () => {
      let posts = 0
      stubFetch(withUpdates(employeeUser, makeJob(), { 'POST /api/v1/jobs/21/updates': () => { posts += 1; return jsonResponse(201, upd()) } }))
      renderApp('/jobs/21')
      await user.type(await screen.findByLabelText('Remark'), 'Call back')
      const when = screen.getByLabelText(/Ask me again on/)
      Object.defineProperty(when, 'validity', { value: { badInput: true } })
      await user.click(screen.getByRole('button', { name: 'Follow-up needed' }))
      expect(await screen.findByText('Enter both a date and a time, or leave it empty.')).toBeTruthy()
      expect(posts).toBe(0)
    })

    it('limits the picker to now ... one year ahead and refuses a time beyond that', async () => {
      let posts = 0
      stubFetch(withUpdates(employeeUser, makeJob(), { 'POST /api/v1/jobs/21/updates': () => { posts += 1; return jsonResponse(201, upd()) } }))
      renderApp('/jobs/21')
      await user.type(await screen.findByLabelText('Remark'), 'Call back')
      const when = screen.getByLabelText(/Ask me again on/) as HTMLInputElement
      expect(when.min).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
      expect(when.max > when.min).toBe(true)
      fireEvent.change(when, { target: { value: '2099-01-02T15:30' } })
      await user.click(screen.getByRole('button', { name: 'Follow-up needed' }))
      expect(await screen.findByText('Pick a time within the next year.')).toBeTruthy()
      expect(posts).toBe(0)
    })

    it('marks the remark as required', async () => {
      stubFetch(withUpdates(employeeUser))
      renderApp('/jobs/21')
      expect((await screen.findByLabelText('Remark')).getAttribute('aria-required')).toBe('true')
    })

    it('reopen takes the same remark and the optional time', async () => {
      let body: unknown
      stubFetch(withUpdates(employeeUser, makeJob({ status: 'completed', allowed_next_statuses: ['pending'] }), {
        'POST /api/v1/jobs/21/updates': (_u: URL, init: RequestInit) => { body = JSON.parse(String(init.body)); return jsonResponse(201, upd()) },
      }))
      renderApp('/jobs/21')
      const picked = inAMonth()
      await user.type(await screen.findByLabelText('Remark'), 'Needs a fix')
      fireEvent.change(screen.getByLabelText(/Ask me again on/), { target: { value: picked } })
      await user.click(screen.getByRole('button', { name: 'Reopen' }))
      await waitFor(() => expect(body).toEqual({ remark: 'Needs a fix', outcome: 'follow_up', follow_up_at: `${picked}:00+05:30` }))
    })

    it('sends one request for a double click', async () => {
      let posts = 0
      stubFetch(withUpdates(employeeUser, makeJob(), {
        'POST /api/v1/jobs/21/updates': async () => { posts += 1; await new Promise((r) => setTimeout(r, 60)); return jsonResponse(201, upd()) },
      }))
      renderApp('/jobs/21')
      await user.type(await screen.findByLabelText('Remark'), 'Done')
      const button = screen.getByRole('button', { name: 'End service' })
      fireEvent.click(button)
      fireEvent.click(button)
      await screen.findByText('Hurray! This job is completed.')
      expect(posts).toBe(1)
    })

    it('reopens a completed job with a follow-up, for an assigned employee', async () => {
      let body: unknown
      stubFetch(withUpdates(employeeUser, makeJob({ status: 'completed', allowed_next_statuses: ['pending'] }), {
        'POST /api/v1/jobs/21/updates': (_u: URL, init: RequestInit) => {
          body = JSON.parse(String(init.body))
          return jsonResponse(201, upd())
        },
      }))
      renderApp('/jobs/21')
      expect(screen.queryByRole('button', { name: 'End service' })).toBeNull()
      await user.type(await screen.findByLabelText('Remark'), 'Customer came back')
      await user.click(screen.getByRole('button', { name: 'Reopen' }))
      await waitFor(() => expect(body).toEqual({ remark: 'Customer came back', outcome: 'follow_up' }))
    })

    it('does not offer an update to an employee who is not assigned to the job', async () => {
      stubFetch(withUpdates(employeeUser, makeJob({ assignees: [{ id: 99, name: 'Someone Else' }] })))
      renderApp('/jobs/21')
      expect(await screen.findByText(/Only an admin or the person assigned/)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'End service' })).toBeNull()
    })

    it('shows the latest remark, the follow-up time and a Follow-up due chip', async () => {
      const job = makeJob({ latest_remark: 'Waiting for the photo', follow_up_at: '2026-12-13T04:30:00Z', follow_up_due: true })
      stubFetch(withUpdates(employeeUser, job))
      renderApp('/jobs/21')
      const box = await screen.findByTestId('latest-update')
      expect(within(box).getByText('Waiting for the photo')).toBeTruthy()
      expect(within(box).getByText('13-12-2026 10:00')).toBeTruthy()
      expect(within(box).getByText('Follow-up due')).toBeTruthy()
    })

    it('lists the remarks newest first with author, time and outcome', async () => {
      stubFetch(withUpdates(employeeUser, makeJob(), {
        'GET /api/v1/jobs/21/updates': [
          upd({ id: 2, remark: 'Second remark', outcome: 'end_service', created_at: '2026-12-13T06:00:00Z' }),
          upd({ id: 1, remark: 'First remark', outcome: 'follow_up', follow_up_at: '2026-12-14T04:30:00Z' }),
        ],
      }))
      renderApp('/jobs/21')
      const items = (await screen.findByText('Second remark')).closest('ul')!.querySelectorAll('li')
      expect(items).toHaveLength(2)
      expect(items[0].textContent).toContain('Second remark')
      expect(items[0].textContent).toContain('Ravi Employee')
      expect(items[0].textContent).toContain('13-12-2026 11:30')
      expect(items[0].textContent).toContain('Service ended')
      expect(items[1].textContent).toContain('Follow-up needed')
      expect(items[1].textContent).toContain('14-12-2026 10:00')
    })

    it('shows an empty state when there are no remarks', async () => {
      stubFetch(withUpdates(employeeUser))
      renderApp('/jobs/21')
      expect(await screen.findByText('No remarks yet.')).toBeTruthy()
    })

    it('cancels only with a reason, as an admin', async () => {
      let body: unknown
      stubFetch(withUpdates(adminUser, makeJob(), {
        'POST /api/v1/jobs/21/cancel': (_u: URL, init: RequestInit) => {
          body = JSON.parse(String(init.body))
          return jsonResponse(200, makeJob({ status: 'cancelled', allowed_next_statuses: [] }))
        },
      }))
      renderApp('/jobs/21')
      await user.click(await screen.findByRole('button', { name: 'Cancel job' }))
      await user.click(screen.getByRole('button', { name: 'Cancel this job' }))
      expect(await screen.findByText(/Enter a reason/)).toBeTruthy()
      expect(body).toBeUndefined()
      await user.type(screen.getByLabelText('Reason for cancelling'), 'Customer withdrew')
      await user.click(screen.getByRole('button', { name: 'Cancel this job' }))
      await waitFor(() => expect(body).toEqual({ reason: 'Customer withdrew' }))
      expect(await screen.findByText(/No further updates are possible/)).toBeTruthy()
    })
  })

  describe('cancel control', () => {
    it('admins can cancel a pending job; employees cannot', async () => {
      const job = makeJob()
      stubFetch(detailRoutes(adminUser, job, { 'GET /api/v1/jobs/21/updates': [] }))
      const { unmount } = renderApp('/jobs/21')
      expect(await screen.findByRole('button', { name: 'Cancel job' })).toBeTruthy()
      unmount()
      vi.unstubAllGlobals()
      stubFetch(detailRoutes(employeeUser, job, { 'GET /api/v1/jobs/21/updates': [] }))
      renderApp('/jobs/21')
      await screen.findByRole('button', { name: 'End service' })
      expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull()
    })

    it.each(['completed', 'cancelled'])('nobody can cancel a %s job', async (status) => {
      stubFetch(detailRoutes(adminUser, makeJob({ status, allowed_next_statuses: [] }), { 'GET /api/v1/jobs/21/updates': [] }))
      renderApp('/jobs/21')
      await screen.findByRole('heading', { name: 'Update' })
      expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull()
    })
  })

  describe('fees', () => {
    it('offers only Expense and Department, explains them, and shows Expense / Department / Total', async () => {
      stubFetch(detailRoutes(employeeUser, makeJob(), {
        'GET /api/v1/jobs/21/fees': {
          items: [{ id: 5, fee_type: 'expense', description: 'Typing', amount: '250.00', created_by: null, created_at: '2026-11-28T00:00:00Z', deleted_by: null, deleted_at: null }],
          totals: { expense: '250.00', department: '40.00', total: '290.00' },
        },
      }))
      renderApp('/jobs/21')
      await user.click(await screen.findByRole('button', { name: 'Add fee' }))
      const select = screen.getByLabelText('Fee type') as HTMLSelectElement
      expect([...select.options].map((o) => o.text)).toEqual(['Expense', 'Department'])
      expect(screen.getByText(/Expense: your own charge plus any third-party costs/)).toBeTruthy()
      expect(screen.getByText(/Department: the government fee. It may change/)).toBeTruthy()
      const table = screen.getByRole('table', { name: 'Fees' })
      const foot = within(table).getAllByRole('row').slice(-3).map((r) => r.textContent)
      expect(foot).toEqual(['Expense₹250.00', 'Department₹40.00', 'Total₹290.00'])
      expect(screen.queryByText(/Service fee|Third-party/)).toBeNull()
    })

    it('validates and adds a fee', async () => {
      let body: unknown
      stubFetch(
        detailRoutes(employeeUser, makeJob(), {
          'POST /api/v1/jobs/21/fees': (_u: URL, init: RequestInit) => {
            body = JSON.parse(String(init.body))
            return jsonResponse(201, { id: 6 })
          },
        }),
      )
      renderApp('/jobs/21')
      await user.click(await screen.findByRole('button', { name: 'Add fee' }))
      await user.click(screen.getByRole('button', { name: 'Add fee', description: '' }))
      expect(await screen.findByText(/Enter an amount in rupees/)).toBeTruthy()
      await user.type(screen.getByLabelText('Description (optional)'), 'Stamp')
      await user.type(screen.getByLabelText('Amount (₹)'), '40.5')
      await user.selectOptions(screen.getByLabelText('Fee type'), 'Department')
      await user.click(screen.getByRole('button', { name: 'Add fee', description: '' }))
      await waitFor(() => expect(body).toEqual({ fee_type: 'department', description: 'Stamp', amount: '40.5' }))
    })

    it('adds a fee without a description', async () => {
      let body: unknown
      stubFetch(
        detailRoutes(employeeUser, makeJob(), {
          'POST /api/v1/jobs/21/fees': (_u: URL, init: RequestInit) => {
            body = JSON.parse(String(init.body))
            return jsonResponse(201, { id: 6 })
          },
        }),
      )
      renderApp('/jobs/21')
      await user.click(await screen.findByRole('button', { name: 'Add fee' }))
      await user.type(screen.getByLabelText('Amount (₹)'), '100')
      await user.click(screen.getByRole('button', { name: 'Add fee', description: '' }))
      await waitFor(() => expect(body).toEqual({ fee_type: 'expense', description: '', amount: '100' }))
    })

    it('shows a dash for a fee without a description, and its buttons still say which fee', async () => {
      stubFetch(detailRoutes(adminUser, makeJob(), {
        'GET /api/v1/jobs/21/fees': {
          items: [{ id: 5, fee_type: 'department', description: '', amount: '40.00', created_by: null, created_at: '2026-11-28T00:00:00Z', deleted_by: null, deleted_at: null }],
          totals: { expense: '0.00', department: '40.00', total: '40.00' },
        },
      }))
      renderApp('/jobs/21')
      expect(await screen.findByRole('button', { name: /^Remove\s*Department fee$/ })).toBeTruthy()
      expect(within(screen.getByRole('table', { name: 'Fees' })).getByRole('cell', { name: '-' })).toBeTruthy()
    })

    it('suggests descriptions for the fee type and the service', async () => {
      stubFetch(detailRoutes(employeeUser, makeJob({ service: { id: 3, name: 'New PAN', code: 'IT_NEW_PAN' } })))
      renderApp('/jobs/21')
      await user.click(await screen.findByRole('button', { name: 'Add fee' }))
      const form = within(screen.getByRole('form', { name: 'Add fee' }))
      expect(form.getByText('PAN service charge')).toBeTruthy()
      // The owner asked for no button here: Tab fills it in.
      expect(form.queryByRole('button', { name: /^Use suggestion/ })).toBeNull()
      await user.selectOptions(form.getByLabelText('Fee type'), 'Department')
      expect(form.getByText('PAN application fee')).toBeTruthy()
      await user.click(form.getByLabelText('Description (optional)'))
      await user.tab()
      expect((form.getByLabelText('Description (optional)') as HTMLInputElement).value).toBe('PAN application fee')
    })

    it('lets an admin edit and remove after confirming', async () => {
      let patched: unknown
      let removed = false
      stubFetch(
        detailRoutes(adminUser, makeJob(), {
          'PATCH /api/v1/jobs/21/fees/5': (_u: URL, init: RequestInit) => {
            patched = JSON.parse(String(init.body))
            return jsonResponse(200, { id: 5 })
          },
          'DELETE /api/v1/jobs/21/fees/5': () => {
            removed = true
            return new Response(null, { status: 204 })
          },
        }),
      )
      renderApp('/jobs/21')
      await user.click(await screen.findByRole('button', { name: /^Edit(?! job)/ }))
      const amount = screen.getByLabelText('Amount (₹)')
      await user.clear(amount)
      await user.type(amount, '300')
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(patched).toEqual({ fee_type: 'expense', description: 'Service charge', amount: '300' }))

      await user.click(await screen.findByRole('button', { name: /^Remove/ }))
      expect(removed).toBe(false)
      await user.click(screen.getByRole('button', { name: /Confirm remove/ }))
      await waitFor(() => expect(removed).toBe(true))
    })
  })
})

describe('job detail rules', () => {
  const base = (me: object, job: ReturnType<typeof makeJob>, extra: Record<string, unknown> = {}) => ({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/jobs/21': job,
    'GET /api/v1/jobs/21/checklist': makeChecklist(),
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/jobs/21/fees': { items: [], totals: { expense: '0.00', department: '0.00', total: '0.00' } },
    'GET /api/v1/jobs/21/status-history': [],
    'GET /api/v1/jobs/21/updates': [],
    'GET /api/v1/users': page([employeeUser, adminUser]),
    'GET /api/v1/jobs/21/payments': { items: [], summary: { fees_total: '0.00', paid: '0.00', balance: '0.00', state: 'no_fees' } },
    ...extra,
  })

  it('lets admins add a fee to a closed job but not employees', async () => {
    const closed = makeJob({ status: 'completed', allowed_next_statuses: [] })
    stubFetch(base(adminUser, closed))
    const { unmount } = renderApp('/jobs/21')
    expect(await screen.findByRole('button', { name: 'Add fee' })).toBeTruthy()
    unmount()
    vi.unstubAllGlobals()
    stubFetch(base(employeeUser, closed))
    renderApp('/jobs/21')
    expect(await screen.findByText(/job is closed, so fees cannot be added/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add fee' })).toBeNull()
  })

  it('hides assignment on a closed job, even for admins', async () => {
    stubFetch(base(adminUser, makeJob({ status: 'completed', allowed_next_statuses: [] })))
    renderApp('/jobs/21')
    await screen.findByText('Ravi Employee', { selector: 'li span' })
    expect(screen.queryByLabelText('Assign to')).toBeNull()
    expect(screen.queryByRole('button', { name: /Unassign/ })).toBeNull()
  })
})
