import { useState } from 'react'
import { apiUrl } from '../lib/api'

/**
 * A customer's profile picture, or a single person in blue when there is none (or it cannot load).
 * Decorative: the customer's name is always next to it.
 */
export function CustomerPhoto({ id, version, size = 'sm' }: { id: number; version: number | null | undefined; size?: 'sm' | 'lg' | 'xl' }) {
  const [failed, setFailed] = useState<number | null>(null)
  const show = version != null && failed !== version
  return (
    <span className={`person-photo person-photo-${size}`} data-testid="customer-photo" data-photo={show ? 'yes' : 'no'}>
      {show ? (
        <img
          key={version}
          src={apiUrl(`/api/v1/customers/${id}/photo?v=${version}`)}
          alt=""
          loading={size === 'sm' ? 'lazy' : undefined}
          onError={() => setFailed(version)}
        />
      ) : (
        <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">
          <circle cx="24" cy="18.500" r="8.500" />
          <path d="M24 30c-9.500 0-16 5.200-16 13v5h32v-5c0-7.800-6.500-13-16-13z" />
        </svg>
      )}
    </span>
  )
}
