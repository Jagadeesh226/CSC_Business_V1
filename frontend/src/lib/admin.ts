import type { TaskStatus, TaskType, UserRole } from './types'

export const ROLES: [UserRole, string][] = [
  ['admin', 'Admin'],
  ['employee', 'Employee'],
]
export const roleLabel = (r: string) => ROLES.find(([v]) => v === r)?.[1] ?? r

export const PASSWORD_MIN = 10
export const PASSWORD_MAX = 128

/** Problem with a temporary password and its repeat, or '' when fine. */
export function passwordProblem(password: string, repeat: string): { password: string; repeat: string } {
  const out = { password: '', repeat: '' }
  if (password.length < PASSWORD_MIN) out.password = `Use at least ${PASSWORD_MIN} characters.`
  else if (password.length > PASSWORD_MAX) out.password = `Use at most ${PASSWORD_MAX} characters.`
  if (!out.password && repeat !== password) out.repeat = 'The two passwords do not match.'
  return out
}

/** Amounts as the backend takes them: up to 10 digits and 2 decimals. Returns the cleaned amount or null. */
export function parseFee(text: string): string | null {
  const t = text.trim()
  return /^\d{1,10}(\.\d{1,2})?$/.test(t) ? t : null
}

export const CODE_PATTERN = /^[A-Za-z0-9_-]{2,50}$/
export const OCR_KEY_PATTERN = /^[a-z][a-z0-9_]{0,49}$/

export const TASK_TYPES: [TaskType, string][] = [
  ['document_ocr', 'Reading a document (OCR)'],
  ['document_read_ocr', 'Reading a document for the checklist (OCR)'],
  ['report_export', 'Report export'],
  ['customer_photo', "Finding a customer's picture"],
  ['electricity_lookup', 'Getting electricity bills'],
]
export const taskTypeLabel = (t: string) => TASK_TYPES.find(([v]) => v === t)?.[1] ?? t

export const TASK_STATUSES: [TaskStatus, string][] = [
  ['queued', 'Waiting'],
  ['running', 'Running'],
  ['succeeded', 'Done'],
  ['failed', 'Failed'],
]
export const taskStatusLabel = (s: string) => TASK_STATUSES.find(([v]) => v === s)?.[1] ?? s

/**
 * Only a failed task can be retried here, and not a document-reading task: that
 * is retried from the document (the backend refuses it from here).
 */
export function canRetryTask(task: { status: string; task_type: string }): boolean {
  return task.status === 'failed' && task.task_type !== 'document_ocr'
}

const WORKER_LABELS: Record<string, string> = {
  running: 'Running',
  stuck: 'Stuck (nothing finished for a long time)',
  not_reporting: 'Not reporting (may have crashed)',
  stopped: 'Stopped',
}
export const workerStateLabel = (s: string) => WORKER_LABELS[s] ?? s

/** How often the background overview is refreshed while the page is visible. A test can shorten it. */
export const overviewPoll = { ms: 30_000 }

/** A real calendar date written YYYY-MM-DD. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

export const MAX_RESOURCE_ID = 2_147_483_647
export function positiveId(value: string | null): number | undefined {
  if (!value || !/^\d{1,10}$/.test(value)) return undefined
  const n = Number(value)
  return n > 0 && n <= MAX_RESOURCE_ID ? n : undefined
}

/** Audit actions and entity types are short lower-case codes. */
export function codeParam(value: string | null): string {
  return value && /^[a-z][a-z0-9_]{0,99}$/.test(value) ? value : ''
}

/** A page number from the address: a whole number from 1 to 1,000,000, else 1. */
export function pageParam(value: string | null): number {
  const n = positiveId(value)
  return n !== undefined && n <= 1_000_000 ? n : 1
}
