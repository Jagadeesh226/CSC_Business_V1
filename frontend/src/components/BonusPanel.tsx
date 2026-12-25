import { bonusRuleText, jobsText, monthName, rupees } from '../lib/performance'
import type { EmployeePerformance } from '../lib/types'

/** An employee's own bonus of a month: how far it is, that it is earned, or that it was paid. */
export function BonusPanel({ d }: { d: EmployeePerformance }) {
  const { bonus, status, jobs_to_go, calculated_amount } = d.bonus
  const rule = bonusRuleText(d.targets)
  let big = d.days_left === null ? `Not reached in ${monthName(d.month)}` : `${jobsText(jobs_to_go)} to go`
  let word = ''
  let note = rule ? `${rule}.` : 'No bonus amount is set yet.'
  if (bonus) {
    big = rupees(bonus.amount)
    word = 'paid'
    note = `For ${jobsText(bonus.completed_jobs)}.`
  } else if (status === 'due') {
    big = calculated_amount ? rupees(calculated_amount) : 'Earned'
    word = calculated_amount ? 'earned' : ''
    note = 'You reached the target. It comes with your pay.'
  }
  return (
    <div>
      <h2>Bonus</h2>
      <p className="target-numbers">
        <span>
          {status === 'not_reached' ? big : <strong>{big}</strong>} {word}
        </span>
      </p>
      <p className="target-note">{note}</p>
    </div>
  )
}
