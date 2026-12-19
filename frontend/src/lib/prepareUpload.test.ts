import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareUpload, sniffSignature, UNREADABLE_PICTURE } from './photo'
import { SIGNATURES, UNREADABLE, fileOf, headOf, stubPictureDecoding, stubUndecodable } from '../test/pictures'

const restores: (() => void)[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  restores.splice(0).forEach((r) => r())
})
const decoding = (opts?: Parameters<typeof stubPictureDecoding>[0]) => {
  const stub = stubPictureDecoding(opts)
  restores.push(stub.restore)
  return stub
}

describe('sniffSignature', () => {
  it.each([
    ['jpeg', 'jpeg'],
    ['png', 'png'],
    ['pdf', 'pdf'],
    ['webp', 'other-image'],
    ['heic', 'other-image'],
    ['gif', 'other-image'],
  ] as const)('reads %s from the first bytes', (kind, expected) => {
    expect(sniffSignature(new Uint8Array(SIGNATURES[kind]))).toBe(expected)
  })

  it('knows AVIF, BMP and TIFF too, and nothing from text', () => {
    const bytes = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)))
    expect(sniffSignature(bytes('\0\0\0\x1cftypavif'))).toBe('other-image')
    expect(sniffSignature(bytes('BM6\0'))).toBe('other-image')
    expect(sniffSignature(new Uint8Array([0x49, 0x49, 0x2a, 0x00]))).toBe('other-image')
    expect(sniffSignature(bytes('hello'))).toBe('unknown')
    expect(sniffSignature(new Uint8Array())).toBe('unknown')
  })
})

describe('prepareUpload', () => {
  it('uses the same message the owner asked for', () => {
    expect(UNREADABLE_PICTURE).toBe(UNREADABLE)
  })

  it('keeps a JPEG and its name when they already match', async () => {
    decoding()
    const f = fileOf('jpeg', 'aadhaar.jpeg', 'image/jpeg')
    expect((await prepareUpload(f)).file).toBe(f)
  })

  it('renames a WhatsApp JPEG with no extension or a wrong one, keeping its bytes', async () => {
    decoding()
    for (const [name, type, expected] of [
      ['IMG-20261219-WA0007', '', 'IMG-20261219-WA0007.jpg'],
      ['aadhaar.png', 'image/png', 'aadhaar.jpg'],
      ['photo.webp', 'image/webp', 'photo.jpg'],
    ]) {
      const out = (await prepareUpload(fileOf('jpeg', name, type))).file as File
      expect(out.name).toBe(expected)
      expect(out.type).toBe('image/jpeg')
      expect(await headOf(out)).toEqual([...SIGNATURES.jpeg])
    }
  })

  it('renames a PNG named as a JPEG, and a PDF with no extension', async () => {
    decoding()
    const png = (await prepareUpload(fileOf('png', 'screenshot.jpg', 'image/jpeg'))).file as File
    expect([png.name, png.type]).toEqual(['screenshot.png', 'image/png'])
    expect(await headOf(png, 8)).toEqual([...SIGNATURES.png])
    const pdf = (await prepareUpload(fileOf('pdf', 'scan', ''))).file as File
    expect([pdf.name, pdf.type]).toEqual(['scan.pdf', 'application/pdf'])
  })

  it('turns WebP, HEIC and GIF pictures into <base>.jpg', async () => {
    const { toBlob } = decoding()
    for (const [kind, name, type] of [
      ['webp', 'IMG-WA0001.webp', 'image/webp'],
      ['heic', 'IMG_4321.HEIC', 'image/heic'],
      ['heic', 'IMG_4322.jpg', 'image/jpeg'], // a HEIC under a JPEG name is judged by its bytes
      ['gif', 'card.gif', ''],
    ] as const) {
      const out = (await prepareUpload(fileOf(kind, name, type))).file as File
      expect(out.name).toBe(`${name.replace(/\.[^.]*$/, '')}.jpg`)
      expect(out.type).toBe('image/jpeg')
      expect(await headOf(out, 3)).toEqual([0xff, 0xd8, 0xff])
    }
    expect(toBlob.mock.calls.every((c) => c[1] === 'image/jpeg')).toBe(true)
  })

  it('also converts a picture known only by its type or name', async () => {
    decoding()
    const byType = (await prepareUpload(new File(['????'], 'picture', { type: 'image/avif' }))).file as File
    expect(byType.name).toBe('picture.jpg')
    const byName = (await prepareUpload(new File(['????'], 'IMG_1.heic', { type: '' }))).file as File
    expect(byName.name).toBe('IMG_1.jpg')
  })

  it('shrinks a big PNG photo like a camera photo', async () => {
    decoding({ width: 5000, height: 4000, outSize: 2000 })
    const big = fileOf('png', 'scan.png', 'image/png')
    Object.defineProperty(big, 'size', { value: 12 * 1024 * 1024 })
    const out = (await prepareUpload(big)).file as File
    expect([out.name, out.type, out.size]).toEqual(['scan.jpg', 'image/jpeg', 2000])
  })

  it('says the picture cannot be read when the browser cannot open it', async () => {
    stubUndecodable()
    expect(await prepareUpload(fileOf('heic', 'IMG_4321.HEIC', 'image/heic'))).toEqual({ error: UNREADABLE })
    expect(await prepareUpload(fileOf('webp', 'x.webp', 'image/webp'))).toEqual({ error: UNREADABLE })
  })

  it('leaves anything that is not a picture for the usual upload check', async () => {
    const txt = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    expect((await prepareUpload(txt)).file).toBe(txt)
  })
})
