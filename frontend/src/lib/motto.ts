/**
 * The motivational line on Home: the owner's 24 lines about business (30 Dec 2026), and no job counts.
 * Work, customers, quality and growing together take turns. Each stands on a single line, also on a phone.
 */
export const MOTTOS = [
  'Every extra job helps our business grow.',
  'A happy customer brings two more.',
  'Do it right the first time.',
  'Don’t wait for work. Go and find it.',
  'Good service is our best advertisement.',
  'When the business grows, you grow.',
  'Finish one job, then start the next.',
  'Greet well, serve fast, earn trust.',
  'Correct work builds our good name.',
  'A busy counter is a growing business.',
  'Serve them well and they will come back.',
  'One team, one goal: happy customers.',
  'Fast work brings more customers.',
  'Every customer is a chance to grow.',
  'Fast is good. Fast and correct is best.',
  'Start strong. Finish stronger.',
  'Ask every customer: anything else today?',
  'Small effort every day, big growth.',
  'Hard work today, success tomorrow.',
  'Never send a customer away without help.',
  'Clear today’s work. Start tomorrow fresh.',
  'Give your best and results will follow.',
  'Be the one customers ask for by name.',
  'Winners finish what they start.',
]
/** The longest a line may be, so that it stays readable on one line of a phone. */
export const MOTTO_LENGTH = 42

/** A new line this often, while Home is being looked at. */
export const MOTTO_MS = 60_000

/** Kept while the app is open, so returning to Home goes on with the next line. */
let step = 0
export const mottoStep = () => step
export const nextMottoStep = () => ++step
/** For tests: begin with the first line again. */
export const resetMottoForTests = () => {
  step = 0
}

/** The line at a step. Each day begins one line further, so the first one is not always the same. */
export function mottoAt(step: number, day: string): string {
  const days = Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000)
  return MOTTOS[(days + step) % MOTTOS.length]
}
