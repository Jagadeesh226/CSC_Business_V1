import type { EmployeePerformance } from './types'

/** Ready-made words for a month's pay. What the month itself shows comes first. */
export function complimentIdeas(d: EmployeePerformance): string[] {
  const ideas: string[] = []
  if (d.place === 1) ideas.push('First place this month. Excellent work.')
  if (d.completed >= d.targets.monthly_target) ideas.push('You reached the target. Very well done.')
  if (d.gold_stars > 0) ideas.push(`${d.gold_stars} gold ${d.gold_stars === 1 ? 'star' : 'stars'} this month. Keep it up.`)
  return [...ideas, 'Great work this month. Thank you.', 'Very good with customers.', 'Always on time and careful with the work.']
}

export function improvementIdeas(d: EmployeePerformance): string[] {
  const ideas: string[] = []
  if (d.overdue > 0) ideas.push('Finish the overdue jobs first.')
  if (d.admin && d.admin.jobs_without_fees > 0) ideas.push('Enter the fee on every job.')
  if (d.follow_ups_due > 0) ideas.push('Do the follow-ups on the day they are due.')
  if (d.days_worked > d.target_days) ideas.push(`Try to finish ${d.targets.daily_target} jobs on more days.`)
  return [...ideas, 'Check the documents once more before you finish a job.', 'Call the customer as soon as the work is ready.']
}
