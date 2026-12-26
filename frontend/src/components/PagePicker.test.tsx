import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PagePicker } from './PagePicker'
import { MAX_PAGES, PAGES_HINT, PDF_MIX, pageLabel } from '../lib/pages'
import { fakeJpegBlob, fileOf, stubPictureDecoding, stubSlowDecoding } from '../test/pictures'

const user = userEvent.setup({ applyAccept: false })
const restores: (() => void)[] = []
let created = 0
const revoked: string[] = []

let saved: [number, number][] = []
beforeEach(() => {
  const stub = stubPictureDecoding()
  saved = stub.saved
  stub.toBlob.mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
    saved.push([this.width, this.height])
    cb(fakeJpegBlob(this.width, this.height))
  })
  restores.push(stub.restore)
  created = 0
  revoked.length = 0
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:page-${++created}`, revokeObjectURL: (u: string) => revoked.push(u) }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  restores.splice(0).forEach((r) => r())
})

const jpg = (name: string) => fileOf('jpeg', name, 'image/jpeg')
const input = () => screen.getByLabelText('Choose the file') as HTMLInputElement
const setup = (onSubmit: (f: File) => void | boolean | Promise<void | boolean> = vi.fn()) => {
  render(<PagePicker inputLabel="Choose the file" submitLabel="Upload" cameraLabel="Take photo" onSubmit={onSubmit} />)
  return onSubmit
}
const thumbs = () => document.querySelectorAll('.page-thumb')
const readText = (f: File) =>
  new Promise<string>((resolve) => {
    const r = new FileReader()
    r.onload = () => resolve(Array.from(new Uint8Array(r.result as ArrayBuffer), (c) => String.fromCharCode(c)).join(''))
    r.readAsArrayBuffer(f)
  })

describe('PagePicker', () => {
  it('labels pages front, back, then by number', () => {
    expect([0, 1, 2, 3].map(pageLabel)).toEqual(['Page 1 (front)', 'Page 2 (back)', 'Page 3', 'Page 4'])
  })

  it('offers several pictures at once, and says front and back are saved as one document', () => {
    setup()
    expect(input().multiple).toBe(true)
    expect(screen.getByText(PAGES_HINT)).toBeTruthy()
  })

  it('one picture: shows it in the tray and sends that picture as it is, not a PDF', async () => {
    const onSubmit = setup() as ReturnType<typeof vi.fn>
    await user.upload(input(), jpg('front.jpg'))
    expect(await screen.findByRole('group', { name: 'Pages of this document' })).toBeTruthy()
    expect(thumbs()).toHaveLength(1)
    expect(screen.getByAltText('Page 1 (front) picture')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    const sent = onSubmit.mock.calls[0][0] as File
    expect([sent.name, sent.type]).toEqual(['front.jpg', 'image/jpeg'])
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Pages of this document' })).toBeNull())
  })

  it('several pictures: front and back chosen together become ONE PDF with two pages', async () => {
    const onSubmit = setup() as ReturnType<typeof vi.fn>
    await user.upload(input(), [jpg('front.jpg'), jpg('back.jpg')])
    await screen.findByText('Page 2 (back)', { selector: '.page-thumb-label' })
    expect(thumbs()).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    const sent = onSubmit.mock.calls[0][0] as File
    expect(sent.type).toBe('application/pdf')
    expect(sent.name).toMatch(/^document-\d{8}-\d{4}\.pdf$/)
    expect(await readText(sent)).toContain('/Count 2')
  })

  it('adds another page one by one, and removes a page', async () => {
    setup()
    await user.upload(input(), jpg('one.jpg'))
    await screen.findByRole('group', { name: 'Pages of this document' })
    await user.upload(input(), jpg('two.jpg'))
    await waitFor(() => expect(thumbs()).toHaveLength(2))
    await user.upload(input(), jpg('three.jpg'))
    await waitFor(() => expect(thumbs()).toHaveLength(3))
    expect(screen.getByText('Page 3', { selector: '.page-thumb-label' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Remove Page 2 (back)' }))
    expect(thumbs()).toHaveLength(2)
    expect(revoked).toEqual(['blob:page-2'])
    expect(screen.getByRole('button', { name: 'Add another page' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Take photo of the next page' })).toBeTruthy()
  })

  it('Cancel empties the tray and frees every thumbnail; so does leaving the page', async () => {
    const { unmount } = render(<PagePicker inputLabel="Choose the file" submitLabel="Upload" onSubmit={() => {}} />)
    await user.upload(input(), [jpg('a.jpg'), jpg('b.jpg')])
    await waitFor(() => expect(thumbs()).toHaveLength(2))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(thumbs()).toHaveLength(0)
    expect(revoked.sort()).toEqual(['blob:page-1', 'blob:page-2'])
    await user.upload(input(), jpg('c.jpg'))
    await waitFor(() => expect(thumbs()).toHaveLength(1))
    unmount()
    expect(revoked).toContain('blob:page-3')
  })

  it(`takes at most ${MAX_PAGES} pictures and says so`, async () => {
    setup()
    await user.upload(input(), Array.from({ length: 6 }, (_, i) => jpg(`p${i}.jpg`)))
    await waitFor(() => expect(thumbs()).toHaveLength(MAX_PAGES))
    expect((await screen.findByRole('alert')).textContent).toContain('Up to 5 pictures')
    expect((screen.getByRole('button', { name: 'Add another page' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/first 3 pages are read/)).toBeTruthy()
  })

  it('a PDF on its own is handed over at once; a PDF cannot be mixed with pictures', async () => {
    const onSubmit = setup() as ReturnType<typeof vi.fn>
    await user.upload(input(), fileOf('pdf', 'card.pdf', 'application/pdf'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect((onSubmit.mock.calls[0][0] as File).type).toBe('application/pdf')
    expect(thumbs()).toHaveLength(0)

    await user.upload(input(), [jpg('a.jpg'), fileOf('pdf', 'b.pdf', 'application/pdf')])
    expect((await screen.findByRole('alert')).textContent).toBe(PDF_MIX)
    expect(onSubmit).toHaveBeenCalledTimes(1)

    await user.upload(input(), jpg('a.jpg'))
    await waitFor(() => expect(thumbs()).toHaveLength(1))
    await user.upload(input(), fileOf('pdf', 'b.pdf', 'application/pdf'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(PDF_MIX))
    expect(thumbs()).toHaveLength(1)
  })

  it('keeps the pages when the upload fails, and does not send twice on a double click', async () => {
    let finish: (ok: boolean) => void = () => {}
    const onSubmit = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)))
    setup(onSubmit)
    await user.upload(input(), jpg('a.jpg'))
    const upload = await screen.findByRole('button', { name: 'Upload' })
    fireEvent.click(upload)
    fireEvent.click(upload)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    await act(async () => finish(false))
    expect(await screen.findByRole('button', { name: 'Upload' })).toBeTruthy()
    expect(thumbs()).toHaveLength(1)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('refuses a file that is not a picture or PDF, naming it', async () => {
    setup()
    await user.upload(input(), new File(['x'], 'notes.txt', { type: 'text/plain' }))
    expect((await screen.findByRole('alert')).textContent).toContain('"notes.txt" is not allowed')
    expect(within(document.body).queryByRole('group', { name: 'Pages of this document' })).toBeNull()
  })

  it('shows small thumbnails, not the original picture', async () => {
    setup()
    await user.upload(input(), jpg('big.jpg'))
    await waitFor(() => expect(document.querySelector('.page-thumb img')).not.toBeNull())
    expect(document.querySelector('.page-thumb img')?.getAttribute('src')).toMatch(/^blob:/)
    // The stubbed picture is 1200 x 1600; the thumbnail is drawn at 240 x 320.
    expect(saved).toContainEqual([240, 320])
  })

  it('waits for a camera photo that is still being prepared before Upload, and keeps it as the next page', async () => {
    const onSubmit = setup() as ReturnType<typeof vi.fn>
    await user.upload(input(), jpg('front.jpg'))
    await screen.findByRole('group', { name: 'Pages of this document' })
    restores.pop()?.()
    const slow = stubSlowDecoding()
    slow.toBlob.mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
      cb(fakeJpegBlob(this.width, this.height))
    })
    restores.push(slow.restore)
    fireEvent.change(document.querySelector('input[capture]') as HTMLInputElement, { target: { files: [jpg('back.jpg')] } })
    expect(await screen.findByText('Preparing photo...')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Add another page' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Upload' }))
    expect(onSubmit).not.toHaveBeenCalled()
    await act(async () => slow.finish())
    await waitFor(() => expect(thumbs()).toHaveLength(2))
    await act(async () => slow.finish())
    await waitFor(() => expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(false))
  })

  it('never goes past 5 pages when several picks finish together', async () => {
    setup()
    await user.upload(input(), [jpg('a.jpg'), jpg('b.jpg'), jpg('c.jpg'), jpg('d.jpg')])
    await waitFor(() => expect(thumbs()).toHaveLength(4))
    const camera = document.querySelector('input[capture]') as HTMLInputElement
    fireEvent.change(input(), { target: { files: [jpg('e.jpg'), jpg('f.jpg')] } })
    fireEvent.change(camera, { target: { files: [jpg('g.jpg')] } })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Up to 5'))
    await new Promise((r) => setTimeout(r, 50))
    expect(thumbs()).toHaveLength(MAX_PAGES)
  })

  it('moves focus into the tray when it opens and back when it closes, and says what is happening', async () => {
    setup()
    await user.upload(input(), jpg('a.jpg'))
    const tray = await screen.findByRole('group', { name: 'Pages of this document' })
    await waitFor(() => expect(document.activeElement).toBe(tray))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.activeElement).toBe(input()))
  })

  it('pages for a document that is already there are called new pages, not front and back', async () => {
    render(<PagePicker inputLabel="Choose the file" submitLabel="Add" extra onSubmit={vi.fn()} />)
    await user.upload(input(), [jpg('back.jpg'), jpg('more.jpg')])
    expect(await screen.findByText('New page 2')).toBeTruthy()
    expect(screen.getByText('New page')).toBeTruthy()
    expect(screen.queryByText(/front/)).toBeNull()
  })

  it('moreAfter: a page remembered afterwards joins the pictures already sent, and all go together', async () => {
    const onSubmit = vi.fn()
    const picker = (more: boolean) => <PagePicker trigger="Upload a document" inputLabel="Choose the file" submitLabel="Read" moreAfter={more} onSubmit={onSubmit} />
    const { rerender } = render(picker(false))
    await user.upload(input(), jpg('front.jpg'))
    await user.click(await screen.findByRole('button', { name: 'Read' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('button', { name: 'Add another page' })).toBeNull()
    rerender(picker(true))
    await user.click(await screen.findByRole('button', { name: 'Add another page' }))
    await user.upload(input(), jpg('back.jpg'))
    await waitFor(() => expect(thumbs()).toHaveLength(2))
    await user.click(screen.getByRole('button', { name: 'Read' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2))
    const both = onSubmit.mock.calls[1][0] as File
    expect(both.type).toBe('application/pdf')
    expect(await readText(both)).toContain('/Count 2')
  })

  it('moreAfter: the main button starts over with the new picture alone', async () => {
    const onSubmit = vi.fn()
    render(<PagePicker trigger="Upload a document" inputLabel="Choose the file" submitLabel="Read" moreAfter onSubmit={onSubmit} />)
    await user.upload(input(), jpg('one.jpg'))
    await user.click(await screen.findByRole('button', { name: 'Read' }))
    await screen.findByRole('button', { name: 'Add another page' })
    await user.click(screen.getByRole('button', { name: 'Upload a document' }))
    await user.upload(input(), jpg('two.jpg'))
    await waitFor(() => expect(thumbs()).toHaveLength(1))
  })
})
