import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { StatusBadge, type Tone } from './StatusBadge'
import { Icon } from './Icon'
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
    expect(jobStatusTone('completed')).toBe('success')
    expect(jobStatusTone('waiting_for_documents')).toBe('warning')
    expect(jobStatusTone('cancelled')).toBe('danger')
    expect(jobStatusTone('in_progress')).toBe('info')
    expect(jobStatusTone('submitted')).toBe('info')
    expect(jobStatusTone('pending')).toBe('neutral')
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
