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
    const scale = Math.min(1, PHOTO_MAX_SIDE / longest)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(picture.width * scale)
    canvas.height = Math.round(picture.height * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.drawImage(picture.source, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', PHOTO_QUALITY))
    if (!blob || blob.size >= file.size) return file
    const name = `${file.name.replace(/\.[^.]*$/, '') || 'photo'}.jpg`
    return new File([blob], name, { type: 'image/jpeg', lastModified: file.lastModified })
  } catch {
    return file
  } finally {
    picture.done()
  }
}
