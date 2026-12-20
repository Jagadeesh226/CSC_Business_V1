import { MAX_UPLOAD_BYTES } from './files'

/** Longest side kept for a camera photo: plenty for reading a document. */
export const PHOTO_MAX_SIDE = 2500
export const PHOTO_QUALITY = 0.85
/**
 * Gallery pictures (not camera photos) are made smaller only when over the
 * upload limit or above this many pixels (a 48 MP or larger photo): screenshots
 * and scans keep every pixel, so they read as well as before.
 */
export const MAX_PIXELS = 40_000_000
/** What such a picture is redrawn to: still plenty for reading a document. */
export const SHRUNK_PIXELS = 12_000_000
/** Service and category pictures: the server takes at most 2 MB and keeps a 256 px copy. */
export const LOGO_MAX_BYTES = 2 * 1024 * 1024
export const LOGO_MAX_PIXELS = 16_000_000
const LOGO_SIDE = 1024

interface Picture {
  width: number
  height: number
  source: CanvasImageSource
  done: () => void
}

async function decode(file: File): Promise<Picture> {
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap
    try {
      // Phone photos are often stored sideways with an EXIF note to turn them; the JPEG made
      // from the canvas has no such note, so the turn must be applied now.
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch (e) {
      // Older browsers refuse the options (TypeError); a picture that cannot be read is not retried.
      if (!(e instanceof TypeError)) throw e
      bitmap = await createImageBitmap(file)
    }
    return { width: bitmap.width, height: bitmap.height, source: bitmap, done: () => bitmap.close() }
  }
  // Older Safari: through an <img> (which applies the EXIF turn itself).
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return { width: img.naturalWidth, height: img.naturalHeight, source: img, done: () => URL.revokeObjectURL(url) }
  } catch (e) {
    URL.revokeObjectURL(url)
    throw e
  }
}

type Output = 'image/jpeg' | 'image/png'

/** Redraws a decoded picture at `scale` (at most 1). Null when the canvas cannot. */
async function redraw(picture: Picture, scale: number, type: Output, quality = PHOTO_QUALITY): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(picture.width * Math.min(1, scale)))
  canvas.height = Math.max(1, Math.round(picture.height * Math.min(1, scale)))
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    if (type === 'image/jpeg') {
      // JPEG has no transparency: a see-through PNG or GIF goes on white, not black.
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.drawImage(picture.source, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, type === 'image/jpeg' ? quality : undefined))
  } finally {
    // Free the canvas memory at once (Safari limits the total).
    canvas.width = 0
    canvas.height = 0
  }
}

const bySide = (p: Picture, side: number) => side / Math.max(p.width, p.height)
const byPixels = (p: Picture, pixels: number) => Math.sqrt(pixels / (p.width * p.height))

/** The name without its extension (or "photo"), plus the new extension. */
export function renamed(name: string, extension: string): string {
  return `${name.replace(/\.[^.]*$/, '') || 'photo'}${extension}`
}

const asFile = (blob: Blob, from: File, type: Output) =>
  new File([blob], renamed(from.name, type === 'image/png' ? '.png' : '.jpg'), { type, lastModified: from.lastModified })

/**
 * Makes a camera photo small enough to upload: when it is over the upload limit
 * or larger than PHOTO_MAX_SIDE, it is redrawn at most PHOTO_MAX_SIDE on its long
 * side and saved as JPEG. Anything that cannot be shrunk is returned unchanged
 * (the upload check then explains what is wrong).
 */
export async function shrinkPhoto(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file
  let picture: Picture
  try {
    picture = await decode(file)
  } catch {
    return file
  }
  try {
    const longest = Math.max(picture.width, picture.height)
    if (file.size <= MAX_UPLOAD_BYTES && longest <= PHOTO_MAX_SIDE) return file
    const blob = await redraw(picture, bySide(picture, PHOTO_MAX_SIDE), 'image/jpeg')
    if (!blob || blob.size >= file.size) return file
    return asFile(blob, file, 'image/jpeg')
  } catch {
    return file
  } finally {
    picture.done()
  }
}

/**
 * A gallery PNG or JPEG: kept as it is unless it is over the upload limit or
 * above MAX_PIXELS; then redrawn to at most SHRUNK_PIXELS as JPEG. A vehicle
 * status screenshot is never touched under the upload limit (it is read field
 * by field). Anything that cannot be shrunk is returned unchanged.
 */
async function shrinkIfHuge(file: File, screenshot: boolean): Promise<File> {
  if (!file.type.startsWith('image/')) return file
  if (screenshot && file.size <= MAX_UPLOAD_BYTES) return file
  let picture: Picture
  try {
    picture = await decode(file)
  } catch {
    return file
  }
  try {
    const pixels = picture.width * picture.height
    if (file.size <= MAX_UPLOAD_BYTES && pixels <= MAX_PIXELS) return file
    const blob = await redraw(picture, byPixels(picture, SHRUNK_PIXELS), 'image/jpeg')
    if (!blob || blob.size >= file.size) return file
    return asFile(blob, file, 'image/jpeg')
  } catch {
    return file
  } finally {
    picture.done()
  }
}

/** Redraws any picture the browser can open. Throws when it cannot be read. */
async function convert(file: File, type: Output, scaleOf: (p: Picture) => number): Promise<File> {
  const picture = await decode(file)
  try {
    const blob = await redraw(picture, scaleOf(picture), type)
    if (!blob) throw new Error('The picture could not be redrawn.')
    return asFile(blob, file, type)
  } finally {
    picture.done()
  }
}

/**
 * Any picture the browser can open (WebP, HEIC on Safari, GIF, BMP, AVIF, ...)
 * redrawn as a JPEG named `<base>.jpg`, at most SHRUNK_PIXELS. Throws when the
 * picture cannot be read.
 */
export function convertToJpeg(file: File): Promise<File> {
  return convert(file, 'image/jpeg', (p) => byPixels(p, SHRUNK_PIXELS))
}

/**
 * One page of a combined document: any picture the browser can open, redrawn as
 * JPEG with the phone's EXIF turn applied, at most `maxSide` on its long side.
 * Throws UNREADABLE_PICTURE when it cannot be read.
 */
export async function toPageJpeg(file: File, maxSide: number, quality: number): Promise<Blob> {
  let picture: Picture
  try {
    picture = await decode(file)
  } catch {
    throw new Error(UNREADABLE_PICTURE)
  }
  try {
    const blob = await redraw(picture, bySide(picture, maxSide), 'image/jpeg', quality)
    if (!blob) throw new Error(UNREADABLE_PICTURE)
    return blob
  } finally {
    picture.done()
  }
}

// ---------- getting any chosen file ready to upload ----------

export const UNREADABLE_PICTURE = "This picture can't be read. Send it as JPG or PNG, or take a photo of the document instead."

export type Signature = 'pdf' | 'png' | 'jpeg' | 'webp' | 'other-image' | 'unknown'

/** What the first bytes of a file say it is, whatever its name or type claims. */
export function sniffSignature(head: Uint8Array): Signature {
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b)
  const ascii = (from: number, text: string) => [...text].every((c, i) => head[from + i] === c.charCodeAt(0))
  if (ascii(0, '%PDF-')) return 'pdf'
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png'
  if (starts(0xff, 0xd8, 0xff)) return 'jpeg'
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'webp'
  if (ascii(0, 'GIF8')) return 'other-image'
  if (ascii(0, 'BM')) return 'other-image'
  if (starts(0x49, 0x49, 0x2a, 0x00) || starts(0x4d, 0x4d, 0x00, 0x2a)) return 'other-image' // TIFF
  if (ascii(4, 'ftyp') && ['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis'].some((b) => ascii(8, b))) return 'other-image' // HEIC, HEIF, AVIF
  return 'unknown'
}

async function readHead(file: File, n = 16): Promise<Uint8Array> {
  const part = file.slice(0, n)
  if (typeof part.arrayBuffer === 'function') return new Uint8Array(await part.arrayBuffer())
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'))
    reader.readAsArrayBuffer(part)
  })
}

const OTHER_IMAGE_NAME = /\.(heic|heif|webp|gif|bmp|avif|tiff?)$/i

/** The same bytes under a name and type that match them (the server checks both). */
function withType(file: File, type: string, extensions: RegExp, extension: string): File {
  if (file.type === type && extensions.test(file.name)) return file
  const name = extensions.test(file.name) ? file.name : renamed(file.name, extension)
  return new File([file], name, { type, lastModified: file.lastModified })
}

/**
 * What the file is for:
 * - `document` (default): any upload box; huge pictures only are made smaller.
 * - `screenshot`: a vehicle status screenshot; made smaller only over 10 MB.
 * - `camera`: the Take photo button; shrunk to PHOTO_MAX_SIDE like before.
 * - `logo`: a service or category picture (PNG, JPEG or WebP, up to 2 MB); other pictures become PNG.
 */
export type Purpose = 'document' | 'screenshot' | 'camera' | 'logo'

export type Prepared = { file: File; error?: undefined } | { file?: undefined; error: string }

/** Files this module already got ready: handing one on again (camera button, then the upload box) does nothing twice. */
const ready = new WeakSet<File>()

async function logoReady(file: File, signature: Signature): Promise<File> {
  const fixed =
    signature === 'png'
      ? withType(file, 'image/png', /\.png$/i, '.png')
      : signature === 'jpeg'
        ? withType(file, 'image/jpeg', /\.jpe?g$/i, '.jpg')
        : withType(file, 'image/webp', /\.webp$/i, '.webp')
  if (fixed.size <= LOGO_MAX_BYTES) {
    // Small enough: only the pixel count could still be too much for the server.
    let picture: Picture | undefined
    try {
      picture = await decode(fixed)
      if (picture.width * picture.height <= LOGO_MAX_PIXELS) return fixed
    } catch {
      return fixed
    } finally {
      picture?.done()
    }
  }
  try {
    return await convert(fixed, 'image/png', (p) => bySide(p, LOGO_SIDE))
  } catch {
    return fixed
  }
}

/**
 * Gets a chosen file (a camera photo, a gallery or WhatsApp picture, or a PDF)
 * ready for the server, which takes only PDF, PNG and JPEG with a matching name:
 * - PDF, PNG and JPEG (judged by their first bytes) keep their bytes, under the
 *   right extension; only huge pictures are made smaller (see Purpose).
 * - Any other picture the browser can open is turned into `<base>.jpg`.
 * - A picture that cannot be opened gives UNREADABLE_PICTURE.
 * - Anything else is returned unchanged, for the usual upload check to explain.
 */
export async function prepareUpload(file: File, purpose: Purpose = 'document'): Promise<Prepared> {
  if (ready.has(file)) return { file }
  const prepared = await prepare(file, purpose)
  if (prepared.file) ready.add(prepared.file)
  return prepared
}

async function prepare(file: File, purpose: Purpose): Promise<Prepared> {
  let signature: Signature
  try {
    signature = sniffSignature(await readHead(file))
  } catch {
    signature = 'unknown'
  }
  const shrink = (f: File) => (purpose === 'camera' ? shrinkPhoto(f) : shrinkIfHuge(f, purpose === 'screenshot'))
  if (purpose === 'logo') {
    if (signature === 'png' || signature === 'jpeg' || signature === 'webp') return { file: await logoReady(file, signature) }
  } else {
    if (signature === 'pdf') return { file: withType(file, 'application/pdf', /\.pdf$/i, '.pdf') }
    if (signature === 'png') return { file: await shrink(withType(file, 'image/png', /\.png$/i, '.png')) }
    if (signature === 'jpeg') return { file: await shrink(withType(file, 'image/jpeg', /\.jpe?g$/i, '.jpg')) }
  }
  const otherImage =
    signature === 'webp' ||
    signature === 'other-image' ||
    OTHER_IMAGE_NAME.test(file.name) ||
    (file.type.startsWith('image/') && !['image/png', 'image/jpeg', ...(purpose === 'logo' ? ['image/webp'] : [])].includes(file.type))
  if (otherImage) {
    try {
      return {
        file: purpose === 'logo' ? await convert(file, 'image/png', (p) => bySide(p, LOGO_SIDE)) : await convertToJpeg(file),
      }
    } catch {
      return { error: UNREADABLE_PICTURE }
    }
  }
  // Unrecognised bytes: the upload check and the server decide; a camera photo is still shrunk when it can be.
  if (purpose === 'logo') return { file }
  return { file: await shrink(file) }
}
