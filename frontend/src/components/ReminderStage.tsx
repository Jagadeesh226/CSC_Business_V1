import { StatusBadge, type Tone } from './StatusBadge'

/**
 * Which of the three vehicle reminders this is: sent when 20, 10 and 5 days are left
 * (a newer one replaces the older in the list). 5 days is terracotta, 10 amber, 20 neutral.
 */
export function ReminderStage({ stage }: { stage: number | null | undefined }) {
  if (stage === null || stage === undefined) return null
  const tone: Tone = stage <= 5 ? 'danger' : stage <= 10 ? 'warning' : 'neutral'
  return (
    <span className="reminder-stage">
      <StatusBadge tone={tone}>{stage}-day reminder</StatusBadge>
    </span>
  )
}
