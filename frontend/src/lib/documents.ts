import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { ApiError, api, apiUrl } from './api'

export interface UploadTarget {
  customerId: number
  jobId?: number
  checklistItemId?: number
  documentTypeId?: number
}

export function uploadDocument(file: File, target: UploadTarget) {
  const form = new FormData()
  form.append('file', file)
  if (target.jobId !== undefined) form.append('job_id', String(target.jobId))
  if (target.checklistItemId !== undefined) form.append('checklist_item_id', String(target.checklistItemId))
  if (target.documentTypeId !== undefined) form.append('document_type_id', String(target.documentTypeId))
  return api.postForm('/api/v1/customers/{customer_id}/documents', {
    params: { customer_id: target.customerId },
    form,
  })
}

const DOCUMENT_STATUS: Record<string, string> = {
  uploaded: 'Uploaded',
  processing: 'Reading document',
  needs_review: 'Ready for review',
  verified: 'Verified',
  rejected: 'Rejected',
}
export function documentStatusLabel(status: string): string {
  return DOCUMENT_STATUS[status] ?? status
}

/** Status text for a document; one that needs no checking is never "ready for review". */
export function documentStatusText(status: string, needsVerification: boolean): string {
  return !needsVerification && status === 'needs_review' ? DOCUMENT_STATUS.uploaded : documentStatusLabel(status)
}

const CHECKLIST_STATE: Record<string, string> = {
  missing: 'Missing',
  pending: 'Waiting for verification',
  rejected: 'Rejected',
  verified: 'Verified',
  received: 'Received (no check needed)',
}
export function checklistStateLabel(state: string): string {
  return CHECKLIST_STATE[state] ?? state
}

/** Documents the server is still reading. */
export function isReading(status: string): boolean {
  return status === 'processing' || status === 'uploaded'
}

/** Where a document is opened: the review page. */
export function reviewPath(documentId: number): string {
  return `/documents/${documentId}`
}

/** Same-origin file addresses. They need the signed-in session; they are not links to share. */
export function previewUrl(documentId: number, version?: number): string {
  const q = version ? `?version=${version}` : ''
  return apiUrl(`/api/v1/documents/${documentId}/preview${q}`)
}
export function downloadUrl(documentId: number, version?: number): string {
  const q = version ? `?version=${version}` : ''
  return apiUrl(`/api/v1/documents/${documentId}/download${q}`)
}

const REVIEW_KIND: Record<string, string> = {
  ocr_check: 'OCR check',
  ocr_failed: 'OCR failed',
  manual: 'Manual check',
  vehicle_reading: 'Vehicle reading',
}
export function reviewKindLabel(kind: string): string {
  return REVIEW_KIND[kind] ?? kind
}

/** Everything that shows a document (or its job and customer) may now be out of date. */
export function invalidateDocument(
  qc: QueryClient,
  doc: { id: number; customer_id: number; job_ids: number[] },
): Promise<unknown[]> {
  const keys: QueryKey[] = [
    ['review-queue'],
    ['document', doc.id],
    ['customer', doc.customer_id],
    ['jobs'],
    ['work-queue'],
    ['dashboard'],
    ...doc.job_ids.map((id): QueryKey => ['job', id]),
  ]
  return Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })))
}

/** A document the server is actively reading. ("uploaded" can also mean "never read": not a reason to wait.) */
export function isProcessing(status: string): boolean {
  return status === 'processing'
}

/** Polling while documents are being read. */
export const pollConfig = { ms: 2000, maxMs: 3 * 60 * 1000 }

export const REVIEW_FORBIDDEN =
  'Only the employee assigned to a job that uses this document, or an admin, can do this.'

/** Text for a failed review step. A 403 here always means "not the assigned employee". */
export function reviewErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.kind === 'forbidden' ? REVIEW_FORBIDDEN : err.message
  return 'Something went wrong. Please try again.'
}
