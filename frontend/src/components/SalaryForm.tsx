import { useState, type KeyboardEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { useOnce } from '../lib/hooks'
import { PERFORMANCE_KEY, amountInput, amountProblem, cleanAmount, monthLabel } from '../lib/performance'
import { Dialog } from './Dialog'
import { Field } from './Field'

interface Props {
  employee: { id: number; name: string }
  /** The month it counts from: '2026-12'. */
  month: string
  salary: string | null
  onSaved: () => void
  onCancel?: () => void
}

/** Admins: what an employee earns a month. Not a <form>, because it also sits inside the pay form. */
export function SalaryForm({ employee, month, salary, onSaved, onCancel }: Props) {
  const qc = useQueryClient()
  const once = useOnce()
  const [amount, setAmount] = useState(amountInput(salary))
  const [touched, setTouched] = useState(false)
  const problem = amountProblem(amount, { zero: true })
  const save = useMutation({
    mutationFn: () => api.put('/api/v1/performance/employees/{user_id}/salary', { params: { user_id: employee.id }, body: { month, amount: cleanAmount(amount) } }),
    // The numbers around it are there before it closes.
    onSuccess: () => qc.invalidateQueries({ queryKey: PERFORMANCE_KEY }).then(onSaved),
  })
  const submit = () => {
    setTouched(true)
    if (!problem) void once(() => save.mutateAsync())
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    submit()
  }
  return (
    <div className="salary-form">
      <Field label="Monthly salary (₹)" required error={touched ? problem : undefined} hint={`From ${monthLabel(month)} on, until you change it.`}>
        {(p) => <input {...p} data-autofocus="" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} onKeyDown={onKeyDown} />}
      </Field>
      {save.isError && (
        <div role="alert" className="notice notice-error">
          {save.error instanceof ApiError ? save.error.message : 'Something went wrong. Please try again.'}
        </div>
      )}
      <div className="actions">
        <button type="button" className="btn btn-primary" onClick={submit} disabled={save.isPending}>
          {save.isPending ? 'Saving...' : 'Save salary'}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel} disabled={save.isPending}>
            Cancel
          </button>
        )}
      </div>
    </div>
  )
}

export function SalaryDialog({ onClose, ...form }: Omit<Props, 'onCancel'> & { onClose: () => void }) {
  return (
    <Dialog title={`Salary of ${form.employee.name}`} onClose={onClose}>
      <SalaryForm {...form} onCancel={onClose} />
    </Dialog>
  )
}
