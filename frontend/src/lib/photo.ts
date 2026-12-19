import { MAX_UPLOAD_BYTES } from './files'

/** Longest side kept for a camera photo: plenty for reading a document. */
export const PHOTO_MAX_SIDE = 2500
export const PHOTO_QUALITY = 0.85

interface Picture {
  width: number
  height: number
  source: CanvasImageSource
  done: () => void
}

async function decode(file: File): Promise<Picture> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file)
    return { width: bitmap.width, height: bitmap.height, source: bitmap, done: () => bitmap.close() }
  }
  // Older Safari: through an <img>.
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

/** Redraws a decoded picture as JPEG, at most PHOTO_MAX_SIDE on its long side. Null when the canvas cannot. */
async function redrawAsJpeg(picture: Picture): Promise<Blob | null> {
  const longest = Math.max(picture.width, picture.height)
  const scale = Math.min(1, PHOTO_MAX_SIDE / longest)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(picture.width * scale))
  canvas.height = Math.max(1, Math.round(picture.height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(picture.source, 0, 0, canvas.width, canvas.height)
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', PHOTO_QUALITY))
}

/** The name without its extension (or "photo"), plus the new extension. */
export function renamed(name: string, extension: string): string {
  return `${name.replace(/\.[^.]*$/, '') || 'photo'}${extension}`
}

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
    const blob = await redrawAsJpeg(picture)
    if (!blob || blob.size >= file.size) return file
    return new File([blob], renamed(file.name, '.jpg'), { type: 'image/jpeg', lastModified: file.lastModified })
  } catch {
    return file
  } finally {
    picture.done()
  }
}

/**
 * Any picture the browser can open (WebP, HEIC on Safari, GIF, BMP, AVIF, ...)
 * redrawn as a JPEG named `<base>.jpg`. Throws when the picture cannot be read.
 */
export async function convertToJpeg(file: File): Promise<File> {
  const picture = await decode(file)
  try {
    const blob = await redrawAsJpeg(picture)
    if (!blob) throw new Error('The picture could not be redrawn.')
    return new File([blob], renamed(file.name, '.jpg'), { type: 'image/jpeg', lastModified: file.lastModified })
  } finally {
    picture.done()
  }
}

// ---------- getting any chosen file ready to upload ----------

export const UNREADABLE_PICTURE = "This picture can't be read. Send it as JPG or PNG, or take a photo of the document instead."

export type Signature = 'pdf' | 'png' | 'jpeg' | 'other-image' | 'unknown'

/** What the first bytes of a file say it is, whatever its name or type claims. */
export function sniffSignature(head: Uint8Array): Signature {
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b)
  const ascii = (from: number, text: string) => [...text].every((c, i) => head[from + i] === c.charCodeAt(0))
  if (ascii(0, '%PDF-')) return 'pdf'
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png'
  if (starts(0xff, 0xd8, 0xff)) return 'jpeg'
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'other-image' // WebP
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

export type Prepared = { file: File; error?: undefined } | { file?: undefined; error: string }

/**
 * Gets a chosen file (a camera photo, a gallery or WhatsApp picture, or a PDF)
 * ready for the server, which takes only PDF, PNG and JPEG with a matching name:
 * - PDF, PNG and JPEG (judged by their first bytes) keep their bytes, under the
 *   right extension; big PNG and JPEG photos are shrunk like camera photos.
 * - Any other picture the browser can open is turned into `<base>.jpg`.
 * - A picture that cannot be opened gives UNREADABLE_PICTURE.
 * - Anything else is returned unchanged, for the usual upload check to explain.
 */
export async function prepareUpload(file: File): Promise<Prepared> {
  let signature: Signature
  try {
    signature = sniffSignature(await readHead(file))
  } catch {
    signature = 'unknown'
  }
  if (signature === 'pdf') return { file: withType(file, 'application/pdf', /\.pdf$/i, '.pdf') }
  if (signature === 'png') return { file: await shrinkPhoto(withType(file, 'image/png', /\.png$/i, '.png')) }
  if (signature === 'jpeg') return { file: await shrinkPhoto(withType(file, 'image/jpeg', /\.jpe?g$/i, '.jpg')) }
  const otherImage =
    signature === 'other-image' ||
    OTHER_IMAGE_NAME.test(file.name) ||
    (file.type.startsWith('image/') && file.type !== 'image/png' && file.type !== 'image/jpeg')
  if (otherImage) {
    try {
      return { file: await convertToJpeg(file) }
    } catch {
      return { error: UNREADABLE_PICTURE }
    }
  }
  // Unrecognised bytes: a PNG or JPEG by name is still shrunk when it can be; the upload check and server decide the rest.
  return { file: await shrinkPhoto(file) }
}
