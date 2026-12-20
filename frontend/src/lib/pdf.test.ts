import { afterEach, describe, expect, it, vi } from 'vitest'
import { PDF_TOO_LARGE, imagesToPdf, jpegInfo, pdfName, picturesToPdf } from './pdf'
import { MAX_UPLOAD_BYTES } from './files'
import { fakeJpegBlob, fileOf, stubPictureDecoding } from '../test/pictures'

const fakeJpeg = fakeJpegBlob

function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer))
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(blob)
  })
}
const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('')

const restores: (() => void)[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  restores.splice(0).forEach((r) => r())
})

describe('imagesToPdf', () => {
  it('writes a valid PDF: header, trailer, one page per picture, sized to each picture', async () => {
    const pdf = await imagesToPdf([fakeJpeg(1000, 2000), fakeJpeg(2000, 1000)])
    expect([pdf.type, /^document-\d{8}-\d{4}\.pdf$/.test(pdf.name)]).toEqual(['application/pdf', true])
    const text = latin1(await bytesOf(pdf))
    expect(text.startsWith('%PDF-1.4\n')).toBe(true)
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
    expect(text).toContain('/Count 2')
    expect(text.match(/\/Type \/Page /g)).toHaveLength(2)
    expect(text).toContain('/MediaBox [0 0 360 720]')
    expect(text).toContain('/MediaBox [0 0 720 360]')
    expect(text.match(/\/Filter \/DCTDecode/g)).toHaveLength(2)
    expect(text).toContain('/Width 1000 /Height 2000')
    expect(text).toContain('/Size 9 /Root 1 0 R')
  })

  it('has cross-reference offsets that point at "N 0 obj", and startxref at the table', async () => {
    const text = latin1(await bytesOf(await imagesToPdf([fakeJpeg(30, 40), fakeJpeg(50, 60), fakeJpeg(70, 80)])))
    const start = Number(/startxref\n(\d+)\n/.exec(text)?.[1])
    expect(text.slice(start, start + 4)).toBe('xref')
    const lines = text.slice(start).split('\n')
    const count = Number(lines[1].split(' ')[1])
    expect(count).toBe(3 + 3 * 3)
    expect(lines[2]).toBe('0000000000 65535 f ')
    for (let n = 1; n < count; n++) {
      const offset = Number(lines[2 + n].slice(0, 10))
      expect(text.slice(offset, offset + `${n} 0 obj`.length)).toBe(`${n} 0 obj`)
    }
  })

  it('reads colour channels from the picture (grey stays grey) and refuses a non-JPEG', async () => {
    const text = latin1(await bytesOf(await imagesToPdf([fakeJpeg(10, 10, 1)])))
    expect(text).toContain('/ColorSpace /DeviceGray')
    expect(jpegInfo(await bytesOf(fakeJpeg(321, 123)))).toEqual({ width: 321, height: 123, components: 3 })
    await expect(imagesToPdf([new Blob([new Uint8Array([1, 2, 3])])])).rejects.toThrow()
    await expect(imagesToPdf([])).rejects.toThrow()
  })

  it('names the file by date and time', () => {
    expect(pdfName(new Date(2026, 11, 20, 9, 5))).toBe('document-20261220-0905.pdf')
  })
})

describe('picturesToPdf', () => {
  it('turns pictures of any kind into one JPEG-page PDF', async () => {
    const stub = stubPictureDecoding({ width: 1200, height: 1600, outSize: 5000 })
    restores.push(stub.restore)
    // The stub's canvas gives bytes without a frame header: use a real-looking one.
    stub.toBlob.mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
      cb(fakeJpeg(this.width, this.height, 3, 5000))
    })
    const pdf = await picturesToPdf([fileOf('jpeg', 'front.jpg', 'image/jpeg'), fileOf('png', 'back.png', 'image/png')])
    const text = latin1(await bytesOf(pdf))
    expect(text).toContain('/Count 2')
    expect(pdf.size).toBeLessThan(MAX_UPLOAD_BYTES)
  })

  it('tries smaller pictures and says so clearly when even those do not fit', async () => {
    const stub = stubPictureDecoding({ width: 3000, height: 4000 })
    restores.push(stub.restore)
    stub.toBlob.mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
      // Each page is 60% of the limit, so two never fit. A small limit keeps
      // the test fast (12 MB PDFs took over 5 s on the CI runner).
      cb(fakeJpeg(this.width, this.height, 3, 60 * 1024))
    })
    await expect(picturesToPdf([fileOf('jpeg', 'a.jpg', 'image/jpeg'), fileOf('jpeg', 'b.jpg', 'image/jpeg')], 100 * 1024)).rejects.toThrow(PDF_TOO_LARGE)
    expect(stub.toBlob).toHaveBeenCalledTimes(8)
  })

  it('names the page that cannot be read', async () => {
    const stub = stubPictureDecoding()
    restores.push(stub.restore)
    stub.decode.mockImplementationOnce(async () => ({ width: 100, height: 100, close: vi.fn() }))
    stub.decode.mockImplementationOnce(() => Promise.reject(new DOMException('no', 'InvalidStateError')))
    stub.toBlob.mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
      cb(fakeJpeg(this.width, this.height))
    })
    await expect(picturesToPdf([fileOf('jpeg', 'a.jpg', 'image/jpeg'), fileOf('heic', 'b.heic', 'image/heic')])).rejects.toThrow("Page 2 (back) can't be read")
  })
})
