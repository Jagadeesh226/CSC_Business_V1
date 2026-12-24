import { ordinal } from '../lib/performance'

/** A five-pointed star with room for a number in its middle (40 x 40). */
const STAR = 'M20 4.6L25.53 13.6L35.79 16.07L28.94 24.1L29.76 34.63L20 30.6L10.24 34.63L11.06 24.1L4.21 16.07L14.47 13.6Z'
const MEDALS = ['gold', 'silver', 'bronze'] as const

function Star() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <path d={STAR} />
    </svg>
  )
}

/** A gold, silver or bronze star for the first three places, the plain number for the others. */
export function PlaceStar({ place }: { place: number | null }) {
  if (place === null) {
    return (
      <span className="place">
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">No place</span>
      </span>
    )
  }
  const medal = MEDALS[place - 1]
  return (
    <span className="place" data-medal={medal}>
      {medal && <Star />}
      <span className="place-number" aria-hidden="true">
        {place}
      </span>
      <span className="visually-hidden">
        {ordinal(place)} place{medal && `, ${medal} star`}
      </span>
    </span>
  )
}

/** The gold stars someone won in the month: one for every day finished in first place. */
export function GoldStars({ count }: { count: number }) {
  if (count === 0) return null
  const text = `${count} gold ${count === 1 ? 'star' : 'stars'}`
  return (
    <span className="gold-stars" data-medal="gold" title={`${text}: ${count === 1 ? 'one day' : `${count} days`} finished in first place`}>
      <Star />
      <span aria-hidden="true">{count}</span>
      <span className="visually-hidden">{text}</span>
    </span>
  )
}
