import { describe, expect, it } from 'vitest'
import { feeTypeLabel, formatDate, formatDateTime, statusLabel, todayInIndia } from './format'

describe('formatting', () => {
  it('shows a UTC time just before midnight as the next day in India', () => {
    expect(formatDateTime('2026-11-28T20:00:00Z')).toBe('29-11-2026 01:30')
    expect(formatDate('2026-11-28T20:00:00Z')).toBe('29-11-2026')
  })

  it('treats a timestamp without an offset as UTC', () => {
    expect(formatDateTime('2026-11-28T20:00:00')).toBe('29-11-2026 01:30')
    expect(formatDateTime('2026-11-28T20:00:00.123456')).toBe('29-11-2026 01:30')
  })

  it('respects an explicit offset', () => {
    expect(formatDateTime('2026-11-28T18:29:00+00:00')).toBe('28-11-2026 23:59')
  })

  it('does not shift a plain calendar date', () => {
    expect(formatDate('2026-11-28')).toBe('28-11-2026')
  })

  it('handles missing and invalid values', () => {
    expect(formatDate(null)).toBe('-')
    expect(formatDateTime('not a date')).toBe('-')
  })

  it('labels statuses in plain words', () => {
    expect(statusLabel('pending')).toBe('Pending')
    // Old history rows still read well.
    expect(statusLabel('waiting_for_documents')).toBe('Waiting for documents')
    expect(statusLabel('in_progress')).toBe('In progress')
    expect(statusLabel('submitted')).toBe('Submitted')
    expect(statusLabel('something_new')).toBe('something_new')
  })
})

describe('formatMoney', () => {
  it('shows rupees with two decimals and Indian grouping', async () => {
    const { formatMoney } = await import('./format')
    expect(formatMoney('1234567.5')).toBe('₹12,34,567.50')
    expect(formatMoney(0)).toBe('₹0.00')
    expect(formatMoney(null)).toBe('-')
    expect(formatMoney('abc')).toBe('-')
  })
})

describe('formatRelative', () => {
  const now = new Date('2026-11-29T10:00:00Z')
  it('describes minutes, hours and days', async () => {
    const { formatRelative } = await import('./format')
    expect(formatRelative('2026-11-29T09:59:30Z', now)).toBe('just now')
    expect(formatRelative('2026-11-29T09:15:00Z', now)).toBe('45 minutes ago')
    expect(formatRelative('2026-11-29T09:00:00Z', now)).toBe('1 hour ago')
    expect(formatRelative('2026-11-26T10:00:00', now)).toBe('3 days ago')
    expect(formatRelative('2026-11-29T09:01:00Z', now)).toBe('59 minutes ago')
    expect(formatRelative('2026-11-28T10:00:00Z', now)).toBe('1 day ago')
    expect(formatRelative('2026-11-28T10:01:00Z', now)).toBe('23 hours ago')
    expect(formatRelative(null, now)).toBe('-')
  })
})

describe('todayInIndia', () => {
  it('uses the India calendar, not UTC, near midnight', () => {
    expect(todayInIndia(new Date('2026-11-30T19:00:00Z'))).toBe('2026-12-01')
    expect(todayInIndia(new Date('2026-11-30T17:00:00Z'))).toBe('2026-11-30')
  })
})

describe('feeTypeLabel', () => {
  it('uses the snapshot label when there is one', () => {
    expect(feeTypeLabel('expense', 'Expense')).toBe('Expense')
    expect(feeTypeLabel('department', 'Department')).toBe('Department')
  })
  it('maps new and old receipt fee types to readable labels', () => {
    expect(feeTypeLabel('expense')).toBe('Expense')
    expect(feeTypeLabel('department', null)).toBe('Department')
    expect(feeTypeLabel('service')).toBe('Service charge')
    expect(feeTypeLabel('third_party')).toBe('Third-party fee')
    expect(feeTypeLabel('something_else')).toBe('something_else')
  })
})
