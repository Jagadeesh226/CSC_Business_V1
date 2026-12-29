import type { PickedCustomer } from '../components/CustomerPicker'
import type { Service } from './types'

/**
 * What was typed in New job when the session ended, so that signing in again brings it back.
 * It stays in this page's memory only (it holds a customer's name and phone number), belongs to
 * the person who typed it, and is gone when somebody else signs in or the person signs out.
 */
export interface JobDraft {
  service: Service | null | undefined
  type: string | null | undefined
  option: string | null
  people: string
  mobile: string
  customer: PickedCustomer | null | undefined
  title: string | null
  dueDate: string
  description: string
  vehicleId: string
}

let typed: JobDraft | null = null
let kept: { userId: number; draft: JobDraft } | null = null

/** The form tells what is in it (null: nothing worth keeping, or the form is gone). */
export function draftIs(draft: JobDraft | null): void {
  typed = draft
}

/** The session of this person ended: keep what is in the form. */
export function keepDraft(userId: number): void {
  if (typed) kept = { userId, draft: typed }
}

export const keptDraft = (userId: number | undefined): JobDraft | null => (kept && kept.userId === userId ? kept.draft : null)

export function forgetDraft(): void {
  kept = null
}
