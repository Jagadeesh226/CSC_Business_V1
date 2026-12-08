import type { ReactNode } from 'react'

export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

/**
 * A coloured pill. The text is always shown, so colour is never the only signal.
 * Text and background pairs are defined in tokens.css and meet WCAG AA contrast.
 */
export function StatusBadge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`badge badge-${tone}`} data-tone={tone}>
      {children}
    </span>
  )
}
