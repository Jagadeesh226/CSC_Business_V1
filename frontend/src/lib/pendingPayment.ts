import type { PaymentMethod } from './types'

/**
 * A payment whose outcome is unknown (no answer, or a server fault) keeps its
 * Idempotency-Key in this browser tab's sessionStorage, so a reload or leaving
 * and coming back still retries the SAME payment. Never localStorage: that is
 * shared between tabs. Storage can be blocked, so every access is guarded and
 * the page falls back to keeping the key in memory only.
 */
export interface PendingPayment {
  key: string
  amount: string
  method: PaymentMethod
  reference: string
  notes: string
  savedAt: number
}

/** Shorter than any server-side memory of the key (the backend never expires it). */
export const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000
const storageKey = (jobId: number) => `csc.pendingPayment.${jobId}`

export function clearPending(jobId: number): void {
  try {
    sessionStorage.removeItem(storageKey(jobId))
  } catch {
    // Storage unavailable: nothing to clear.
  }
}

export function savePending(jobId: number, entry: Omit<PendingPayment, 'savedAt'>): void {
  try {
    sessionStorage.setItem(storageKey(jobId), JSON.stringify({ ...entry, savedAt: Date.now() }))
  } catch {
    // Storage unavailable or full: the key stays in memory only.
  }
}

export function loadPending(jobId: number): PendingPayment | null {
  try {
    const raw = sessionStorage.getItem(storageKey(jobId))
    if (!raw) return null
    const v = JSON.parse(raw) as Partial<PendingPayment> | null
    const ok =
      v != null &&
      typeof v.key === 'string' &&
      /^[A-Za-z0-9._:-]{8,100}$/.test(v.key) &&
      typeof v.amount === 'string' &&
      typeof v.method === 'string' &&
      typeof v.reference === 'string' &&
      typeof v.notes === 'string' &&
      typeof v.savedAt === 'number'
    if (!ok || Date.now() - (v.savedAt as number) > PENDING_MAX_AGE_MS || (v.savedAt as number) > Date.now() + 60_000) {
      clearPending(jobId)
      return null
    }
    return v as PendingPayment
  } catch {
    return null
  }
}
