import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from './Logo'

/**
 * A compact catalogue tile: logo, bold name and a small subtitle, tinted with
 * the accent class given (accent-1 ... accent-8), or the surrounding --accent.
 */
export function ServiceTile({
  id,
  name,
  logoVersion,
  subtitle,
  to,
  kind = 'service',
  accentClass,
  children,
}: {
  id: number
  name: string
  logoVersion: number | null
  subtitle?: string | null
  to: string
  kind?: 'service' | 'category'
  accentClass?: string
  children?: ReactNode
}) {
  const sub = subtitle?.trim()
  return (
    <Link to={to} className={accentClass ? `dept-card tile-compact ${accentClass}` : 'dept-card tile-compact'}>
      <Logo kind={kind} id={id} version={logoVersion} name={name} size="md" />
      <span className="dept-name">{name}</span>
      {sub && <span className="dept-meta">{sub}</span>}
      {children}
    </Link>
  )
}
