import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, renderApp, renderWithProviders, stubFetch } from '../test/utils'
import { customer } from '../test/fixtures'
import { SIGNATURES, UNREADABLE, fileOf, headOf, stubPictureDecoding, stubSlowDecoding, stubUndecodable } from '../test/pictures'
import { LogoPicker } from '../components/LogoPicker'
import { UPLOAD_HINT } from '../lib/files'
import { FillFromDocument } from '../components/FillFromDocument'
import { ReasonDialog } from '../components/ReasonDialog'
import { TakePhotoButton } from '../components/TakePhotoButton'

// WhatsApp and gallery pictures: every place a file can be chosen gets them ready
// for the server (PDF, PNG and JPEG with a matching name) before sending.

const user = userEvent.setup({ applyAccept: false })
const restores: (() => void)[] = []
const decoding = () => {
  const stub = stubPictureDecoding()
  restores.push(stub.restore)
  return stub
}
const slowDecoding = () => {
  const stub = stubSlowDecoding()
  restores.push(stub.restore)
  return stub
}

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => {
  vi.unstubAllGlobals()
  restores.splice(0).forEach((r) => r())
})

const ACCEPT = 'image/*,application/pdf,.pdf,.png,.jpg,.jpeg,.webp'

describe('customer page: Upload a document', () => {
  function setup() {
    const sent: File[] = []
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/customers/7/documents': [],
      'GET /api/v1/document-types': [],
      'POST /api/v1/customers/7/documents': (_u: URL, init: RequestInit) => {
        sent.push((init.body as FormData).get('file') as File)
        return jsonResponse(201, { id: 1 })
      },
    })
    return { fn, sent }
  }

  it('offers every gallery photo and PDF', async () => {
    setup()
    renderApp('/customers/7?tab=documents')
    expect((await screen.findByLabelText('File') as HTMLInputElement).accept).toBe(ACCEPT)
  })

  it('sends a WhatsApp JPEG with no extension as <name>.jpg, same bytes', async () => {
    decoding()
    const { sent } = setup()
    renderApp('/customers/7?tab=documents')
    await user.upload(await screen.findByLabelText('File'), fileOf('jpeg', 'IMG-20261219-WA0003', ''))
    await user.click(await screen.findByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect([sent[0].name, sent[0].type]).toEqual(['IMG-20261219-WA0003.jpg', 'image/jpeg'])
    expect(await headOf(sent[0])).toEqual([...SIGNATURES.jpeg])
    expect(await screen.findByText('IMG-20261219-WA0003.jpg was uploaded. It will be read automatically.')).toBeTruthy()
  })

  it('turns a WebP picture into JPEG before sending', async () => {
    decoding()
    const { sent } = setup()
    renderApp('/customers/7?tab=documents')
    await user.upload(await screen.findByLabelText('File'), fileOf('webp', 'IMG-WA0009.webp', 'image/webp'))
    await user.click(await screen.findByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect([sent[0].name, sent[0].type]).toEqual(['IMG-WA0009.jpg', 'image/jpeg'])
  })

  it('says the picture cannot be read and sends nothing when the browser cannot open it', async () => {
    stubUndecodable()
    const { sent } = setup()
    renderApp('/customers/7?tab=documents')
    await user.upload(await screen.findByLabelText('File'), fileOf('heic', 'IMG_4321.HEIC', 'image/heic'))
    expect((await screen.findByText(UNREADABLE)).getAttribute('role')).toBe('alert')
    expect(sent).toHaveLength(0)
  })
})

describe('Fill from a document (new customer and add vehicle)', () => {
  function setup() {
    const sent: File[] = []
    stubFetch({
      'POST /api/v1/document-reads': (_u: URL, init: RequestInit) => {
        sent.push((init.body as FormData).get('file') as File)
        return jsonResponse(202, { id: 9, status: 'pending' })
      },
      'GET /api/v1/document-reads/9': { id: 9, status: 'pending' },
    })
    return sent
  }

  it.each(['person', 'vehicle'] as const)('%s: offers every photo and PDF, and sends a HEIC from the gallery as JPEG', async (mode) => {
    decoding()
    const sent = setup()
    renderWithProviders(<FillFromDocument mode={mode} onRead={() => {}} onDiscard={() => {}} />)
    const pick = screen.getByLabelText(mode === 'vehicle' ? 'Choose the vehicle document file' : 'Choose the document file') as HTMLInputElement
    expect(pick.accept).toBe(ACCEPT)
    await user.upload(pick, fileOf('heic', 'IMG_0042.HEIC', 'image/heic'))
    await user.click(await screen.findByRole('button', { name: 'Read the document' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect([sent[0].name, sent[0].type]).toEqual(['IMG_0042.jpg', 'image/jpeg'])
  })

  it('keeps the pictures in the tray when sending fails, so nothing has to be photographed again', async () => {
    decoding()
    stubFetch({ 'POST /api/v1/document-reads': jsonResponse(503, { detail: 'Try again later.' }) })
    renderWithProviders(<FillFromDocument onRead={() => {}} onDiscard={() => {}} />)
    await user.upload(screen.getByLabelText('Choose the document file'), fileOf('png', 'front.png', 'image/png'))
    await user.click(await screen.findByRole('button', { name: 'Read the document' }))
    expect(await screen.findByText(/Try again later|Something went wrong/)).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Pages of this document' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Read the document' })).toBeTruthy()
  })

  it('renames a PNG that came with a .jpg name', async () => {
    decoding()
    const sent = setup()
    renderWithProviders(<FillFromDocument onRead={() => {}} onDiscard={() => {}} />)
    await user.upload(screen.getByLabelText('Choose the document file'), fileOf('png', 'Screenshot.jpg', 'image/jpeg'))
    await user.click(await screen.findByRole('button', { name: 'Read the document' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect([sent[0].name, sent[0].type]).toEqual(['Screenshot.png', 'image/png'])
  })

  it('says the picture cannot be read, and sends nothing', async () => {
    stubUndecodable()
    const sent = setup()
    renderWithProviders(<FillFromDocument mode="vehicle" onRead={() => {}} onDiscard={() => {}} />)
    await user.upload(screen.getByLabelText('Choose the vehicle document file'), fileOf('webp', 'rc.webp', 'image/webp'))
    expect(await screen.findByText(UNREADABLE)).toBeTruthy()
    expect(sent).toHaveLength(0)
  })
})

describe('Replace file dialog', () => {
  const dialog = (onSubmit = vi.fn()) => {
    render(
      <ReasonDialog
        title="Replace file"
        intro="The old file is kept in the history."
        reasonLabel="Why are you replacing it?"
        submitLabel="Replace"
        pendingLabel="Replacing..."
        withFile
        pending={false}
        error={null}
        onSubmit={onSubmit}
        onClose={() => {}}
      />,
    )
    return onSubmit
  }

  it('offers every photo and PDF, and replaces with a WebP turned into JPEG', async () => {
    decoding()
    const onSubmit = dialog()
    const input = screen.getByLabelText('New file') as HTMLInputElement
    expect(input.accept).toBe(ACCEPT)
    await user.upload(input, fileOf('webp', 'new-scan.webp', 'image/webp'))
    await user.type(screen.getByLabelText('Why are you replacing it?'), 'Clearer copy')
    await waitFor(() => expect((screen.getByRole('button', { name: 'Replace' }) as HTMLButtonElement).disabled).toBe(false))
    await user.click(screen.getByRole('button', { name: 'Replace' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    const sent = onSubmit.mock.calls[0][1] as File
    expect([sent.name, sent.type]).toEqual(['new-scan.jpg', 'image/jpeg'])
  })

  it('says the picture cannot be read, and keeps saying so when Replace is pressed', async () => {
    stubUndecodable()
    const onSubmit = dialog()
    await user.upload(screen.getByLabelText('New file'), fileOf('heic', 'IMG_1.HEIC', 'image/heic'))
    expect(await screen.findByText(UNREADABLE)).toBeTruthy()
    await user.type(screen.getByLabelText('Why are you replacing it?'), 'Clearer copy')
    await user.click(screen.getByRole('button', { name: 'Replace' }))
    expect(screen.getByText(UNREADABLE)).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })
})

describe('Take photo button', () => {
  it('turns a HEIC camera or gallery picture into JPEG', async () => {
    decoding()
    const onFile = vi.fn()
    const { container } = render(<TakePhotoButton onFile={onFile} />)
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [fileOf('heic', 'IMG_7.HEIC', 'image/heic')] } })
    await waitFor(() => expect(onFile).toHaveBeenCalled())
    const sent = onFile.mock.calls[0][0] as File
    expect([sent.name, sent.type]).toEqual(['IMG_7.jpg', 'image/jpeg'])
  })

  it('says the picture cannot be read, and hands over nothing', async () => {
    stubUndecodable()
    const onFile = vi.fn()
    const { container } = render(<TakePhotoButton onFile={onFile} />)
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [fileOf('webp', 'x.webp', 'image/webp')] } })
    expect((await screen.findByRole('alert')).textContent).toBe(UNREADABLE)
    expect(onFile).not.toHaveBeenCalled()
  })
})

describe('while a picture is being got ready (review S-2, S-3, N-9)', () => {
  function customerSetup() {
    const sent: File[] = []
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/customers/7': customer,
      'GET /api/v1/customers/7/documents': [],
      'GET /api/v1/document-types': [],
      'POST /api/v1/customers/7/documents': (_u: URL, init: RequestInit) => {
        sent.push((init.body as FormData).get('file') as File)
        return jsonResponse(201, { id: 1 })
      },
    })
    return { fn, sent }
  }

  it('customer page: says so at once, locks the picker, and a second pick becomes page 2 instead of uploading by itself', async () => {
    const slow = slowDecoding()
    const { sent } = customerSetup()
    renderApp('/customers/7?tab=documents')
    const input = (await screen.findByLabelText('File')) as HTMLInputElement
    expect(screen.getByText(UPLOAD_HINT)).toBeTruthy()
    fireEvent.change(input, { target: { files: [fileOf('webp', 'one.webp', 'image/webp')] } })
    expect(await screen.findByText('Getting the picture ready...')).toBeTruthy()
    expect(input.disabled).toBe(true)
    fireEvent.change(input, { target: { files: [fileOf('webp', 'two.webp', 'image/webp')] } })
    await act(async () => slow.finish())
    await waitFor(() => expect(document.querySelectorAll('.page-thumb')).toHaveLength(1))
    await act(async () => slow.finish())
    await waitFor(() => expect(document.querySelectorAll('.page-thumb')).toHaveLength(2))
    await act(async () => slow.finish())
    // Nothing is sent until Upload.
    expect(sent).toHaveLength(0)
    expect(screen.getByText('Page 2 (back)', { selector: '.page-thumb-label' })).toBeTruthy()
  })

  it('customer page: nothing is sent when the page is left while the picture is being got ready', async () => {
    const slow = slowDecoding()
    const { fn } = customerSetup()
    const { unmount } = renderApp('/customers/7?tab=documents')
    fireEvent.change(await screen.findByLabelText('File'), { target: { files: [fileOf('webp', 'one.webp', 'image/webp')] } })
    await screen.findByText('Getting the picture ready...')
    unmount()
    await act(async () => slow.finish())
    await new Promise((r) => setTimeout(r, 20))
    expect(fn.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'POST')).toBe(false)
  })

  it('Replace file: cancelling the picker while a picture is being got ready leaves Replace usable', async () => {
    slowDecoding()
    render(
      <ReasonDialog
        title="Replace file"
        intro="The old file is kept in the history."
        reasonLabel="Why are you replacing it?"
        submitLabel="Replace"
        pendingLabel="Replacing..."
        withFile
        pending={false}
        error={null}
        onSubmit={() => {}}
        onClose={() => {}}
      />,
    )
    const input = screen.getByLabelText('New file') as HTMLInputElement
    const replace = screen.getByRole('button', { name: 'Replace' }) as HTMLButtonElement
    fireEvent.change(input, { target: { files: [fileOf('webp', 'slow.webp', 'image/webp')] } })
    expect(await screen.findByText('Getting the picture ready...')).toBeTruthy()
    expect(replace.disabled).toBe(true)
    fireEvent.change(input, { target: { files: [] } }) // opened again and cancelled
    await waitFor(() => expect(replace.disabled).toBe(false))
    expect(screen.queryByText('Getting the picture ready...')).toBeNull()
    expect(screen.getByText(UPLOAD_HINT)).toBeTruthy()
  })

  it('Take photo: hands over nothing when it is gone before the picture is ready', async () => {
    const slow = slowDecoding()
    const onFile = vi.fn()
    const { container, unmount } = render(<TakePhotoButton onFile={onFile} />)
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [fileOf('webp', 'x.webp', 'image/webp')] } })
    await screen.findByText('Preparing photo...')
    unmount()
    await act(async () => slow.finish())
    await new Promise((r) => setTimeout(r, 20))
    expect(onFile).not.toHaveBeenCalled()
  })
})

describe('service and category picture (LogoPicker)', () => {
  function setup() {
    const sent: File[] = []
    stubFetch({
      'PUT /api/v1/services/3/logo': (_u: URL, init: RequestInit) => {
        sent.push((init.body as FormData).get('file') as File)
        return jsonResponse(200, { logo_version: 2 })
      },
    })
    renderWithProviders(<LogoPicker kind="service" id={3} name="RC renewal" version={null} />)
    return sent
  }

  it('offers any picture and turns a GIF into PNG before saving it', async () => {
    decoding()
    const sent = setup()
    const input = screen.getByLabelText('Picture (optional)') as HTMLInputElement
    expect(input.accept).toBe('image/*')
    await user.upload(input, fileOf('gif', 'brand.gif', 'image/gif'))
    expect(await screen.findByText('Picture saved.')).toBeTruthy()
    expect([sent[0].name, sent[0].type]).toEqual(['brand.png', 'image/png'])
  })

  it('says a picture that cannot be opened cannot be read, and sends nothing', async () => {
    stubUndecodable()
    const sent = setup()
    await user.upload(screen.getByLabelText('Picture (optional)'), fileOf('heic', 'IMG.HEIC', 'image/heic'))
    expect((await screen.findByRole('alert')).textContent).toContain("That picture can't be read.")
    expect(sent).toHaveLength(0)
  })
})
