import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, renderApp, renderWithProviders, stubFetch } from '../test/utils'
import { customer } from '../test/fixtures'
import { SIGNATURES, UNREADABLE, fileOf, headOf, stubPictureDecoding, stubUndecodable } from '../test/pictures'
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

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => {
  vi.unstubAllGlobals()
  restores.splice(0).forEach((r) => r())
})

const ACCEPT = 'image/*,application/pdf,.pdf,.png,.jpg,.jpeg,.heic,.heif,.webp'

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
    await waitFor(() => expect(sent).toHaveLength(1))
    expect([sent[0].name, sent[0].type]).toEqual(['IMG_0042.jpg', 'image/jpeg'])
  })

  it('renames a PNG that came with a .jpg name', async () => {
    decoding()
    const sent = setup()
    renderWithProviders(<FillFromDocument onRead={() => {}} onDiscard={() => {}} />)
    await user.upload(screen.getByLabelText('Choose the document file'), fileOf('png', 'Screenshot.jpg', 'image/jpeg'))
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
