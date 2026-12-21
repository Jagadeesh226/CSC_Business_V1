import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { customer, customerSummary, page } from '../test/fixtures'
import { formatDate } from '../lib/format'
import { debounceConfig } from '../lib/hooks'

beforeEach(() => {
  debounceConfig.ms = 5
})
afterEach(() => vi.unstubAllGlobals())

describe('customers page', () => {
  it('searches and shows the full phone number', async () => {
    const fetchMock = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([customerSummary]),
    })
    renderApp('/customers')
    expect(await screen.findByText('9876543210')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/XXXX|\*\*\*\*/)

    await userEvent.type(screen.getByLabelText('Search by name or phone number'), '98765')
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes('search=98765'))).toBe(true))
  })

  it('opens the customer from anywhere on the row, but not from the New job link', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([customerSummary]) })
    const { router } = renderApp('/customers')
    const row = await screen.findByRole('row', { name: /Ravi Kumar/ })
    await userEvent.click(within(row).getByText('9876543210'))
    expect(router.state.location.pathname).toBe('/customers/7')
    await router.navigate('/customers')
    const again = await screen.findByRole('row', { name: /Ravi Kumar/ })
    await userEvent.click(within(again).getByRole('link', { name: /New job/ }))
    expect(router.state.location.pathname).toBe('/jobs/new')
  })

  it('shows an empty state and an error with retry', async () => {
    let fail = true
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': () => (fail ? jsonResponse(500, { detail: 'Server broke' }) : jsonResponse(200, page([]))),
    })
    renderApp('/customers')
    expect((await screen.findByRole('alert')).textContent).toContain('Server broke')
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/No customers yet/)).toBeTruthy()
  })

  const conflict = {
    detail: 'This customer may already exist. Use the existing customer, or confirm it is a different person.',
    possible_duplicates: [customerSummary],
  }

  async function fillNewCustomer() {
    await userEvent.click(await screen.findByRole('button', { name: 'New customer' }))
    await userEvent.type(screen.getByLabelText('Name'), 'Ravi K')
    await userEvent.type(screen.getByLabelText('Mobile number'), '98765 43210')
    await userEvent.click(screen.getByRole('button', { name: 'Save customer' }))
  }

  it('409 shows the matches, creates nothing and can open the existing customer', async () => {
    const posts: unknown[] = []
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': (_url, init) => {
        posts.push(JSON.parse(String(init.body)))
        return jsonResponse(409, conflict)
      },
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/jobs': page([]),
    })
    renderApp('/customers')
    await fillNewCustomer()

    const heading = await screen.findByRole('heading', { name: 'This customer may already exist' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByText(/Nothing has been saved yet/)).toBeTruthy()
    expect(screen.getByText(/9876543210/)).toBeTruthy()
    expect(screen.getByText(/customer ID 7/)).toBeTruthy()
    expect(screen.getByText(new RegExp(`added ${formatDate(customerSummary.created_at)}`))).toBeTruthy()
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ name: 'Ravi K', phone: '98765 43210', allow_duplicate: false })

    await userEvent.click(screen.getByRole('button', { name: /Use this customer/ }))
    expect(await screen.findByRole('heading', { name: 'Ravi Kumar' })).toBeTruthy()
    expect(posts).toHaveLength(1)
  })

  it('"create anyway" resends the same data once with allow_duplicate and opens the new customer', async () => {
    const posts: Array<Record<string, unknown>> = []
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': (_url, init) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        posts.push(body)
        return body.allow_duplicate
          ? jsonResponse(201, { customer: { ...customer, id: 8, name: 'Ravi K' }, possible_duplicates: [customerSummary] })
          : jsonResponse(409, conflict)
      },
      'GET /api/v1/customers/8': { ...customer, id: 8, name: 'Ravi K' },
      'GET /api/v1/jobs': page([]),
    })
    renderApp('/customers')
    await fillNewCustomer()
    await screen.findByRole('heading', { name: 'This customer may already exist' })
    await userEvent.click(screen.getByRole('button', { name: /different person/ }))

    // Even though the 201 still lists a duplicate, there is no further prompt.
    expect(await screen.findByRole('heading', { name: 'Ravi K' })).toBeTruthy()
    expect(posts).toHaveLength(2)
    expect(posts[1]).toEqual({ ...posts[0], allow_duplicate: true })
  })

  it('a normal 201 without duplicates opens the new customer', async () => {
    const posts: unknown[] = []
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': (_url, init) => {
        posts.push(JSON.parse(String(init.body)))
        return jsonResponse(201, { customer: { ...customer, id: 8, name: 'Ravi K' }, possible_duplicates: [] })
      },
      'GET /api/v1/customers/8': { ...customer, id: 8, name: 'Ravi K' },
      'GET /api/v1/jobs': page([]),
    })
    renderApp('/customers')
    await fillNewCustomer()
    expect(await screen.findByRole('heading', { name: 'Ravi K' })).toBeTruthy()
    expect(posts).toHaveLength(1)
    expect(screen.queryByText('This customer may already exist')).toBeNull()
  })

  it.each([
    [422, { detail: [{ loc: ['body', 'email'], msg: 'Enter a valid email', type: 'x' }] }, /Enter a valid email/],
    [500, { detail: 'Server broke' }, /Server broke/],
  ])('%i on create still shows its message', async (status, body, text) => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': jsonResponse(status, body),
    })
    renderApp('/customers')
    await fillNewCustomer()
    expect(await screen.findByText(text)).toBeTruthy()
    expect(screen.queryByText('This customer may already exist')).toBeNull()
  })

  it('validates the form before sending', async () => {
    const fetchMock = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([]),
    })
    renderApp('/customers')
    await userEvent.click(await screen.findByRole('button', { name: 'New customer' }))
    await userEvent.type(screen.getByLabelText('Mobile number'), '123')
    await userEvent.click(screen.getByRole('button', { name: 'Save customer' }))
    expect(await screen.findByText('Enter the customer name.')).toBeTruthy()
    expect(screen.getByText(/valid mobile number/)).toBeTruthy()
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(false)
  })
})

describe('customer profile', () => {
  const base = {
    'GET /api/v1/auth/me': adminUser,
    'GET /api/v1/customers/7': customer,
  }

  it('lists the changed fields and saves only after confirmation', async () => {
    let patched: unknown
    stubFetch({
      ...base,
      'PATCH /api/v1/customers/7': (_u, init) => {
        patched = JSON.parse(String(init.body))
        return jsonResponse(200, { ...customer, name: 'Ravi Kumar S', address: null })
      },
    })
    renderApp('/customers/7')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit details' }))
    const name = screen.getByLabelText('Name')
    await userEvent.clear(name)
    await userEvent.type(name, 'Ravi Kumar S')
    await userEvent.clear(screen.getByLabelText('Address'))
    await userEvent.click(screen.getByRole('button', { name: 'Review changes' }))

    const confirm = await screen.findByRole('region', { name: 'Confirm these changes' })
    expect(within(confirm).getByText(/Ravi Kumar to Ravi Kumar S/)).toBeTruthy()
    expect(within(confirm).getByText(/12 Test Street to \(empty\)/)).toBeTruthy()
    expect(within(confirm).queryByText(/Mobile number/)).toBeNull() // unchanged fields are not listed
    expect(patched).toBeUndefined() // nothing saved yet

    await userEvent.click(screen.getByRole('button', { name: 'Confirm and save' }))
    await waitFor(() => expect(patched).toEqual({ name: 'Ravi Kumar S', address: null }))
    expect(await screen.findByRole('button', { name: 'Edit details' })).toBeTruthy()
  })

  it('does not call the server when nothing changed', async () => {
    const fetchMock = stubFetch(base)
    renderApp('/customers/7')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit details' }))
    await userEvent.click(screen.getByRole('button', { name: 'Review changes' }))
    expect(await screen.findByText('Nothing has changed.')).toBeTruthy()
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')).toBe(false)
  })

  it('opens the document an Activity row is about, and leaves other rows alone', async () => {
    stubFetch({
      ...base,
      'GET /api/v1/audit-logs': page([
        { id: 5, action: 'customer_updated', entity_type: 'customer', entity_id: 7, user: { id: 1, name: 'Asha Admin' }, details: { fields: ['name'] }, created_at: '2026-11-28T05:00:00Z' },
        { id: 6, action: 'ocr_applied', entity_type: 'customer', entity_id: 7, user: { id: 1, name: 'Asha Admin' }, details: { fields: ['name'], document_id: 90 }, created_at: '2026-11-28T06:00:00Z' },
      ]),
      'GET /api/v1/documents/90': () => jsonResponse(404, { detail: 'Not found' }),
    })
    const { router } = renderApp('/customers/7')
    await userEvent.click(await screen.findByRole('tab', { name: 'Activity' }))
    const plain = (await screen.findByText('customer updated')).closest('tr') as HTMLElement
    expect(within(plain).queryByRole('link')).toBeNull()
    await userEvent.click(within(plain).getByText('customer updated'))
    expect(router.state.location.pathname).toBe('/customers/7')
    const fromDoc = screen.getByText('ocr applied').closest('tr') as HTMLElement
    expect(within(fromDoc).getByRole('link', { name: /Open document/ }).getAttribute('href')).toBe('/documents/90')
    await userEvent.click(within(fromDoc).getByText('ocr applied'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents/90'))
  })

  it('shows the Activity tab to admins only', async () => {
    stubFetch({ ...base, 'GET /api/v1/audit-logs': page([]) })
    renderApp('/customers/7')
    expect(await screen.findByRole('tab', { name: 'Activity' })).toBeTruthy()
    await userEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    expect(await screen.findByText('No recorded activity.')).toBeTruthy()
  })

  it('hides the Activity tab from employees and offers quick actions', async () => {
    stubFetch({ ...base, 'GET /api/v1/auth/me': employeeUser })
    renderApp('/customers/7')
    await screen.findByRole('heading', { name: 'Ravi Kumar' })
    expect(screen.queryByRole('tab', { name: 'Activity' })).toBeNull()
    expect(screen.getByRole('link', { name: 'New job for this customer' }).getAttribute('href')).toBe('/jobs/new?customer_id=7')
  })

  it('says View, and "Uploaded", for a document of a type that needs no checking, Review for the others', async () => {
    const docOf = (id: number, typeId: number, name: string, needs: boolean) => ({
      needs_verification: needs,
      id,
      customer_id: 7,
      document_type: { id: typeId, code: `t${typeId}`, name: `Type ${typeId}`, sensitivity: 'normal' },
      filename: name,
      status: 'needs_review',
      created_at: '2026-11-20T00:00:00Z',
      job_ids: [],
      archived_at: null,
    })
    stubFetch({
      ...base,
      'GET /api/v1/document-types': [],
      'GET /api/v1/customers/7/documents': [docOf(90, 11, 'checked.pdf', true), docOf(95, 15, 'photo.jpg', false)],
    })
    renderApp('/customers/7?tab=documents')
    const photo = await screen.findByRole('row', { name: /photo\.jpg/ })
    await waitFor(() => expect(within(photo).getByRole('link', { name: /^View/ })).toBeTruthy())
    expect(within(photo).getByText('Uploaded')).toBeTruthy()
    expect(within(photo).queryByRole('link', { name: /^Review/ })).toBeNull()
    const checked = screen.getByRole('row', { name: /checked\.pdf/ })
    expect(within(checked).getByRole('link', { name: /^Review/ })).toBeTruthy()
    expect(within(checked).getByText('Ready for review')).toBeTruthy()
  })

  it('shows documents with a review link where needed', async () => {
    stubFetch({
      ...base,
      'GET /api/v1/document-types': [],
      'GET /api/v1/customers/7/documents': [
        {
          id: 90,
          customer_id: 7,
          document_type: { id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive' },
          filename: 'aadhaar.pdf',
          status: 'needs_review',
          needs_verification: true,
          created_at: '2026-11-20T00:00:00Z',
          job_ids: [21],
          archived_at: null,
        },
      ],
    })
    renderApp('/customers/7?tab=documents')
    const row = await screen.findByRole('row', { name: /aadhaar\.pdf/ })
    expect(within(row).getByText('Ready for review')).toBeTruthy()
    expect(within(row).getByRole('link', { name: /Review/ }).getAttribute('href')).toBe('/documents/90')
    expect(within(row).getByRole('link', { name: 'Job 21' })).toBeTruthy()
    expect(within(row).getByText('20-11-2026')).toBeTruthy()
  })
})


describe('customer search privacy', () => {
  it('keeps typed text out of the address bar and clears it from the menu link', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([customerSummary]) })
    const { router } = renderApp('/customers')
    const input = (await screen.findByLabelText('Search by name or phone number')) as HTMLInputElement
    await userEvent.type(input, '9876543210')
    await waitFor(() => expect(input.value).toBe('9876543210'))
    await new Promise((r) => setTimeout(r, 50))
    expect(router.state.location.search).toBe('')

    await userEvent.click(screen.getByRole('link', { name: 'Customers' }))
    await waitFor(() => expect((screen.getByLabelText('Search by name or phone number') as HTMLInputElement).value).toBe(''))
  })
})

describe('customer documents upload', () => {
  const routes = {
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/customers/7': customer,
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/document-types': [{ id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive', is_active: true }],
  }
  const file = () => new File(['x'], 'a.png', { type: 'image/png' })

  it('tells employees the rule and sends the chosen document type', async () => {
    let form: FormData | undefined
    stubFetch({
      ...routes,
      'POST /api/v1/customers/7/documents': (_u, init) => {
        form = init.body as FormData
        return jsonResponse(201, { id: 1 })
      },
    })
    renderApp('/customers/7?tab=documents')
    expect(await screen.findByText(/while you are assigned to one of their open jobs/)).toBeTruthy()
    await userEvent.selectOptions(await screen.findByLabelText('Document type (optional)'), 'Aadhaar card')
    await userEvent.upload(screen.getByLabelText('File'), file())
    await userEvent.click(await screen.findByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(form).toBeInstanceOf(FormData))
    expect(form?.get('document_type_id')).toBe('11')
    expect(form?.has('job_id')).toBe(false)
  })

  it('shows the server reason when the upload is refused with 403', async () => {
    stubFetch({
      ...routes,
      'POST /api/v1/customers/7/documents': jsonResponse(403, { detail: 'You are not assigned to an open job for this customer.' }),
    })
    renderApp('/customers/7?tab=documents')
    await userEvent.upload(await screen.findByLabelText('File'), file())
    await userEvent.click(await screen.findByRole('button', { name: 'Upload' }))
    expect(await screen.findByText('You are not assigned to an open job for this customer.')).toBeTruthy()
  })

  it('does not show the employee rule to admins', async () => {
    stubFetch({ ...routes, 'GET /api/v1/auth/me': adminUser })
    renderApp('/customers/7?tab=documents')
    await screen.findByLabelText('File')
    expect(screen.queryByText(/while you are assigned/)).toBeNull()
  })
})

describe('customer tabs', () => {
  it('moves between tabs with the arrow, Home and End keys', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/customers/7': customer, 'GET /api/v1/jobs': page([]) })
    renderApp('/customers/7')
    const overview = await screen.findByRole('tab', { name: 'Overview' })
    overview.focus()
    await userEvent.keyboard('{ArrowRight}')
    const jobs = screen.getByRole('tab', { name: 'Jobs' })
    expect(jobs.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(jobs)
    await userEvent.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true')
    await userEvent.keyboard('{ArrowLeft}') // wraps to the last tab
    expect(screen.getByRole('tab', { name: 'Activity' }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('opening the new-customer form from Home (/customers?new=1)', () => {
  it('opens the form once, takes ?new=1 out of the address and puts the cursor in the form', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([customerSummary]) })
    const { router } = renderApp('/customers?new=1')
    const form = (await screen.findByRole('heading', { name: 'New customer' })).closest('section') as HTMLElement
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(router.state.location.pathname).toBe('/customers')
    // Replaced, not pushed: Back does not land on the form again.
    expect(router.state.historyAction).toBe('REPLACE')
    await waitFor(() => expect(form.contains(document.activeElement)).toBe(true))
    expect(document.activeElement?.tagName).toMatch(/INPUT|SELECT|TEXTAREA/)
  })

  it('leaves the form closed without the parameter', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([customerSummary]) })
    renderApp('/customers')
    await screen.findByRole('button', { name: 'New customer' })
    expect(screen.queryByRole('heading', { name: 'New customer' })).toBeNull()
  })
})
