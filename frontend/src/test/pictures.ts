import { vi } from 'vitest'

/** First bytes of each kind of file (fake content after them: nothing here is a real picture). */
export const SIGNATURES = {
  jpeg: [0xff, 0xd8, 0xff, 0xe0],
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  pdf: [...'%PDF-1.7'].map((c) => c.charCodeAt(0)),
  webp: [...'RIFF\0\0\0\0WEBPVP8 '].map((c) => c.charCodeAt(0)),
  heic: [0, 0, 0, 0x18, ...'ftypheic'].map((c) => (typeof c === 'string' ? c.charCodeAt(0) : c)),
  gif: [...'GIF89a'].map((c) => c.charCodeAt(0)),
} as const

/** A file whose bytes start with the given kind's signature, under any name and type. */
export function fileOf(kind: keyof typeof SIGNATURES, name: string, type: string): File {
  return new File([new Uint8Array([...SIGNATURES[kind], 1, 2, 3, 4])], name, { type })
}

/**
 * Stand-ins for the browser's picture decoding and canvas (jsdom has neither):
 * every picture opens as `width` x `height`, and the canvas gives a JPEG of `outSize` bytes.
 */
export function stubPictureDecoding({ width = 1200, height = 1600, outSize = 1000 } = {}) {
  const close = vi.fn()
  const decode = vi.fn(async () => ({ width, height, close }))
  vi.stubGlobal('createImageBitmap', decode)
  const fillRect = vi.fn()
  const getContext = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation((() => ({ drawImage: vi.fn(), fillRect })) as unknown as HTMLCanvasElement['getContext'])
  // The size of each canvas when it was saved (the code frees it right after).
  const saved: [number, number][] = []
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback, type?: string) {
    saved.push([this.width, this.height])
    const head = type === 'image/png' ? [0x89, 0x50, 0x4e, 0x47] : [0xff, 0xd8, 0xff, 0xdb]
    cb(new Blob([new Uint8Array([...head, ...new Array<number>(Math.max(0, outSize - 4)).fill(0)])], { type: type ?? 'image/png' }))
  })
  return {
    decode,
    toBlob,
    fillRect,
    saved,
    restore: () => {
      getContext.mockRestore()
      toBlob.mockRestore()
    },
  }
}

/** The browser cannot open the picture (for example HEIC outside Safari). */
export function stubUndecodable() {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => Promise.reject(new DOMException('The source image could not be decoded.', 'InvalidStateError'))),
  )
}

export const UNREADABLE = "This picture can't be read. Send it as JPG or PNG, or take a photo of the document instead."

/** The first bytes of a file, to check what was really sent. */
export async function headOf(file: File, n = 4): Promise<number[]> {
  return Array.from(new Uint8Array(await file.slice(0, n).arrayBuffer()))
}

/**
 * Like stubPictureDecoding, but every picture stays "being opened" until
 * `finish()` is called: for checking what the screen shows meanwhile.
 */
export function stubSlowDecoding(opts?: Parameters<typeof stubPictureDecoding>[0]) {
  const stub = stubPictureDecoding(opts)
  const waiting: (() => void)[] = []
  const quick = stub.decode.getMockImplementation()!
  stub.decode.mockImplementation((...args: []) => new Promise((resolve) => waiting.push(() => resolve(quick(...args)))))
  return {
    ...stub,
    finish: () => waiting.splice(0).forEach((go) => go()),
  }
}

/** A tiny fake JPEG with a real frame header (size and channels), for code that reads it. */
export function fakeJpegBlob(width: number, height: number, components = 3, extra = 20): Blob {
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, components, ...new Array<number>(14).fill(0)]
  const app0 = [0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]
  return new Blob([new Uint8Array([0xff, 0xd8, ...app0, ...sof, ...new Array<number>(extra).fill(7), 0xff, 0xd9])], { type: 'image/jpeg' })
}
