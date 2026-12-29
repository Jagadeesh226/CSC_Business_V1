import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { formatMoney } from '../lib/format'
import { useOnce } from '../lib/hooks'
import { hasReceivedPayment } from '../lib/jobs'
import { cancelSuggestions } from '../lib/suggestions'
import type { Job } from '../lib/types'
import { Field } from './Field'
import { SuggestBox } from './SuggestBox'

const message = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')

/** Admin-only "Cancel job" with a reason. Cancelling is final. */
export function CancelJob({ job }: { job: Job }) {
  const qc = useQueryClient()
  const once = useOnce()
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const cancel = useMutation({
    mutationFn: (why: string) =>
      api.post('/api/v1/jobs/{job_id}/cancel', { params: { job_id: job.id }, body: { reason: why } }),
    onSuccess: (data) => {
      qc.setQueryData(['job', job.id], data)
      void qc.invalidateQueries({ queryKey: ['job', job.id, 'status-history'] })
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      void qc.invalidateQueries({ queryKey: ['dashboard'] })
      void qc.invalidateQueries({ queryKey: ['work-queue'] })
      void qc.invalidateQueries({ queryKey: ['notifications'] })
      setCancelling(false)
      setReason('')
    },
  })

  if (!cancelling) {
    return (
      <button
        type="button"
        className="btn btn-quiet btn-danger"
        onClick={() => {
          cancel.reset()
          setCancelling(true)
        }}
      >
        Cancel job
      </button>
    )
  }
  return (
    <form
      className="card section"
      aria-label="Cancel job"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (!reason.trim()) {
          setError('Enter a reason for cancelling this job.')
          return
        }
        setError('')
        void once(() => cancel.mutateAsync(reason.trim()))
      }}
    >
      <p>Cancelling is final. The job cannot be reopened.</p>
      {hasReceivedPayment(job) && (
        <div role="alert" className="notice notice-warning">
          {formatMoney(job.payment_summary?.paid)} was received for this job. Give it back to the customer, then void the payment below.
        </div>
      )}
      {cancel.isError && (
        <div role="alert" className="notice notice-error">
          {message(cancel.error)}
        </div>
      )}
      <Field label="Reason for cancelling" required error={error}>
        {(p) => (
          <SuggestBox inputId={p.id} options={cancelSuggestions(job)} value={reason} onPick={setReason} maxLength={1000}>
            <textarea {...p} rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </SuggestBox>
        )}
      </Field>
      <div className="actions">
        <button type="submit" className="btn btn-danger" disabled={cancel.isPending}>
          Cancel this job
        </button>
        <button type="button" className="btn" onClick={() => setCancelling(false)}>
          Keep the job
        </button>
      </div>
    </form>
  )
}
