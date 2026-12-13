import type { Tone } from '../components/StatusBadge'

// Pending is red, Completed is green, Cancelled is grey (client request, Dec 2026).
const JOB: Record<string, Tone> = {
  pending: 'danger',
  completed: 'success',
  cancelled: 'neutral',
  // Former statuses, seen only in old history rows: still open work, so red.
  in_progress: 'danger',
  waiting_for_documents: 'danger',
  submitted: 'danger',
}
export function jobStatusTone(status: string): Tone {
  return JOB[status] ?? 'neutral'
}

const DOCUMENT: Record<string, Tone> = {
  uploaded: 'neutral',
  processing: 'info',
  needs_review: 'warning',
  verified: 'success',
  rejected: 'danger',
}
/** A document that needs no checking is never "ready for review" (see documentStatusText). */
export function documentStatusTone(status: string, needsVerification = true): Tone {
  if (!needsVerification && status === 'needs_review') return 'neutral'
  return DOCUMENT[status] ?? 'neutral'
}

const CHECKLIST: Record<string, Tone> = {
  missing: 'warning',
  pending: 'info',
  rejected: 'danger',
  verified: 'success',
  received: 'success',
}
export function checklistStateTone(state: string): Tone {
  return CHECKLIST[state] ?? 'neutral'
}

export function activeTone(isActive: boolean): Tone {
  return isActive ? 'success' : 'neutral'
}
