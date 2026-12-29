import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { dateProblem } from '../lib/dates'
import { jobNoteSuggestions } from '../lib/suggestions'
import type { Job } from '../lib/types'
import { Dialog } from './Dialog'
import { DateInput } from './DateInput'
import { Field } from './Field'
import { ErrorNotice, Loading } from './Status'
import { SuggestBox } from './SuggestBox'

/** Change a job's title, due date, notes and (for services that need one) vehicle. */
export function JobEditDialog({ job, onClose, onSaved }: { job: Job; onClose: () => void; onSaved: (job: Job) => void }) {
  const qc = useQueryClient()
  const [title, setTitle] = useState(job.title)
  const [dueDate, setDueDate] = useState(job.due_date ?? '')
  const [notes, setNotes] = useState(job.description ?? '')
  const [vehicleId, setVehicleId] = useState(job.vehicle ? String(job.vehicle.id) : '')
  const [errors, setErrors] = useState<Record<string, string>>({})

  // The job only carries a short service reference, so ask the service list whether it needs a vehicle.
  const services = useQuery({
    queryKey: ['services', 'active'],
    queryFn: () => api.get('/api/v1/services', { query: { active: true } }),
    staleTime: 5 * 60 * 1000,
  })
  const needsVehicle = services.data?.find((s) => s.id === job.service?.id)?.requires_vehicle === true
  const showVehicle = needsVehicle || job.vehicle !== null
  const vehicles = useQuery({
    queryKey: ['vehicles', { customer_id: job.customer.id }],
    queryFn: () => api.get('/api/v1/vehicles', { query: { customer_id: job.customer.id, page_size: 100 } }),
    enabled: showVehicle,
  })

  const save = useMutation({
    mutationFn: () =>
      api.patch('/api/v1/jobs/{job_id}', {
        params: { job_id: job.id },
        body: {
          title: title.trim(),
          due_date: dueDate || null,
          description: notes.trim() === '' ? null : notes,
          ...(showVehicle ? { vehicle_id: vehicleId ? Number(vehicleId) : null } : {}),
        },
      }),
    onSuccess: (updated) => {
      qc.setQueryData(['job', job.id], updated)
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      void qc.invalidateQueries({ queryKey: ['job', job.id] })
      void qc.invalidateQueries({ queryKey: ['dashboard'] })
      onSaved(updated)
    },
    onError: (err) => {
      if (err instanceof ApiError && err.kind === 'validation') setErrors(err.fieldErrors)
      else setErrors({})
    },
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (save.isPending) return
    const next: Record<string, string> = {}
    const t = title.trim()
    if (!t) next.title = 'Enter a job title.'
    else if (t.length > 200) next.title = 'Use 200 characters or fewer.'
    const wrongDate = dateProblem(dueDate)
    if (wrongDate) next.due_date = wrongDate
    setErrors(next)
    if (Object.keys(next).length === 0) save.mutate()
  }

  const knownVehicles = vehicles.data?.items ?? []
  const currentMissing = job.vehicle !== null && !knownVehicles.some((v) => v.id === job.vehicle?.id)
  const serverMessage =
    save.error instanceof ApiError
      ? save.error.message
      : save.error
        ? 'Something went wrong. Please try again.'
        : ''
  const showServerMessage = serverMessage !== '' && Object.keys(errors).length === 0

  return (
    <Dialog title={`Edit job ${job.job_number}`} onClose={onClose} busy={save.isPending}>
      <form onSubmit={submit} noValidate>
        <Field label="Job title" error={errors.title}>
          {(p) => <input {...p} data-autofocus maxLength={200} autoComplete="off" value={title} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <Field label="Due date (optional)" error={errors.due_date}>
          {(p) => <DateInput {...p} value={dueDate} onChange={setDueDate} />}
        </Field>
        <Field label="Notes (optional)" error={errors.description}>
          {(p) => (
            <SuggestBox inputId={p.id} options={jobNoteSuggestions(job.service, title)} value={notes} onPick={setNotes} maxLength={5000}>
              <textarea {...p} rows={3} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </SuggestBox>
          )}
        </Field>
        {showVehicle && (
          <>
            {vehicles.isPending && <Loading label="Loading vehicles..." />}
            {vehicles.isError && <ErrorNotice error={vehicles.error} onRetry={() => void vehicles.refetch()} />}
            {vehicles.data && (
              <Field label="Vehicle" error={errors.vehicle_id}>
                {(p) => (
                  <select {...p} value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
                    <option value="">No vehicle</option>
                    {currentMissing && job.vehicle && <option value={job.vehicle.id}>{job.vehicle.registration_number}</option>}
                    {knownVehicles.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.registration_number}
                        {v.owner_name ? ` (${v.owner_name})` : ''}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
          </>
        )}
        {showServerMessage && (
          <div role="alert" className="notice notice-error">
            {serverMessage}
          </div>
        )}
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {save.isPending ? 'Saving...' : 'Save changes'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  )
}
