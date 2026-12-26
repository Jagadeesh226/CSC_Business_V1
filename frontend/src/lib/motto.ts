/** The motivational line on Home. General lines, and every third one is about the person's own day. */
export const MOTTOS = [
  'Every form you finish is one less worry for someone.',
  'Finish the hard one first. The rest will feel light.',
  'A clean file today saves a long call tomorrow.',
  'People remember who helped them. Be that person today.',
  'Small jobs, done well, build big trust.',
  'Check it once more. Someone is counting on it.',
  'One customer at a time. That is how a good day is made.',
  'A smile at the counter costs nothing and is never forgotten.',
  'You already know how to do this. Begin.',
  'Do today’s work today, and go home light.',
]

/** A new line this often, while Home is being looked at. */
export const MOTTO_MS = 60_000

/** An employee's own line, from today's finished jobs and the daily target. */
export function targetMotto(done: number, target: number): string {
  const left = target - done
  if (left <= 0) return 'Today’s target is done. Wonderful work.'
  if (done === 0) return 'The first job of the day is waiting for you.'
  return `${left === 1 ? 'One more job' : `${left} more jobs`} and today’s target is done.`
}

/** An admin's own line, from what everyone finished today. Nothing to say before the first job. */
export function teamMotto(done: number): string | null {
  if (done <= 0) return null
  return done === 1 ? 'The first job of today is finished. The team is on its way.' : `${done} jobs finished today. Tell the team well done.`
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
