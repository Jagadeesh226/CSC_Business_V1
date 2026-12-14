import type { CSSProperties, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from './Logo'

/**
 * A compact catalogue tile: logo, bold name and a small subtitle, tinted with
 * `accent` (or the surrounding --accent when none is given).
 */
export function ServiceTile({
  id,
  name,
  logoVersion,
  subtitle,
  to,
  kind = 'service',
  accent,
  children,
}: {
  id: number
  name: string
  logoVersion: number | null
  subtitle?: string | null
  to: string
  kind?: 'service' | 'category'
  accent?: string
  children?: ReactNode
}) {
  const sub = subtitle?.trim()
  return (
    <Link to={to} className="dept-card tile-compact" style={accent ? ({ '--accent': accent } as CSSProperties) : undefined}>
      <Logo kind={kind} id={id} version={logoVersion} name={name} size="md" />
      <span className="dept-name">{name}</span>
      {sub && <span className="dept-meta">{sub}</span>}
      {children}
    </Link>
  )
}
