import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOGO_MAX_BYTES, prepareUpload, sniffSignature, UNREADABLE_PICTURE } from './photo'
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
    ['webp', 'webp'],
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

  it('makes a PNG over 10 MB smaller, as JPEG', async () => {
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

const MB = 1024 * 1024
const sized = (f: File, size: number) => {
  Object.defineProperty(f, 'size', { value: size })
  return f
}

describe('prepareUpload: only huge pictures are made smaller (review S-4)', () => {
  it('keeps a gallery PNG or JPEG under 10 MB and 40 MP exactly as it is, however long its side', async () => {
    const { toBlob } = decoding({ width: 1080, height: 6000 }) // a scrolling screenshot
    const png = sized(fileOf('png', 'long.png', 'image/png'), 4 * MB)
    expect((await prepareUpload(png)).file).toBe(png)
    const jpeg = sized(fileOf('jpeg', 'scan.jpg', 'image/jpeg'), 6 * MB)
    expect((await prepareUpload(jpeg)).file).toBe(jpeg)
    expect(toBlob).not.toHaveBeenCalled()
  })

  it('makes a picture over 40 MP smaller even under 10 MB, to about 12 MP', async () => {
    const { saved } = decoding({ width: 8000, height: 6000, outSize: 3000 }) // 48 MP
    const out = (await prepareUpload(sized(fileOf('jpeg', 'IMG_48MP.jpg', 'image/jpeg'), 9 * MB))).file as File
    expect([out.name, out.type, out.size]).toEqual(['IMG_48MP.jpg', 'image/jpeg', 3000])
    expect(saved[0][0] * saved[0][1]).toBeLessThanOrEqual(12_000_000)
    expect(saved[0][0] * saved[0][1]).toBeGreaterThan(11_900_000)
  })

  it('never opens or shrinks a vehicle status screenshot under 10 MB, even a huge one', async () => {
    const { decode, toBlob } = decoding({ width: 9000, height: 6000 })
    const shot = sized(fileOf('png', 'Screenshot.png', 'image/png'), 9 * MB)
    expect((await prepareUpload(shot, 'screenshot')).file).toBe(shot)
    expect(decode).not.toHaveBeenCalled()
    expect(toBlob).not.toHaveBeenCalled()
  })

  it('makes a screenshot over 10 MB smaller, keeping a long one at full size (only re-saved as JPEG)', async () => {
    const { saved } = decoding({ width: 1080, height: 6000, outSize: 2000 })
    const out = (await prepareUpload(sized(fileOf('png', 'long.png', 'image/png'), 11 * MB), 'screenshot')).file as File
    expect([out.name, out.size]).toEqual(['long.jpg', 2000])
    expect(saved[0]).toEqual([1080, 6000])
  })

  it('still shrinks camera photos to 2500 px on the long side', async () => {
    const { saved } = decoding({ width: 4000, height: 3000, outSize: 2000 })
    const out = (await prepareUpload(sized(fileOf('jpeg', 'IMG_1.jpg', 'image/jpeg'), 4 * MB), 'camera')).file as File
    expect(out.size).toBe(2000)
    expect(saved[0]).toEqual([2500, 1875])
  })
})

describe('prepareUpload: opening and redrawing pictures (review N-8)', () => {
  it('asks the browser to turn the picture the way its EXIF note says', async () => {
    const { decode } = decoding()
    await prepareUpload(fileOf('webp', 'side.webp', 'image/webp'))
    expect((decode.mock.calls[0] as unknown[])[1]).toEqual({ imageOrientation: 'from-image' })
  })

  it('opens the picture without options on browsers that refuse them', async () => {
    const stub = decoding()
    const quick = stub.decode.getMockImplementation()!
    stub.decode.mockImplementation(((_f: File, options?: object) => (options ? Promise.reject(new TypeError('options not supported')) : quick())) as never)
    const out = (await prepareUpload(fileOf('webp', 'old.webp', 'image/webp'))).file as File
    expect(out.name).toBe('old.jpg')
    expect(stub.decode).toHaveBeenCalledTimes(2)
  })

  it('puts a see-through picture on white when it becomes JPEG, and frees the canvas', async () => {
    const { fillRect } = decoding()
    const created: HTMLCanvasElement[] = []
    const make = document.createElement.bind(document)
    const spy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = make(tag)
      if (tag === 'canvas') created.push(el as HTMLCanvasElement)
      return el
    }) as typeof document.createElement)
    restores.push(() => spy.mockRestore())
    await prepareUpload(fileOf('gif', 'logo.gif', 'image/gif'))
    expect(fillRect).toHaveBeenCalled()
    expect(created).toHaveLength(1)
    expect([created[0].width, created[0].height]).toEqual([0, 0])
  })

  it('does not get the same file ready twice (camera button, then the upload box)', async () => {
    const { decode } = decoding()
    const first = (await prepareUpload(fileOf('webp', 'a.webp', 'image/webp'), 'camera')).file as File
    expect((await prepareUpload(first)).file).toBe(first)
    expect(decode).toHaveBeenCalledTimes(1)
  })
})

describe('prepareUpload for service and category pictures', () => {
  it('keeps a small PNG, JPEG or WebP as it is', async () => {
    decoding({ width: 512, height: 512 })
    for (const [kind, name, type] of [
      ['png', 'logo.png', 'image/png'],
      ['jpeg', 'logo.jpg', 'image/jpeg'],
      ['webp', 'logo.webp', 'image/webp'],
    ] as const) {
      const f = fileOf(kind, name, type)
      expect((await prepareUpload(f, 'logo')).file).toBe(f)
    }
  })

  it('turns other pictures into PNG (keeping see-through parts) and makes big ones smaller', async () => {
    const { fillRect, saved } = decoding({ width: 4096, height: 2048, outSize: 5000 })
    const gif = (await prepareUpload(fileOf('gif', 'brand.gif', 'image/gif'), 'logo')).file as File
    expect([gif.name, gif.type]).toEqual(['brand.png', 'image/png'])
    expect(fillRect).not.toHaveBeenCalled()
    const big = (await prepareUpload(sized(fileOf('png', 'big.png', 'image/png'), LOGO_MAX_BYTES + 1), 'logo')).file as File
    expect([big.name, big.type, big.size]).toEqual(['big.png', 'image/png', 5000])
    expect(saved[1]).toEqual([1024, 512])
  })

  it('says when a picture cannot be read', async () => {
    stubUndecodable()
    expect(await prepareUpload(fileOf('heic', 'IMG.HEIC', 'image/heic'), 'logo')).toEqual({ error: UNREADABLE })
  })
})
