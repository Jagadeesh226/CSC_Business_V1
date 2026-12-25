import type { ReactNode } from 'react'
import { type TypePicture, typePicture } from '../lib/serviceTypes'

/** Head and shoulders, drawn around (x, y) at a size. The round badge cuts the body off below. */
function Figure({ x, y, size, tone, bun = false }: { x: number; y: number; size: number; tone: string; bun?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${size})`} className={tone}>
      {bun && <circle cx="0" cy="-17.5" r="3.6" />}
      <circle cx="0" cy="-9" r="7.2" />
      <path d="M-13 30V10.500C-13 4-8.500.5-3.600.5h7.200C8.500.5 13 4 13 10.500V30z" />
    </g>
  )
}

const PICTURES: Record<TypePicture, ReactNode> = {
  // One man, with a shirt collar and a tie.
  person: (
    <>
      <Figure x={24} y={30} size={1.15} tone="tl-main" />
      <path className="tl-gap" d="M20.600 30.600h6.800L24 35.600z" />
      <path className="tl-detail" d="M24 34.200l2.200 3L25 50h-2l-1.200-12.800z" />
    </>
  ),
  // Father, mother and a child in front.
  family: (
    <>
      <Figure x={15} y={27.500} size={0.86} tone="tl-main" />
      <Figure x={33} y={28.500} size={0.8} tone="tl-soft" bun />
      <Figure x={24} y={39} size={0.64} tone="tl-detail tl-front" />
    </>
  ),
  // Three grown-ups of the same kind.
  group: (
    <>
      <Figure x={12} y={27} size={0.78} tone="tl-soft" />
      <Figure x={36} y={27} size={0.78} tone="tl-soft" />
      <Figure x={24} y={33} size={1} tone="tl-main tl-front" />
    </>
  ),
  // An office building with a door.
  company: (
    <>
      <path className="tl-soft" d="M27 20h11a1.500 1.500 0 0 1 1.500 1.500V39H27z" />
      <path className="tl-main" d="M10.500 10h16a1.500 1.500 0 0 1 1.500 1.500V39H9V11.500A1.500 1.500 0 0 1 10.500 10z" />
      <path className="tl-gap" d="M13 14.500h4v4h-4zM20 14.500h4v4h-4zM13 21.500h4v4h-4zM20 21.500h4v4h-4zM31.500 24.500H36V28h-4.500zM31.500 31H36v3.500h-4.500z" />
      <path className="tl-detail" d="M15.500 30.500h6V39h-6z" />
      <path className="tl-main" d="M6.500 38.500h35v2h-35z" />
    </>
  ),
}

/** The picture of a type, or its first letter when there is no picture for it. Decorative: the name is next to it. */
export function TypeLogo({ name }: { name: string }) {
  const picture = typePicture(name)
  return (
    <span className="type-logo" aria-hidden="true" data-picture={picture ?? undefined}>
      {picture ? (
        <svg viewBox="0 0 48 48" focusable="false">
          {PICTURES[picture]}
        </svg>
      ) : (
        name.trim().charAt(0).toUpperCase()
      )}
    </span>
  )
}
