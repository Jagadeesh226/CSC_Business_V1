import type { ReactNode } from 'react'
import { Icon } from './Icon'

/**
 * Longer help folded behind a small "?" button, so pages stay short to read.
 * The text stays in the page (screen readers and search find it); it opens on click.
 */
export function Help({ label = 'More about this', children }: { label?: string; children: ReactNode }) {
  return (
    <details className="help">
      <summary title={label}>
        <Icon name="help" />
        <span className="visually-hidden">{label}</span>
      </summary>
      <div className="help-body">{children}</div>
    </details>
  )
}
