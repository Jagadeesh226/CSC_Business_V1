/** The hint under every upload box. */
export const UPLOAD_HINT = 'A photo (camera, gallery or WhatsApp) or a PDF, up to 10 MB.'

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
/**
 * File pickers: the phone gallery offers every photo (WhatsApp images included)
 * and PDFs. Pictures that are not PNG or JPEG are turned into JPEG before upload
 * (prepareUpload in photo.ts); the server still takes only PDF, PNG and JPEG.
 * .heic/.heif are left out on purpose: then iPhones turn HEIC photos into JPEG
 * themselves when they are picked.
 */
export const ACCEPT = 'image/*,application/pdf,.pdf,.png,.jpg,.jpeg,.webp'
const TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg'])
const EXTENSIONS = /\.(pdf|png|jpe?g)$/i

/** Returns a message when the file cannot be uploaded, otherwise null. */
export function validateUpload(file: File): string | null {
  const typeOk = file.type ? TYPES.has(file.type) : EXTENSIONS.test(file.name)
  if (!typeOk || !EXTENSIONS.test(file.name)) {
    return `"${file.name}" is not allowed. Choose a JPEG, PNG or PDF file.`
  }
  if (file.size === 0) return `"${file.name}" is empty.`
  if (file.size > MAX_UPLOAD_BYTES) {
    return `"${file.name}" is larger than 10 MB. Choose a smaller file.`
  }
  return null
}
