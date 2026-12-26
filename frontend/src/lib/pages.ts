// Wording and limits for documents made of several pictures (components/PagePicker.tsx).

export const MAX_PAGES = 5
/** The pictures of one document are read on the server for the first pages only. */
export const READ_PAGES = 3

export const PAGES_HINT = 'Front and back? Add both pictures: they are saved as one document.'
export const PDF_MIX = "A PDF can't be combined with pictures. Upload the PDF on its own, or choose pictures only."

/** "Page 1 (front)", "Page 2 (back)", "Page 3"... */
export const pageLabel = (index: number) => `Page ${index + 1}${index === 0 ? ' (front)' : index === 1 ? ' (back)' : ''}`
/** Pages added to a document later: "New page", "New page 2"... */
export const extraPageLabel = (index: number) => (index === 0 ? 'New page' : `New page ${index + 1}`)

/** Kinds that are one picture by nature: nothing to add to them. */
const ONE_PICTURE = new Set(['PHOTO', 'SIGNATURE', 'VEHICLE_STATUS_SCREENSHOT'])
export const takesMorePages = (typeCode: string | null | undefined): boolean => !ONE_PICTURE.has((typeCode ?? '').toUpperCase())
