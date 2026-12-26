/**
 * The motivational line on Home. General lines, and every third one is about the person's own day.
 * Each is short, because it stands on a single line, also on a phone.
 */
export const MOTTOS = [
  'Every form you finish helps someone.',
  'Finish the hard one first.',
  'A clean file today saves a call tomorrow.',
  'People remember who helped them.',
  'Small jobs, done well, build big trust.',
  'Check it once more. It matters.',
  'One customer at a time.',
  'A smile at the counter is remembered.',
  'You already know how to do this. Begin.',
  'Do today’s work today, and go home light.',
]
/** The longest a line may be, so that it stays readable on one line of a phone. */
export const MOTTO_LENGTH = 42

/** A new line this often, while Home is being looked at. */
export const MOTTO_MS = 60_000

/** An employee's own line, from today's finished jobs and the daily target. */
export function targetMotto(done: number, target: number): string {
  const left = target - done
  if (left <= 0) return 'Today’s target is done. Wonderful work.'
  if (done === 0) return 'The first job of the day is waiting.'
  return `${left === 1 ? 'One more job' : `${left} more jobs`} and today’s target is done.`
}

/** An admin's own line, from what everyone finished today. Nothing to say before the first job. */
export function teamMotto(done: number): string | null {
  if (done <= 0) return null
  return done === 1 ? 'The team finished the first job today.' : `The team finished ${done} jobs today.`
}

/** Kept while the app is open, so returning to Home goes on with the next line. */
let step = 0
export const mottoStep = () => step
export const nextMottoStep = () => ++step
/** For tests: begin with the first line again. */
export const resetMottoForTests = () => {
  step = 0
}

/** The line at a step. Each day begins one line further, so the first one is not always the same. */
export function mottoAt(step: number, day: string, own: string | null): string {
  if (own && step % 3 === 1) return own
  const days = Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000)
  return MOTTOS[(days + step) % MOTTOS.length]
}
