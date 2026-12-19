import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PHOTO_TOO_LARGE, TakePhotoButton } from './TakePhotoButton'
import { ReasonDialog } from './ReasonDialog'
import { shrinkPhoto } from '../lib/photo'

const MB = 1024 * 1024

/** A fake camera photo: `size` bytes, without filling them. */
function photo(size: number, name = 'IMG_0001.jpg') {
  const f = new File(['x'], name, { type: 'image/jpeg' })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

const spies: { mockRestore: () => void }[] = []

/** Stand-ins for the browser's image decoding and canvas (jsdom has neither). */
function stubCanvas({ width, height, outSize }: { width: number; height: number; outSize: number }) {
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width, height, close })))
  const drawImage = vi.fn()
  const canvases: HTMLCanvasElement[] = []
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    canvases.push(this)
    return { drawImage, fillRect: vi.fn() } as unknown as CanvasRenderingContext2D
  } as unknown as HTMLCanvasElement['getContext'])
  // The size each canvas had when it was saved (the code frees the canvas right after).
  const saved: [number, number][] = []
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
    saved.push([this.width, this.height])
    // A real blob of that size, so the File made from it has the same size.
    cb(new Blob([new Uint8Array(outSize)], { type: 'image/jpeg' }))
  })
  spies.push(toBlob, getContext)
  return { close, drawImage, canvases, saved, toBlob }
}

afterEach(() => {
  vi.unstubAllGlobals()
  spies.splice(0).forEach((s) => s.mockRestore())
})

describe('TakePhotoButton', () => {
  it('opens a camera file input (rear camera, images only) and hands over the photo', async () => {
    const onFile = vi.fn()
    const { container } = render(<TakePhotoButton onFile={onFile} label="Take photo of Test document" />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.getAttribute('capture')).toBe('environment')
    expect(input.getAttribute('accept')).toBe('image/*')
    expect(input.hidden).toBe(true)
    const click = vi.spyOn(input, 'click')
    await userEvent.click(screen.getByRole('button', { name: 'Take photo of Test document' }))
    expect(click).toHaveBeenCalled()
    const small = new File(['x'], 'photo.jpg', { type: 'image/jpeg' })
    fireEvent.change(input, { target: { files: [small] } })
    await waitFor(() => expect(onFile).toHaveBeenCalledWith(small))
  })

  it('can be disabled while an upload is running', () => {
    render(<TakePhotoButton onFile={() => {}} disabled />)
    expect((screen.getByRole('button', { name: 'Take photo' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shrinks a big camera photo before handing it over', async () => {
    const { canvases, saved, toBlob } = stubCanvas({ width: 8000, height: 6000, outSize: 2 * MB })
    const onFile = vi.fn()
    const { container } = render(<TakePhotoButton onFile={onFile} />)
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [photo(14 * MB)] } })
    await waitFor(() => expect(onFile).toHaveBeenCalled())
    const sent = onFile.mock.calls[0][0] as File
    expect(sent.name).toBe('IMG_0001.jpg')
    expect(sent.type).toBe('image/jpeg')
    expect(sent.size).toBe(2 * MB)
    expect(canvases).toHaveLength(1)
    expect(saved[0]).toEqual([2500, 1875])
    // Freed once saved.
    expect([canvases[0].width, canvases[0].height]).toEqual([0, 0])
    expect(toBlob.mock.calls[0].slice(1)).toEqual(['image/jpeg', 0.85])
  })

  it('says what to do when the photo is still over 10 MB, and sends nothing', async () => {
    stubCanvas({ width: 2000, height: 1500, outSize: 11 * MB })
    const onFile = vi.fn()
    const { container } = render(<TakePhotoButton onFile={onFile} />)
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [photo(30 * MB)] } })
    expect((await screen.findByRole('alert')).textContent).toBe(PHOTO_TOO_LARGE)
    expect(onFile).not.toHaveBeenCalled()
  })
})

describe('shrinkPhoto', () => {
  it('leaves a photo that is already small enough untouched', async () => {
    const { toBlob, close } = stubCanvas({ width: 2400, height: 1800, outSize: 1 })
    const small = photo(3 * MB)
    expect(await shrinkPhoto(small)).toBe(small)
    expect(toBlob).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalled()
  })

  it('shrinks a photo under 10 MB that is larger than 2500 px', async () => {
    const { saved } = stubCanvas({ width: 3000, height: 4000, outSize: 1 * MB })
    const out = await shrinkPhoto(photo(4 * MB, 'scan.png'))
    expect(out.name).toBe('scan.jpg')
    expect(saved[0]).toEqual([1875, 2500])
  })

  it('returns the original when the picture cannot be read (the upload check then explains)', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => Promise.reject(new Error('cannot decode'))))
    const odd = photo(12 * MB)
    expect(await shrinkPhoto(odd)).toBe(odd)
  })
})

describe('Replace file: a new photo from the camera', () => {
  it('uses the photo as the new file and says so', async () => {
    const onSubmit = vi.fn()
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
    const camera = document.querySelector('input[capture]') as HTMLInputElement
    const taken = new File(['x'], 'photo.jpg', { type: 'image/jpeg' })
    fireEvent.change(camera, { target: { files: [taken] } })
    expect((await screen.findByRole('status')).textContent).toBe('Photo taken: photo.jpg')
    await userEvent.type(screen.getByLabelText('Why are you replacing it?'), 'Blurred scan')
    await userEvent.click(screen.getByRole('button', { name: 'Replace' }))
    expect(onSubmit).toHaveBeenCalledWith('Blurred scan', taken)
  })
})
