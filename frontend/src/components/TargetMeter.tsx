import type { ReactNode } from 'react'
import { jobsText } from '../lib/performance'
import { Icon } from './Icon'

/** Up to this many jobs each one gets its own mark; a larger target is one long bar. */
const MAX_MARKS = 40

/** How much of a target is done. Decorative: the numbers are always written next to it. */
export function Meter({ done, target, marks = false }: { done: number; target: number; marks?: boolean }) {
  if (marks && target <= MAX_MARKS) {
    return (
      <span className="meter meter-marks" aria-hidden="true">
        {Array.from({ length: target }, (_, i) => (
          <span key={i} data-done={i < done || undefined} />
        ))}
      </span>
    )
  }
  return (
    <span className="meter" aria-hidden="true">
      <span style={{ width: `${Math.min(100, (done / target) * 100)}%` }} />
    </span>
  )
}

/** "13 of 20 jobs", what is still missing (or was, once the month is over), and the meter under it. */
export function TargetProgress({ done, target, marks, over, children }: { done: number; target: number; marks?: boolean; over?: boolean; children?: ReactNode }) {
  return (
    <div className="target-progress">
      <p className="target-numbers">
        <span>
          <strong>{done}</strong> of {jobsText(target)}
        </span>
        {done >= target ? (
          <span className="target-met">
            <Icon name="check" />
            {done > target ? `Target reached, ${done - target} more` : 'Target reached'}
          </span>
        ) : (
          <span className="target-left">
            {target - done} {over ? 'short' : 'to go'}
          </span>
        )}
      </p>
      <Meter done={done} target={target} marks={marks} />
      {children}
    </div>
  )
}
