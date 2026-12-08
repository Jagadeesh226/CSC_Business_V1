import type { Tone } from '../components/StatusBadge'

const JOB: Record<string, Tone> = {
  pending: 'neutral',
  in_progress: 'info',
  waiting_for_documents: 'warning',
  submitted: 'info',
  completed: 'success',
  cancelled: 'danger',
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
