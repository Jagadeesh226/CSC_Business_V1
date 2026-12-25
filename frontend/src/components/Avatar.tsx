import { initialsOf } from '../lib/initials'

/** A colleague's initials in a circle. The colour follows the person, not the place. Decorative: the name is written next to it. */
export function Avatar({ user }: { user: { id: number; name: string } }) {
  return (
    <span className="face" data-accent={(user.id % 8) + 1} aria-hidden="true">
      {initialsOf(user.name)}
    </span>
  )
}
