import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatDate } from '../lib/format'
import { PERFORMANCE_KEY, bonusRuleText, jobsText, monthLabel, monthName, rupees } from '../lib/performance'
import type { EmployeePerformance } from '../lib/types'
import { GiveBonusDialog } from './GiveBonusDialog'
import { ReasonDialog } from './ReasonDialog'

/** The bonus of one month: what is missing, that it can be given, or what was given. Admins act on it here. */
export function BonusPanel({ d, isAdmin, onNews }: { d: EmployeePerformance; isAdmin: boolean; onNews: (text: string) => void }) {
  const [open, setOpen] = useState<'give' | 'undo' | null>(null)
  const { bonus, status, jobs_to_go, calculated_amount } = d.bonus
  const rule = bonusRuleText(d.targets)
  return (
    <div>
      <h2>Bonus</h2>
      {bonus ? (
        <>
          <p className="target-numbers">
            <span>
              <strong>{rupees(bonus.amount)}</strong> given
            </span>
          </p>
          <p className="target-note">
            On {formatDate(bonus.given_at)} by {bonus.given_by.name}, for {jobsText(bonus.completed_jobs)}.
          </p>
          {bonus.note && <p className="bonus-note">{bonus.note}</p>}
          {isAdmin && (
            <button type="button" className="btn btn-quiet btn-danger" onClick={() => setOpen('undo')}>
              Undo
            </button>
          )}
        </>
      ) : status === 'due' ? (
        <>
          <p className="target-numbers">
            <span>
              <strong>{calculated_amount ? rupees(calculated_amount) : 'Earned'}</strong> {calculated_amount && 'earned'}
            </span>
          </p>
          <p className="target-note">{isAdmin ? `${d.user.name} reached the target. Nothing is given until you do it.` : 'You reached the target. An admin will give it.'}</p>
          {isAdmin && (
            <button type="button" className="btn btn-primary" onClick={() => setOpen('give')}>
              Give bonus
            </button>
          )}
        </>
      ) : (
        <>
          <p className="target-numbers">
            <span>{d.days_left === null ? `Not reached in ${monthName(d.month)}` : `${jobsText(jobs_to_go)} to go`}</span>
          </p>
          <p className="target-note">{rule ? `${rule}.` : 'No bonus amount is set yet.'}</p>
        </>
      )}
      {open === 'give' && (
        <GiveBonusDialog
          employee={d.user}
          month={d.month}
          onClose={() => setOpen(null)}
          onGiven={(b) => {
            setOpen(null)
            onNews(`Bonus of ${rupees(b.amount)} saved for ${b.user.name}.`)
          }}
        />
      )}
      {open === 'undo' && bonus && (
        <UndoBonusDialog
          d={d}
          bonusId={bonus.id}
          amount={bonus.amount}
          onClose={() => setOpen(null)}
          onUndone={() => {
            setOpen(null)
            onNews(`The bonus for ${monthLabel(d.month)} was undone.`)
          }}
        />
      )}
    </div>
  )
}

const UNDO_REASONS = ['Wrong amount.', 'Given by mistake.', 'Some jobs should not have counted.']

function UndoBonusDialog({ d, bonusId, amount, onClose, onUndone }: { d: EmployeePerformance; bonusId: number; amount: string; onClose: () => void; onUndone: () => void }) {
  const qc = useQueryClient()
  const undo = useMutation({
    mutationFn: (reason: string) => api.post('/api/v1/performance/bonuses/{bonus_id}/cancel', { params: { bonus_id: bonusId }, body: { reason } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: PERFORMANCE_KEY }),
    onSuccess: onUndone,
  })
  return (
    <ReasonDialog
      title="Undo this bonus"
      intro={`${d.user.name} will no longer see the ${rupees(amount)} for ${monthLabel(d.month)}. The record stays, with your reason, and you can give the bonus again.`}
      reasonLabel="Why?"
      suggestions={UNDO_REASONS}
      submitLabel="Undo bonus"
      pendingLabel="Undoing..."
      danger
      pending={undo.isPending}
      error={undo.error}
      onSubmit={(reason) => undo.mutate(reason)}
      onClose={onClose}
    />
  )
}
