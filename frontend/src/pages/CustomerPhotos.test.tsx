import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { customer, customerSummary, page } from '../test/fixtures'
import { fileOf, stubPictureDecoding, stubUndecodable } from '../test/pictures'

const user = userEvent.setup({ applyAccept: false })
const PHOTO = '/api/v1/customers/7/photo'

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const picture = (root: HTMLElement) => root.querySelector('[data-testid="customer-photo"] img')
const drawing = (root: HTMLElement) => root.querySelector('[data-testid="customer-photo"] svg')

function customerPage(over: object = {}, routes: Record<string, unknown> = {}) {
  const fetchMock = stubFetch({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/customers/7': { ...customer, photo_version: null, photo_pending: false, ...over },
    'GET /api/v1/payments/dues': page([]),
    'GET /api/v1/document-types': [],
    'GET /api/v1/customers/7/documents': page([]),
    ...routes,
  } as Record<string, object>)
  renderApp('/customers/7?tab=documents')
  return fetchMock
}

const openWindow = async (name: string) => {
  await user.click(await screen.findByRole('button', { name }))
  return screen.findByRole('dialog', { name: 'Profile picture' })
}
const choose = (dialog: HTMLElement, file: File) => user.upload(within(dialog).getByLabelText('Picture file'), file)

describe('customers list', () => {
  it('shows the picture on the left of the name, or one person when there is none', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers': page([
        { ...customerSummary, photo_version: 12 },
        { ...customerSummary, id: 8, name: 'Asha Naik', photo_version: null },
      ]),
    })
    renderApp('/customers')
    const withPicture = await screen.findByRole('row', { name: /Ravi Kumar/ })
    expect(picture(withPicture)?.getAttribute('src')).toContain('/api/v1/customers/7/photo?v=12')
    // The name is next to it, so it is not read out twice.
    expect(picture(withPicture)?.getAttribute('alt')).toBe('')
    const photo = within(withPicture).getByTestId('customer-photo')
    const name = within(withPicture).getByRole('link', { name: 'Ravi Kumar' })
    expect(photo.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const without = screen.getByRole('row', { name: /Asha Naik/ })
    expect(picture(without)).toBeNull()
    expect(drawing(without)?.getAttribute('aria-hidden')).toBe('true')
  })

  it('shows one person when the picture cannot be loaded', async () => {
    stubFetch({ 'GET /api/v1/auth/me': employeeUser, 'GET /api/v1/customers': page([{ ...customerSummary, photo_version: 12 }]) })
    renderApp('/customers')
    const row = await screen.findByRole('row', { name: /Ravi Kumar/ })
    fireEvent.error(picture(row) as Element)
    expect(picture(row)).toBeNull()
    expect(drawing(row)).toBeTruthy()
  })
})

describe('customer page', () => {
  it('shows the picture above the name', async () => {
    customerPage({ photo_version: 12 })
    const heading = await screen.findByRole('heading', { level: 1, name: 'Ravi Kumar' })
    const photo = screen.getByTestId('customer-photo')
    expect(photo.querySelector('img')?.getAttribute('src')).toContain('/photo?v=12')
    expect(photo.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Change profile picture' })).toBeTruthy()
    // The owner does not want the customer's number under the picture.
    expect([...document.querySelectorAll('.job-head dt')].map((dt) => dt.textContent)).toEqual(['Mobile number', 'Visits'])
  })

  it('uploads a chosen picture and shows it at once', async () => {
    const sent: File[] = []
    stubPictureDecoding({ width: 800, height: 1000 })
    customerPage(
      {},
      {
        [`PUT ${PHOTO}`]: (_u: URL, init: RequestInit) => {
          sent.push((init.body as FormData).get('file') as File)
          return jsonResponse(200, { ...customer, photo_version: 21, photo_pending: false })
        },
      },
    )
    const dialog = await openWindow('Add profile picture')
    expect(within(dialog).queryByRole('button', { name: 'Remove' })).toBeNull()
    await choose(dialog, fileOf('jpeg', 'me.jpg', 'image/jpeg'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent.map((f) => f.type)).toEqual(['image/jpeg'])
    expect(screen.getByTestId('customer-photo').querySelector('img')?.getAttribute('src')).toContain('/photo?v=21')
  })

  it('makes a big phone photo smaller, and turns other pictures into JPEG', async () => {
    const sent: File[] = []
    const canvas = stubPictureDecoding({ width: 6000, height: 8000, outSize: 5 })
    customerPage(
      {},
      {
        [`PUT ${PHOTO}`]: (_u: URL, init: RequestInit) => {
          sent.push((init.body as FormData).get('file') as File)
          return jsonResponse(422, { detail: 'The image could not be read.' })
        },
      },
    )
    const dialog = await openWindow('Add profile picture')
    await choose(dialog, fileOf('jpeg', 'big.jpg', 'image/jpeg'))
    await within(dialog).findByRole('alert')
    await choose(dialog, fileOf('webp', 'whatsapp.webp', 'image/webp'))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent.map((f) => f.type)).toEqual(['image/jpeg', 'image/jpeg'])
    expect(Math.max(...canvas.saved[0])).toBe(2500)
    canvas.restore()
  })

  it('says what is wrong with a file that is not a picture, without sending it', async () => {
    stubUndecodable()
    const fetchMock = customerPage()
    const dialog = await openWindow('Add profile picture')
    for (const file of [fileOf('pdf', 'card.pdf', 'application/pdf'), fileOf('heic', 'phone.heic', 'image/heic')]) {
      await choose(dialog, file)
      expect((await within(dialog).findByRole('alert')).textContent).toContain('Choose a picture (JPG or PNG).')
    }
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
  })

  it.each([
    [413, 'That picture is too big.'],
    [422, "That file can't be used."],
    [404, 'Customer not found.'],
  ])('explains a refusal (%s) and stays open', async (status, message) => {
    stubPictureDecoding()
    customerPage({}, { [`PUT ${PHOTO}`]: () => jsonResponse(status, { detail: 'Customer not found.' }) })
    const dialog = await openWindow('Add profile picture')
    await choose(dialog, fileOf('png', 'me.png', 'image/png'))
    expect((await within(dialog).findByRole('alert')).textContent).toContain(message)
  })

  it('removes the picture', async () => {
    customerPage({ photo_version: 12 }, { [`DELETE ${PHOTO}`]: { ...customer, photo_version: null, photo_pending: false } })
    const dialog = await openWindow('Change profile picture')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByTestId('customer-photo').getAttribute('data-photo')).toBe('no')
    expect(screen.getByRole('button', { name: 'Add profile picture' })).toBeTruthy()
  })

  it('waits for the photo on the document and shows it when it is found', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let found = false
    let asked = 0
    customerPage(
      {},
      {
        'GET /api/v1/customers/7': () => {
          asked += 1
          return jsonResponse(200, { ...customer, photo_version: found ? 30 : null, photo_pending: !found })
        },
      },
    )
    expect(await screen.findByText('Looking for the photo on the document...')).toBeTruthy()
    found = true
    await vi.advanceTimersByTimeAsync(2100)
    await waitFor(() => expect(screen.getByTestId('customer-photo').getAttribute('data-photo')).toBe('yes'))
    expect(screen.queryByText('Looking for the photo on the document...')).toBeNull()
    const before = asked
    await vi.advanceTimersByTimeAsync(10_000)
    expect(asked).toBe(before)
  })

  it('stops asking after a while when no picture comes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let asked = 0
    customerPage(
      {},
      {
        'GET /api/v1/customers/7': () => {
          asked += 1
          return jsonResponse(200, { ...customer, photo_version: null, photo_pending: true })
        },
      },
    )
    await screen.findByText('Looking for the photo on the document...')
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(asked).toBe(60)
  })
})
