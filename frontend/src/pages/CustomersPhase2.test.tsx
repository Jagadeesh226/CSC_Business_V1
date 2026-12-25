import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { category, customer, customerSummary, page, service } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'
import { readPollConfig } from '../lib/documentRead'
import { todayInIndia } from '../lib/format'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  debounceConfig.ms = 5
  readPollConfig.ms = 10
  readPollConfig.limitMs = 1500
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const field = (value: string, confidence: number | null = 0.95) => ({ value, confidence })
const readOf = (over: Record<string, unknown> = {}) => ({
  id: 5,
  status: 'done',
  document_type: 'aadhaar',
  fields: {
    name: field('Ravi Kumar Singh'),
    address: field('12 Test Street, Testville'),
    date_of_birth: field('1990-05-17'),
    gender: field('male'),
  },
  ...over,
})
const card = () => new File(['x'], 'aadhaar.png', { type: 'image/png' })
const posts = (fn: ReturnType<typeof stubFetch>, path: string) =>
  fn.mock.calls
    .filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === path && (i as RequestInit | undefined)?.method === 'POST')
    .map(([, i]) => (i as RequestInit).body)

async function openNewCustomer() {
  await user.click(await screen.findByRole('button', { name: 'New customer' }))
  return screen.getByRole('form', { name: 'New customer' })
}

describe('date of birth and gender on the new customer form', () => {
  it('shows the date box and three gender buttons, and sends what was entered', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': (_u: URL, init: RequestInit) => jsonResponse(201, { customer: { ...customer, ...JSON.parse(String(init.body)) }, possible_duplicates: [] }),
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/jobs': page([]),
    })
    renderApp('/customers')
    await openNewCustomer()
    const dob = screen.getByLabelText('Date of birth (optional)') as HTMLInputElement
    expect(dob.type).toBe('date')
    expect(dob.max).toBe(todayInIndia())
    const gender = within(screen.getByRole('group', { name: 'Gender (optional)' }))
    expect(gender.getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['male', 'female', 'other'])
    await user.type(screen.getByLabelText('Name'), 'Sita Devi')
    fireEvent.change(dob, { target: { value: '1985-02-03' } })
    await user.click(gender.getByLabelText('Female'))
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await waitFor(() => expect(posts(fn, '/api/v1/customers')).toHaveLength(1))
    expect(JSON.parse(String(posts(fn, '/api/v1/customers')[0]))).toMatchObject({ name: 'Sita Devi', date_of_birth: '1985-02-03', gender: 'female', document_read_id: null })
  })

  it('rejects a date of birth in the future and sends nothing', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([]) })
    renderApp('/customers')
    await openNewCustomer()
    await user.type(screen.getByLabelText('Name'), 'Sita Devi')
    fireEvent.change(screen.getByLabelText('Date of birth (optional)'), { target: { value: '2999-01-01' } })
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    expect(await screen.findByText(/not in the future/)).toBeTruthy()
    expect(posts(fn, '/api/v1/customers')).toHaveLength(0)
  })

  it('sends null for date of birth and gender when they are left empty', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/customers': jsonResponse(201, { customer, possible_duplicates: [] }),
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/jobs': page([]),
    })
    renderApp('/customers')
    await openNewCustomer()
    await user.type(screen.getByLabelText('Name'), 'Sita Devi')
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await waitFor(() => expect(posts(fn, '/api/v1/customers')).toHaveLength(1))
    expect(JSON.parse(String(posts(fn, '/api/v1/customers')[0]))).toMatchObject({ date_of_birth: null, gender: null })
  })
})

describe('fill from document', () => {
  function routes(over: Record<string, unknown> = {}) {
    return {
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([]),
      'POST /api/v1/document-reads': jsonResponse(202, { id: 5, status: 'pending' }),
      'GET /api/v1/document-reads/5': readOf(),
      'POST /api/v1/customers': jsonResponse(201, { customer, possible_duplicates: [] }),
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/jobs': page([]),
      ...over,
    }
  }
  // A picture waits in the pages tray until "Read the document"; a PDF and a refused file do not.
  const upload = async (file = card(), tray = file.type.startsWith('image/') && file.type !== 'image/gif') => {
    await user.upload(screen.getByLabelText('Choose the document file'), file)
    if (tray) await user.click(await screen.findByRole('button', { name: 'Read the document' }))
  }

  it('offers one clear button, the card type, and a camera option that accepts photos and PDFs', async () => {
    stubFetch(routes())
    renderApp('/customers')
    await openNewCustomer()
    expect(screen.getByRole('button', { name: 'Upload a document to fill' })).toBeTruthy()
    expect(screen.getByText('Fill from a document (Aadhaar, PAN, RC or any other)')).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'Aadhaar card' })).toBeNull() // any document: no card type to choose
    const pick = screen.getByLabelText('Choose the document file') as HTMLInputElement
    expect(pick.accept).toBe('image/*,application/pdf,.pdf,.png,.jpg,.jpeg,.webp')
    // The camera is the shared "take photo" button: it opens the camera and shrinks big photos.
    const camera = screen.getByRole('button', { name: 'Take a photo of the document' })
    const input = camera.parentElement?.querySelector('input[capture]') as HTMLInputElement
    expect(input.accept).toBe('image/*')
    expect(input.getAttribute('capture')).toBe('environment')
  })

  it('shows "Reading the document", then fills empty fields and keeps the card for the customer', async () => {
    let polls = 0
    const fn = stubFetch(
      routes({
        'GET /api/v1/document-reads/5': () => (++polls < 3 ? jsonResponse(200, readOf({ status: 'pending', fields: {} })) : jsonResponse(200, readOf())),
      }),
    )
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    expect(await screen.findByText(/Reading the document/)).toBeTruthy()
    const sent = posts(fn, '/api/v1/document-reads')[0] as FormData
    expect(sent.get('document_type')).toBeNull() // no type: the server recognises the document
    expect((sent.get('file') as File).name).toBe('aadhaar.png')

    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
    expect((screen.getByLabelText('Address (optional)') as HTMLTextAreaElement).value).toBe('12 Test Street, Testville')
    expect((screen.getByLabelText('Date of birth (optional)') as HTMLInputElement).value).toBe('1990-05-17')
    expect((screen.getByLabelText('Male') as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByText(/Reading the document/)).toBeNull()
    expect(polls).toBe(3)

    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await waitFor(() => expect(posts(fn, '/api/v1/customers')).toHaveLength(1))
    expect(JSON.parse(String(posts(fn, '/api/v1/customers')[0]))).toMatchObject({
      name: 'Ravi Kumar Singh',
      date_of_birth: '1990-05-17',
      gender: 'male',
      document_read_id: 5,
    })
  })

  it('never overwrites what was typed: shows the card value with "Use this"', async () => {
    stubFetch(routes())
    renderApp('/customers')
    await openNewCustomer()
    await user.type(screen.getByLabelText('Name'), 'Ravi K')
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Address (optional)') as HTMLTextAreaElement).value).toBe('12 Test Street, Testville'))
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi K')
    expect(screen.getByText('Ravi Kumar Singh')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /Use this name from the document/ }))
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh')
    expect(screen.queryByRole('button', { name: /Use this name from the document/ })).toBeNull()
  })

  it('marks values read with confidence under 0.80 as "Please check" and not the confident ones', async () => {
    stubFetch(
      routes({
        'GET /api/v1/document-reads/5': readOf({ fields: { name: field('Ravi Kumar Singh', 0.79), address: field('12 Test Street', 0.8), date_of_birth: field('1990-05-17', null), gender: null } }),
      }),
    )
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
    const checks = screen.getAllByText(/Please check:/).map((e) => e.textContent)
    expect(checks).toHaveLength(2)
    expect(checks.join(' ')).toMatch(/name/)
    expect(checks.join(' ')).toMatch(/date of birth/)
    expect(screen.getByText(/address filled in from the document/)).toBeTruthy()
  })

  it('ignores a date of birth in the future or a gender it does not know', async () => {
    stubFetch(routes({ 'GET /api/v1/document-reads/5': readOf({ fields: { name: field('A B'), address: null, date_of_birth: field('2999-01-01'), gender: field('robot') } }) }))
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('A B'))
    expect((screen.getByLabelText('Date of birth (optional)') as HTMLInputElement).value).toBe('')
    expect(screen.getAllByRole('radio').filter((r) => (r as HTMLInputElement).checked && (r as HTMLInputElement).name === 'gender')).toHaveLength(0)
  })

  it('says so when the card could not be read and lets the person type', async () => {
    stubFetch(routes({ 'GET /api/v1/document-reads/5': readOf({ status: 'failed', fields: {} }) }))
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    expect(await screen.findByText(/The document could not be read/)).toBeTruthy()
    await user.type(screen.getByLabelText('Name'), 'Typed Name')
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Typed Name')
  })

  it('stops asking after the time limit and says reading is taking too long', async () => {
    readPollConfig.ms = 5
    readPollConfig.limitMs = 40
    let polls = 0
    stubFetch(routes({ 'GET /api/v1/document-reads/5': () => (polls++, jsonResponse(200, readOf({ status: 'pending', fields: {} }))) }))
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    expect(await screen.findByText(/Reading is taking too long/)).toBeTruthy()
    const seen = polls
    expect(seen).toBe(8)
    await new Promise((r) => setTimeout(r, 60))
    expect(polls).toBe(seen)
  })

  it('stops asking when the form goes away', async () => {
    let polls = 0
    stubFetch(routes({ 'GET /api/v1/document-reads/5': () => (polls++, jsonResponse(200, readOf({ status: 'pending', fields: {} }))), 'GET /api/v1/documents': page([]) }))
    const { router } = renderApp('/customers')
    await openNewCustomer()
    await upload()
    await waitFor(() => expect(polls).toBeGreaterThan(1))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await new Promise((r) => setTimeout(r, 20))
    const after = polls
    await new Promise((r) => setTimeout(r, 80))
    expect(polls).toBe(after)
    expect(router.state.location.pathname).toBe('/customers')
  })

  it('shows the server reason when the card is refused', async () => {
    stubFetch(routes({ 'POST /api/v1/document-reads': jsonResponse(413, { detail: 'The file is too large.' }) }))
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    expect(await screen.findByText('The file is too large.')).toBeTruthy()
  })

  it('refuses a file type that is not allowed before sending anything', async () => {
    const fn = stubFetch(routes())
    renderApp('/customers')
    await openNewCustomer()
    await upload(new File(['x'], 'card.txt', { type: 'text/plain' }))
    expect(await screen.findByText(/is not allowed/)).toBeTruthy()
    expect(posts(fn, '/api/v1/document-reads')).toHaveLength(0)
  })

  it('says a picture that cannot be opened (here a GIF jsdom cannot decode) cannot be read, and sends nothing', async () => {
    const fn = stubFetch(routes())
    renderApp('/customers')
    await openNewCustomer()
    await upload(new File(['x'], 'card.gif', { type: 'image/gif' }))
    expect(await screen.findByText("This picture can't be read. Send it as JPG or PNG, or take a photo of the document instead.")).toBeTruthy()
    expect(posts(fn, '/api/v1/document-reads')).toHaveLength(0)
  })

  it('tells the person when the uploaded card expired (404) and saves without it only after they confirm', async () => {
    let n = 0
    const fn = stubFetch(
      routes({
        'POST /api/v1/customers': (_u: URL, init: RequestInit) => {
          n += 1
          return JSON.parse(String(init.body)).document_read_id !== null
            ? jsonResponse(404, { detail: 'Document read not found.' })
            : jsonResponse(201, { customer, possible_duplicates: [] })
        },
      }),
    )
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    expect(await screen.findByRole('heading', { name: /document can no longer be attached/ })).toBeTruthy()
    expect(n).toBe(1) // nothing was resent on its own
    await user.click(screen.getByRole('button', { name: 'Save without the document' }))
    await waitFor(() => expect(n).toBe(2))
    const last = JSON.parse(String(posts(fn, '/api/v1/customers')[1]))
    expect(last.document_read_id).toBeNull()
    expect(last.name).toBe('Ravi Kumar Singh')
  })

  it('409 "already used" never says nothing was saved, offers to find the customer, and does not offer a blind save', async () => {
    const fn = stubFetch(
      routes({
        'POST /api/v1/customers': jsonResponse(409, { detail: 'This card was already used.' }),
        'GET /api/v1/customers': page([customerSummary]),
      }),
    )
    renderApp('/customers')
    await openNewCustomer()
    await user.type(screen.getByLabelText('Mobile number'), '98765 43210')
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await screen.findByRole('heading', { name: /already saved with a customer/ })
    expect(document.body.textContent).not.toMatch(/Nothing has been saved yet/)
    expect(screen.queryByRole('button', { name: 'Save without the document' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Find the customer' }))
    expect(await screen.findByText(/customer ID 7/)).toBeTruthy()
    const search = fn.mock.calls.map(([u]) => new URL(String(u), 'http://localhost')).find((u) => u.pathname === '/api/v1/customers' && u.searchParams.has('search'))
    expect(search?.searchParams.get('search')).toBe('98765 43210')
    await user.click(screen.getByRole('button', { name: /Use this customer/ }))
    expect(await screen.findByRole('heading', { name: 'Ravi Kumar' })).toBeTruthy()
    expect(posts(fn, '/api/v1/customers')).toHaveLength(1)
  })

  it('409 "already used": going back clears the card notes', async () => {
    stubFetch(routes({ 'POST /api/v1/customers': jsonResponse(409, { detail: 'used' }) }))
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await screen.findByRole('heading', { name: /already saved with a customer/ })
    await user.click(screen.getByRole('button', { name: 'Go back and edit' }))
    await screen.findByRole('button', { name: 'Save customer' })
    expect(screen.queryByText(/filled in from the document/)).toBeNull()
  })

  it('"Save without the document" always sends allow_duplicate false, even after "create anyway"', async () => {
    const bodies: Record<string, unknown>[] = []
    stubFetch(
      routes({
        'POST /api/v1/customers': (_u: URL, init: RequestInit) => {
          const b = JSON.parse(String(init.body))
          bodies.push(b)
          if (bodies.length === 1) return jsonResponse(409, { detail: 'dup', possible_duplicates: [customerSummary] })
          if (b.document_read_id !== null) return jsonResponse(404, { detail: 'gone' })
          return jsonResponse(201, { customer, possible_duplicates: [] })
        },
      }),
    )
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await user.click(await screen.findByRole('button', { name: /create anyway/ }))
    await user.click(await screen.findByRole('button', { name: 'Save without the document' }))
    await waitFor(() => expect(bodies).toHaveLength(3))
    expect(bodies[1]).toMatchObject({ allow_duplicate: true, document_read_id: 5 })
    expect(bodies[2]).toMatchObject({ allow_duplicate: false, document_read_id: null })
  })

  it('a failed second upload never attaches the first card', async () => {
    let n = 0
    const fn = stubFetch(
      routes({
        'POST /api/v1/document-reads': () => (++n === 1 ? jsonResponse(202, { id: 5, status: 'pending' }) : jsonResponse(413, { detail: 'The file is too large.' })),
      }),
    )
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
    await upload(new File(['y'], 'other.png', { type: 'image/png' }))
    expect(await screen.findByText('The file is too large.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Do not keep the document' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await waitFor(() => expect(posts(fn, '/api/v1/customers')).toHaveLength(1))
    expect(JSON.parse(String(posts(fn, '/api/v1/customers')[0])).document_read_id).toBeNull()
  })

  it('keeps Save switched off with a clear message while the card is being read', async () => {
    let done = false
    const fn = stubFetch(routes({ 'GET /api/v1/document-reads/5': () => jsonResponse(200, done ? readOf() : readOf({ status: 'pending', fields: {} })) }))
    renderApp('/customers')
    await openNewCustomer()
    await user.type(screen.getByLabelText('Name'), 'Typed')
    await upload()
    await screen.findByText(/Reading the document/)
    const save = screen.getByRole('button', { name: 'Save customer' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(screen.getByText('Wait for the document to finish reading.')).toBeTruthy()
    done = true
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save customer' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.queryByText('Wait for the document to finish reading.')).toBeNull()
    expect(posts(fn, '/api/v1/customers')).toHaveLength(0)
  })

  it('warns that the card is not attached when an existing customer is chosen instead', async () => {
    stubFetch(routes({ 'POST /api/v1/customers': jsonResponse(409, { detail: 'dup', possible_duplicates: [customerSummary] }) }))
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await user.click(await screen.findByRole('button', { name: /Use this customer/ }))
    expect(await screen.findByText(/not attached to Ravi Kumar/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Use this customer anyway' }))
    expect(await screen.findByRole('heading', { name: 'Ravi Kumar' })).toBeTruthy()
  })

  it('reads any document: says "Read as: Driving licence", fills mobile and email, and marks unsure values', async () => {
    // The shape the server gives for a recognised licence with contact details (document_type is what it was read as).
    const licence = readOf({
      document_type: 'driving_licence',
      fields: {
        name: field('Asha Testcase', 0.79),
        address: field('12 2nd Cross, Test Layout Testpur 560001', 0.79),
        date_of_birth: field('1991-08-14'),
        gender: null,
        mobile: field('9876543210'),
        email: field('asha.test@example.com', 0.7),
      },
    })
    const fn = stubFetch(routes({ 'GET /api/v1/document-reads/5': licence }))
    renderApp('/customers')
    await openNewCustomer()
    expect(screen.getByText('Fill from a document (Aadhaar, PAN, RC or any other)')).toBeTruthy()
    await upload(new File(['x'], 'licence.pdf', { type: 'application/pdf' }))
    expect(await screen.findByText(/Read as: Driving licence/)).toBeTruthy()
    const sent = posts(fn, '/api/v1/document-reads')[0] as FormData
    expect(sent.has('document_type')).toBe(false)
    expect((sent.get('file') as File).name).toBe('licence.pdf')
    expect((screen.getByLabelText('Mobile number') as HTMLInputElement).value).toBe('9876543210')
    expect((screen.getByLabelText('Email (optional)') as HTMLInputElement).value).toBe('asha.test@example.com')
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Asha Testcase')
    expect((screen.getByLabelText('Date of birth (optional)') as HTMLInputElement).value).toBe('1991-08-14')
    const checks = screen.getAllByText(/Please check:/).map((e) => e.textContent).join(' ')
    expect(checks).toMatch(/name/)
    expect(checks).toMatch(/address/)
    expect(checks).toMatch(/email/)
    expect(checks).not.toMatch(/mobile number/)
    expect(screen.getByText(/3 values need checking/)).toBeTruthy()
    // Notes stay empty, and saving sends the read id.
    expect((screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement).value).toBe('')
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await waitFor(() => expect(posts(fn, '/api/v1/customers')).toHaveLength(1))
    expect(JSON.parse(String(posts(fn, '/api/v1/customers')[0]))).toMatchObject({
      name: 'Asha Testcase',
      phone: '9876543210',
      email: 'asha.test@example.com',
      document_read_id: 5,
    })
  })

  it('fills the owner from an RC and says that its vehicle is added too', async () => {
    const rc = readOf({
      document_type: 'rc',
      fields: { name: field('RICARDO TESTCASE', 0.79), address: field('12 TEST WADDO MAPUSA GOA 403507', 0.79), date_of_birth: null, gender: null },
    })
    const fn = stubFetch(routes({ 'GET /api/v1/document-reads/5': rc }))
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    const said = await screen.findByText(/Read as: RC/)
    expect(said.textContent).toMatch(/2 values need checking\. The name is the vehicle owner\u2019s\. The vehicle is added to the customer too\. The document will be saved/)
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('RICARDO TESTCASE')
    await user.type(screen.getByLabelText('Mobile number'), '9876543210')
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await waitFor(() => expect(posts(fn, '/api/v1/customers')).toHaveLength(1))
    expect(JSON.parse(String(posts(fn, '/api/v1/customers')[0]))).toMatchObject({ name: 'RICARDO TESTCASE', document_read_id: 5 })
  })

  it.each([
    ['insurance', /The name is the vehicle owner/, true],
    ['aadhaar', /The name is the vehicle owner/, false],
  ])('says whose name is on it: %s', async (type, text, shown) => {
    stubFetch(routes({ 'GET /api/v1/document-reads/5': readOf({ document_type: type }) }))
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    const said = await screen.findByText(/Read as:/)
    expect(text.test(said.textContent ?? '')).toBe(shown)
    expect(said.textContent).not.toMatch(/The vehicle is added/) // only an RC makes a vehicle
  })

  it('names an unrecognised document "Other document" and does not overwrite a typed mobile number', async () => {
    stubFetch(
      routes({
        'GET /api/v1/document-reads/5': readOf({
          document_type: 'other',
          fields: { name: null, address: null, date_of_birth: null, gender: null, mobile: field('9876543210'), email: field('ravi.test@example.com') },
        }),
      }),
    )
    renderApp('/customers')
    await openNewCustomer()
    await user.type(screen.getByLabelText('Mobile number'), '9123456780')
    await upload()
    expect(await screen.findByText(/Read as: Other document/)).toBeTruthy()
    await waitFor(() => expect((screen.getByLabelText('Email (optional)') as HTMLInputElement).value).toBe('ravi.test@example.com'))
    expect((screen.getByLabelText('Mobile number') as HTMLInputElement).value).toBe('9123456780')
    await user.click(screen.getByRole('button', { name: /Use this mobile number from the document/ }))
    expect((screen.getByLabelText('Mobile number') as HTMLInputElement).value).toBe('9876543210')
  })

  it('tries a failed poll again a couple of times before giving up', async () => {
    let polls = 0
    stubFetch(
      routes({
        'GET /api/v1/document-reads/5': () => {
          polls += 1
          return polls <= 2 ? jsonResponse(500, { detail: 'blip' }) : jsonResponse(200, readOf())
        },
      }),
    )
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
    expect(polls).toBe(3)
  })

  it('says how many values need checking, and the notes are plain text', async () => {
    stubFetch(routes({ 'GET /api/v1/document-reads/5': readOf({ fields: { name: field('Ravi', 0.5), address: null, date_of_birth: null, gender: null } }) }))
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    expect(await screen.findByText(/1 value needs checking/)).toBeTruthy()
    const note = screen.getByText(/Please check: name/)
    expect(note.getAttribute('role')).toBeNull()
  })

  it('"Do not keep the document" sends no document_read_id', async () => {
    const fn = stubFetch(routes())
    renderApp('/customers')
    await openNewCustomer()
    await upload()
    await user.click(await screen.findByRole('button', { name: 'Do not keep the document' }))
    await user.click(screen.getByRole('button', { name: 'Save customer' }))
    await waitFor(() => expect(posts(fn, '/api/v1/customers')).toHaveLength(1))
    expect(JSON.parse(String(posts(fn, '/api/v1/customers')[0])).document_read_id).toBeNull()
  })

  it('is also on the New Job "new customer" form', async () => {
    stubFetch({
      ...routes(),
      'GET /api/v1/services': [service],
      'GET /api/v1/service-categories': [category],
    })
    renderApp('/jobs/new')
    await user.click(await screen.findByRole('button', { name: 'Create new customer' }))
    expect(screen.getByRole('button', { name: 'Upload a document to fill' })).toBeTruthy()
    expect(screen.getByLabelText('Date of birth (optional)')).toBeTruthy()
    await upload()
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ravi Kumar Singh'))
  })
})

describe('customers list and detail', () => {
  const regular = { ...customerSummary, id: 7, name: 'Ravi Kumar', visit_count: 12, last_visit_at: '2026-12-10T05:00:00Z' }
  const other = { ...customerSummary, id: 8, name: 'Sita Devi', phone: '12345', phone_masked: '12345', visit_count: 0, last_visit_at: null }

  it('sorts regular customers first by default and the Sort select changes the request', async () => {
    const sorts: (string | null)[] = []
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': (url: URL) => {
        sorts.push(url.searchParams.get('sort'))
        return jsonResponse(200, page([regular, other]))
      },
    })
    const { router } = renderApp('/customers')
    await screen.findByRole('row', { name: /Ravi Kumar/ })
    expect(sorts[0]).toBe('regular')
    const select = screen.getByLabelText('Sort') as HTMLSelectElement
    expect([...select.options].map((o) => o.textContent)).toEqual(['Regular customers first', 'Name A–Z', 'Newest'])
    await user.selectOptions(select, 'name')
    await waitFor(() => expect(sorts).toContain('name'))
    expect(router.state.location.search).toContain('sort=name')
    await user.selectOptions(screen.getByLabelText('Sort'), 'recent')
    await waitFor(() => expect(sorts).toContain('recent'))
    await user.selectOptions(screen.getByLabelText('Sort'), 'regular')
    await waitFor(() => expect(sorts[sorts.length - 1]).toBe('regular'))
    expect(router.state.location.search).not.toContain('sort')
  })

  it('shows the sample columns, and WhatsApp, New job and Documents as small row buttons that do not open the customer', async () => {
    const withExtras = { ...regular, balance_due: '0.00', open_job_count: 2, vehicle_registration: 'KA01AB1234' }
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([withExtras, other]) })
    const { router } = renderApp('/customers')
    const row = await screen.findByRole('row', { name: /Ravi Kumar/ })
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Customer', 'Mobile number', 'Vehicle', 'Open jobs', 'Balance due', 'Actions'])
    const cells = within(row).getAllByRole('cell').map((c) => c.textContent)
    expect(cells.slice(0, 5)).toEqual(['Ravi Kumar', '9876543210', 'KA01AB1234', '2', '₹0.00'])
    expect(cells.join(' ')).not.toContain('10-12-2026')
    const docs = within(row).getByRole('link', { name: 'Documents: Ravi Kumar' })
    expect(docs.getAttribute('href')).toMatch(/^\/customers\/\d+\?tab=documents$/)
    expect(within(row).getByRole('link', { name: 'New job: Ravi Kumar' }).getAttribute('href')).toBe('/jobs/new?customer_id=7')
    const wa = within(row).getByRole('link', { name: /WhatsApp/ })
    expect(wa.getAttribute('href')).toBe('https://wa.me/919876543210')
    expect(wa.getAttribute('target')).toBe('_blank')
    expect(wa.getAttribute('rel')).toContain('noopener')
    wa.addEventListener('click', (e) => e.preventDefault())
    await user.click(wa)
    expect(router.state.location.pathname).toBe('/customers')
    // No valid number: no WhatsApp button, a plain note instead. Fields the server does not send show a dash.
    const bad = screen.getByRole('row', { name: /Sita Devi/ })
    expect(within(bad).queryByRole('link', { name: /WhatsApp/ })).toBeNull()
    expect(within(bad).getByText('No WhatsApp')).toBeTruthy()
    expect(within(bad).getAllByRole('cell').map((c) => c.textContent).slice(2, 4)).toEqual(['—', '—'])
  })

  it('opens the customer when anywhere on the row is clicked', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([regular]), 'GET /api/v1/customers/7': customer, 'GET /api/v1/jobs': page([]) })
    const { router } = renderApp('/customers')
    const row = await screen.findByRole('row', { name: /Ravi Kumar/ })
    await user.click(within(row).getAllByRole('cell')[3])
    expect(router.state.location.pathname).toBe('/customers/7')
  })

  const detail = { ...customer, date_of_birth: '1990-05-17', gender: 'female', visit_count: 4, last_visit_at: '2026-12-01T05:00:00Z' }
  const detailRoutes = (over: Record<string, unknown> = {}) => ({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/customers/7': detail,
    'GET /api/v1/jobs': page([]),
    ...over,
  })

  it('shows date of birth with age, gender, visits and a WhatsApp button on the detail page', async () => {
    stubFetch(detailRoutes())
    renderApp('/customers/7')
    expect(await screen.findByText('17-05-1990')).toBeTruthy()
    const today = todayInIndia()
    const [y, m, d] = today.split('-').map(Number)
    const age = y - 1990 - (m < 5 || (m === 5 && d < 17) ? 1 : 0)
    expect(screen.getByText(`(age ${age})`)).toBeTruthy()
    expect(screen.getByText('Female')).toBeTruthy()
    expect(screen.getByText(/last visit 01-12-2026/)).toBeTruthy()
    const wa = screen.getByRole('link', { name: /WhatsApp/ })
    expect(wa.getAttribute('href')).toBe('https://wa.me/919876543210')
    expect(wa.getAttribute('target')).toBe('_blank')
  })

  it('edits date of birth and gender, showing readable values in the confirmation', async () => {
    const patches: unknown[] = []
    stubFetch(
      detailRoutes({
        'PATCH /api/v1/customers/7': (_u: URL, init: RequestInit) => {
          patches.push(JSON.parse(String(init.body)))
          return jsonResponse(200, { ...detail, gender: 'other', date_of_birth: null })
        },
      }),
    )
    renderApp('/customers/7')
    await user.click(await screen.findByRole('button', { name: 'Edit details' }))
    expect((screen.getByLabelText('Date of birth (optional)') as HTMLInputElement).value).toBe('1990-05-17')
    expect((screen.getByLabelText('Female') as HTMLInputElement).checked).toBe(true)
    await user.click(screen.getByLabelText('Other'))
    await user.clear(screen.getByLabelText('Date of birth (optional)'))
    await user.click(screen.getByRole('button', { name: 'Review changes' }))
    const confirm = await screen.findByRole('heading', { name: 'Confirm these changes' })
    const box = confirm.closest('section') as HTMLElement
    expect(within(box).getByText(/Female to Other/)).toBeTruthy()
    expect(within(box).getByText(/17-05-1990 to \(empty\)/)).toBeTruthy()
    await user.click(within(box).getByRole('button', { name: 'Confirm and save' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toEqual({ date_of_birth: null, gender: 'other' })
  })
})

describe('birthdays on Home', () => {
  const dashRoutes = (birthdays: object, over: Record<string, unknown> = {}) => ({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/dashboard': {
      as_of: '2026-12-13',
      scope: 'all',
      jobs: { open: { pending: 0 }, due_today: 0, overdue: 0, follow_ups_due: 0, created_today: 0, completed_today: 0, created_this_month: 0, completed_this_month: 0, cancelled_this_month: 0 },
      recent_jobs: [],
      unassigned_open_jobs: null,
      workload: null,
    },
    'GET /api/v1/work-queue': { documents_to_review: 0, jobs_missing_documents: 0, jobs_processing: 0, jobs_ready_to_submit: 0, jobs_follow_up_due: 0, jobs_overdue: 0, jobs_due_today: 0, vehicle_readings_to_check: 0, reminders_to_send: 0, unread_notifications: 0, jobs_with_balance_due: 0, unassigned_jobs: null, jobs_overpaid: null },
    'GET /api/v1/customers/birthdays': birthdays,
    ...over,
  })

  it('lists today\'s birthdays with name, age, phone and a green WhatsApp button that opens in a new tab', async () => {
    stubFetch(
      dashRoutes({
        on: '2026-12-13',
        items: [
          { id: 7, name: 'Ravi Kumar', phone: '9876543210', date_of_birth: '1990-12-13', age: 36, whatsapp_url: 'https://wa.me/919876543210?text=Happy%20birthday' },
          { id: 8, name: 'Sita Devi', phone: '12345', date_of_birth: '1980-12-13', age: 46, whatsapp_url: null },
        ],
      }),
    )
    renderApp('/')
    const card = (await screen.findByRole('heading', { name: 'Birthdays today' })).closest('section') as HTMLElement
    expect(await within(card).findByText(/turns 36 today/)).toBeTruthy()
    expect(within(card).getByText('9876543210')).toBeTruthy()
    const wish = within(card).getByRole('link', { name: /Send wishes on WhatsApp/ })
    expect(wish.getAttribute('href')).toBe('https://wa.me/919876543210?text=Happy%20birthday')
    expect(wish.getAttribute('target')).toBe('_blank')
    expect(wish.getAttribute('rel')).toContain('noopener')
    expect(wish.className).toContain('btn-whatsapp')
    expect(within(card).getAllByRole('link', { name: /Send wishes/ })).toHaveLength(1)
    expect(within(card).getByText(/No WhatsApp/)).toBeTruthy()
  })

  it('says "No birthdays today" compactly', async () => {
    stubFetch(dashRoutes({ on: '2026-12-13', items: [] }))
    renderApp('/')
    expect(await screen.findByText('No birthdays today.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Send wishes/ })).toBeNull()
  })

  it('a birthdays notification leads to the card on Home', async () => {
    const note = { id: 3, kind: 'birthdays', reminder_id: null, title: '2 birthdays today', body: 'Ravi, Sita', created_at: '2026-12-13T02:00:00Z', read_at: null, occurrences: 1 }
    stubFetch({
      ...dashRoutes({ on: '2026-12-13', items: [] }),
      'GET /api/v1/notifications': { ...page([note]), unread: 1 },
    })
    const { router } = renderApp('/notifications')
    const link = await screen.findByRole('link', { name: /Open birthdays/ })
    expect(link.getAttribute('href')).toBe('/#birthdays')
    await user.click(link)
    expect(router.state.location.pathname).toBe('/')
    expect(router.state.location.hash).toBe('#birthdays')
    expect(document.getElementById('birthdays')).toBeTruthy()
  })
})

describe('birthday greeting settings', () => {
  const saved = { template: 'Happy birthday {name}!', is_default: false, updated_at: '2026-12-01T05:00:00Z', updated_by: { id: 1, name: 'Asha Admin' } }

  it('is in the More menu for admins only', async () => {
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/settings/birthday-greeting': saved })
    renderApp('/settings')
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy()
    await user.click(screen.getAllByRole('button', { name: 'More' })[0])
    expect(screen.getAllByRole('link', { name: 'Settings' }).length).toBeGreaterThan(0)
  })

  it('turns employees away and never asks for the greeting', async () => {
    const fn = stubFetch({ 'GET /api/v1/auth/me': employeeUser })
    renderApp('/settings')
    expect(await screen.findByRole('heading', { name: 'Admins only' })).toBeTruthy()
    expect(fn.mock.calls.some(([u]) => String(u).includes('birthday-greeting'))).toBe(false)
    await user.click(screen.getAllByRole('button', { name: 'More' })[0])
    expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull()
  })

  it('shows a live preview with a sample name, validates {name} and length, and saves', async () => {
    const puts: unknown[] = []
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/settings/birthday-greeting': saved,
      'PUT /api/v1/settings/birthday-greeting': (_u: URL, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        puts.push(body)
        return jsonResponse(200, { ...saved, template: body.template })
      },
    })
    renderApp('/settings')
    const box = (await screen.findByLabelText('Message')) as HTMLTextAreaElement
    expect(box.value).toBe('Happy birthday {name}!')
    expect(screen.getByLabelText('Preview').textContent).toBe('Happy birthday Ravi Kumar!')

    await user.clear(box)
    await user.type(box, 'Best wishes')
    expect(screen.getByLabelText('Preview').textContent).toBe('Best wishes')
    await user.click(screen.getByRole('button', { name: 'Save greeting' }))
    expect(await screen.findByText(/Include \{name\}/)).toBeTruthy()
    expect(puts).toHaveLength(0)

    fireEvent.change(box, { target: { value: `{name} ${'x'.repeat(500)}` } })
    await user.click(screen.getByRole('button', { name: 'Save greeting' }))
    expect(await screen.findByText(/500 characters or fewer/)).toBeTruthy()
    expect(puts).toHaveLength(0)

    fireEvent.change(box, { target: { value: '   ' } })
    await user.click(screen.getByRole('button', { name: 'Save greeting' }))
    expect(await screen.findByText('Write the message.')).toBeTruthy()

    fireEvent.change(box, { target: { value: 'Dear {name}, many happy returns, {name}!' } })
    expect(screen.getByLabelText('Preview').textContent).toBe('Dear Ravi Kumar, many happy returns, Ravi Kumar!')
    await user.click(screen.getByRole('button', { name: 'Save greeting' }))
    expect(await screen.findByText('Birthday greeting saved.')).toBeTruthy()
    expect(puts).toEqual([{ template: 'Dear {name}, many happy returns, {name}!' }])
  })

  it('shows the server reason when saving fails', async () => {
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/settings/birthday-greeting': saved,
      'PUT /api/v1/settings/birthday-greeting': jsonResponse(422, { detail: 'Template must contain {name}.' }),
    })
    renderApp('/settings')
    await screen.findByLabelText('Message')
    await user.click(screen.getByRole('button', { name: 'Save greeting' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Template must contain {name}.')
  })
})
