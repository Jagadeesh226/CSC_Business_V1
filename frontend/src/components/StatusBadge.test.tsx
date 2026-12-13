import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { StatusBadge, type Tone } from './StatusBadge'
import { Icon } from './Icon'
import { statusLabel } from '../lib/format'
import { activeTone, checklistStateTone, documentStatusTone, jobStatusTone } from '../lib/statusTone'

describe('StatusBadge', () => {
  const tones: Tone[] = ['success', 'warning', 'danger', 'info', 'neutral']

  it.each(tones)('shows its text label with the %s variant, so colour is never the only signal', (tone) => {
    render(<StatusBadge tone={tone}>Label {tone}</StatusBadge>)
    const badge = screen.getByText(`Label ${tone}`)
    expect(badge.className).toContain(`badge-${tone}`)
    expect(badge.getAttribute('data-tone')).toBe(tone)
    expect(badge.textContent).toBe(`Label ${tone}`)
  })

  it('maps job statuses to the agreed variants', () => {
    // Pending red, Completed green, Cancelled grey.
    expect(jobStatusTone('pending')).toBe('danger')
    expect(jobStatusTone('completed')).toBe('success')
    expect(jobStatusTone('cancelled')).toBe('neutral')
    // Old history rows: still open work, so red.
    expect(jobStatusTone('in_progress')).toBe('danger')
    expect(jobStatusTone('waiting_for_documents')).toBe('danger')
    expect(jobStatusTone('submitted')).toBe('danger')
  })

  it.each([
    ['pending', 'Pending', 'danger'],
    ['completed', 'Completed', 'success'],
    ['cancelled', 'Cancelled', 'neutral'],
  ])('renders a %s job as a %s badge in the %s colour', (status, text, tone) => {
    render(<StatusBadge tone={jobStatusTone(status)}>{statusLabel(status)}</StatusBadge>)
    const badge = screen.getByText(text)
    expect(badge.getAttribute('data-tone')).toBe(tone)
    expect(badge.className).toContain(`badge-${tone}`)
  })

  it('maps document, checklist and active states', () => {
    expect(documentStatusTone('verified')).toBe('success')
    expect(documentStatusTone('needs_review')).toBe('warning')
    expect(documentStatusTone('needs_review', false)).toBe('neutral')
    expect(documentStatusTone('rejected')).toBe('danger')
    expect(checklistStateTone('verified')).toBe('success')
    expect(checklistStateTone('missing')).toBe('warning')
    expect(checklistStateTone('rejected')).toBe('danger')
    expect(activeTone(true)).toBe('success')
    expect(activeTone(false)).toBe('neutral')
  })
})

describe('Icon', () => {
  it('is a decorative 20px svg', () => {
    const { container } = render(<Icon name="jobs" />)
    const svg = container.querySelector('svg')
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(svg?.getAttribute('width')).toBe('20')
    expect(container.textContent).toBe('')
  })
})
