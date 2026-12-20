import { MAX_UPLOAD_BYTES } from './files'
import { toPageJpeg } from './photo'
import { pageLabel } from './pages'

/**
 * A page is as big in points as the picture is in pixels at 200 dpi (px x 72 / 200): the server
 * renders PDF pages at 200 dpi, so it sees the picture at its own pixel size.
 */
const pt = (pixels: number) => Number(((pixels * 72) / 200).toFixed(2))

export const PDF_TOO_LARGE = 'These pictures are still larger than 10 MB together. Take them at a lower camera resolution, or leave a page out.'

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('The picture could not be read.'))
    reader.readAsArrayBuffer(blob)
  })
}

interface JpegInfo {
  width: number
  height: number
  components: number
}

/** Size and colour channels of a JPEG, read from its start-of-frame marker. */
export function jpegInfo(data: Uint8Array): JpegInfo {
  if (data[0] !== 0xff || data[1] !== 0xd8) throw new Error('Not a JPEG picture.')
  let i = 2
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) {
      i++
      continue
    }
    const marker = data[i + 1]
    if (marker === 0xff) {
      i++
      continue
    }
    // Markers without a length: standalone and restart markers.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    const length = (data[i + 2] << 8) | data[i + 3]
    // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (data[i + 5] << 8) | data[i + 6], width: (data[i + 7] << 8) | data[i + 8], components: data[i + 9] }
    }
    i += 2 + length
  }
  throw new Error('The picture size could not be read.')
}

const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff)

/** Two digits. */
const two = (n: number) => String(n).padStart(2, '0')

export function pdfName(now = new Date()): string {
  return `document-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}.pdf`
}

/**
 * A PDF with one page per JPEG, in order. Each page is sized to the picture's
 * shape and the JPEG bytes are embedded as they are (/DCTDecode).
 */
export async function imagesToPdf(jpegs: Blob[], name = pdfName()): Promise<File> {
  if (jpegs.length === 0) throw new Error('There are no pictures to combine.')
  const images = await Promise.all(
    jpegs.map(async (blob) => {
      const data = await bytesOf(blob)
      return { data, ...jpegInfo(data) }
    }),
  )
  const parts: Uint8Array[] = []
  const offsets: number[] = [] // offsets[n] = where object n starts (index 0 unused)
  let length = 0
  const push = (part: Uint8Array | string) => {
    const bytes = typeof part === 'string' ? latin1(part) : part
    parts.push(bytes)
    length += bytes.length
  }
  const object = (n: number, ...body: (Uint8Array | string)[]) => {
    offsets[n] = length
    push(`${n} 0 obj\n`)
    body.forEach(push)
    push('\nendobj\n')
  }

  push('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n')
  // Objects: 1 catalog, 2 pages, then page / contents / image for each picture.
  object(1, '<< /Type /Catalog /Pages 2 0 R >>')
  const kids = images.map((_, k) => `${3 + k * 3} 0 R`).join(' ')
  object(2, `<< /Type /Pages /Kids [${kids}] /Count ${images.length} >>`)
  images.forEach((img, k) => {
    const page = 3 + k * 3
    const width = pt(img.width)
    const height = pt(img.height)
    const space = img.components === 1 ? '/DeviceGray' : img.components === 4 ? '/DeviceCMYK' : '/DeviceRGB'
    const content = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`
    object(
      page,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 ${page + 2} 0 R >> >> /Contents ${page + 1} 0 R >>`,
    )
    object(page + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    object(
      page + 2,
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace ${space} /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.data.length} >>\nstream\n`,
      img.data,
      '\nendstream',
    )
  })
  const count = 3 + images.length * 3
  const xref = length
  push(`xref\n0 ${count}\n0000000000 65535 f \n`)
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`)
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return new File(parts as BlobPart[], name, { type: 'application/pdf' })
}

/** Size and quality tried in turn until the PDF fits under the upload limit. */
const ATTEMPTS: [side: number, quality: number][] = [
  [2500, 0.85],
  [2000, 0.7],
  [1600, 0.6],
  [1200, 0.5],
]

/**
 * Several pictures (any the browser can open) combined into one PDF under the
 * upload limit: each is turned upright and redrawn as JPEG, with a lower size
 * and quality tried when the first result is too big. Throws PDF_TOO_LARGE.
 * `maxBytes` is the upload limit; tests pass a small one to stay fast.
 */
export async function picturesToPdf(files: File[], maxBytes: number = MAX_UPLOAD_BYTES): Promise<File> {
  for (const [side, quality] of ATTEMPTS) {
    const jpegs: Blob[] = []
    for (const [i, file] of files.entries()) {
      try {
        jpegs.push(await toPageJpeg(file, side, quality))
      } catch {
        throw new Error(`${pageLabel(i)} can't be read. Remove it and add the picture again.`)
      }
    }
    const pdf = await imagesToPdf(jpegs)
    if (pdf.size <= maxBytes) return pdf
  }
  throw new Error(PDF_TOO_LARGE)
}
