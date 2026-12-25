import { useState } from 'react'
import { apiUrl } from '../lib/api'
import { initialsOf } from '../lib/initials'

export type LogoKind = 'category' | 'service'

function logoPath(kind: LogoKind, id: number, version: number): string {
  const base = kind === 'category' ? '/api/v1/service-categories' : '/api/v1/services'
  return apiUrl(`${base}/${id}/logo?v=${version}`)
}

/**
 * A round picture, or the name's initials when there is none (or it cannot load).
 * Decorative: the name is always written next to it, so the image has an empty alt.
 */
export function Logo({
  kind,
  id,
  version,
  name,
  size = 'md',
}: {
  kind: LogoKind
  id: number
  version: number | null
  name: string
  size?: 'sm' | 'md' | 'lg'
}) {
  const [failed, setFailed] = useState<number | null>(null)
  const show = version !== null && failed !== version
  return (
    <span className={`logo logo-${size} logo-${kind}${show ? ' logo-has-img' : ''}`} data-testid="logo">
      {show ? (
        <img src={logoPath(kind, id, version)} alt="" onError={() => setFailed(version)} />
      ) : (
        <span aria-hidden="true">{initialsOf(name)}</span>
      )}
    </span>
  )
}
