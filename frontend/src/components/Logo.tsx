import { useState } from 'react'
import { apiUrl } from '../lib/api'

export type LogoKind = 'category' | 'service'

function logoPath(kind: LogoKind, id: number, version: number): string {
  const base = kind === 'category' ? '/api/v1/service-categories' : '/api/v1/services'
  return apiUrl(`${base}/${id}/logo?v=${version}`)
}

/** Up to two capital letters from the name: "Income Tax" gives "IT". */
function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '').slice(0, 2)
  return letters.toUpperCase() || '?'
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
