import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import type { Vehicle, VehicleCategory } from '../lib/types'
import { CATEGORIES, errorText } from '../lib/vehicles'
import { Dialog } from './Dialog'
import { Field } from './Field'

type Create = NonNullable<Parameters<typeof api.post<'/api/v1/vehicles'>>[1]>['body']
type Update = NonNullable<Parameters<typeof api.patch<'/api/v1/vehicles/{vehicle_id}'>>[1]>['body']

interface Values {
  registration: string
  category: VehicleCategory | ''
  owner: string
  chassis: string
  engine: string
  phone: string
  assignedTo: string
  active: boolean
}

export type VehicleFormMode =
  | { kind: 'create'; customer: { id: number; name: string } }
  | { kind: 'edit'; vehicle: Vehicle; /** may see and change chassis/engine (admin or responsible employee) */ canReveal: boolean }

const blankToNull = (v: string) => (v.trim() === '' ? null : v.trim())

/**
 * Add a vehicle, or edit one. Chassis and engine numbers are never shown here:
 * when editing, leave them empty to keep them, or type a new number to replace it.
 */
export function VehicleFormDialog({
  mode,
  isAdmin,
  meId,
  onClose,
  onSaved,
}: {
  mode: VehicleFormMode
  isAdmin: boolean
  meId: number | undefined
  onClose: () => void
  onSaved: (vehicle: Vehicle) => void
}) {
  const editing = mode.kind === 'edit' ? mode.vehicle : null
  const initial: Values = {
    registration: editing?.registration_number ?? '',
    category: editing?.category ?? '',
    owner: editing?.owner_name ?? '',
    chassis: '',
    engine: '',
    phone: editing?.contact_phone ?? '',
    assignedTo: editing ? String(editing.assigned_to?.id ?? '') : meId ? String(meId) : '',
    active: editing?.is_active ?? true,
  }
  const [v, setV] = useState<Values>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const set = <K extends keyof Values>(k: K, value: Values[K]) => setV((prev) => ({ ...prev, [k]: value }))
  const canNumbers = mode.kind === 'create' || mode.canReveal

  const users = useQuery({
    queryKey: ['users', 'active'],
    queryFn: () => api.get('/api/v1/users', { query: { is_active: true, page_size: 100 } }),
    enabled: isAdmin,
  })

  const save = useMutation({
    mutationFn: async (): Promise<Vehicle> => {
      if (mode.kind === 'create') {
        const body: NonNullable<Create> = {
          customer_id: mode.customer.id,
          registration_number: v.registration.trim(),
          category: v.category as VehicleCategory,
        }
        if (v.owner.trim()) body.owner_name = v.owner.trim()
        if (v.chassis.trim()) body.chassis_number = v.chassis.trim()
        if (v.engine.trim()) body.engine_number = v.engine.trim()
        if (v.phone.trim()) body.contact_phone = v.phone.trim()
        if (isAdmin && v.assignedTo) body.assigned_to = Number(v.assignedTo)
        return api.post('/api/v1/vehicles', { body })
      }
      const was = mode.vehicle
      const body: NonNullable<Update> = {}
      if (v.registration.trim() !== was.registration_number) body.registration_number = v.registration.trim()
      if (v.category && v.category !== was.category) body.category = v.category
      if (v.owner.trim() !== (was.owner_name ?? '')) body.owner_name = blankToNull(v.owner)
      if (v.phone.trim() !== (was.contact_phone ?? '')) body.contact_phone = blankToNull(v.phone)
      if (mode.canReveal) {
        if (v.chassis.trim()) body.chassis_number = v.chassis.trim()
        if (v.engine.trim()) body.engine_number = v.engine.trim()
      }
      if (isAdmin) {
        if (v.assignedTo !== String(was.assigned_to?.id ?? '')) body.assigned_to = v.assignedTo ? Number(v.assignedTo) : null
        if (v.active !== was.is_active) body.is_active = v.active
      }
      if (Object.keys(body).length === 0) return was
      return api.patch('/api/v1/vehicles/{vehicle_id}', { params: { vehicle_id: was.id }, body })
    },
    onSuccess: (vehicle) => onSaved(vehicle),
    onError: (err) => {
      if (err instanceof ApiError && err.kind === 'validation') {
        setErrors(err.fieldErrors)
        setFormError(Object.keys(err.fieldErrors).length === 0 ? err.message : '')
      } else if (err instanceof ApiError && err.status === 409) {
        setErrors({ registration_number: err.message })
        setFormError('')
      } else {
        setErrors({})
        setFormError(errorText(err))
      }
    },
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (save.isPending) return
    const local: Record<string, string> = {}
    if (!v.registration.trim()) local.registration_number = 'Enter the registration number.'
    if (!v.category) local.category = 'Choose the vehicle category.'
    setErrors(local)
    setFormError('')
    if (Object.keys(local).length === 0) save.mutate()
  }

  const title = mode.kind === 'create' ? `Add vehicle for ${mode.customer.name}` : `Edit ${mode.vehicle.registration_number}`
  const numberHint = mode.kind === 'create' ? '6 to 25 letters and digits. Stored encrypted; shown masked.' : 'Leave empty to keep the current number. Type a new number to replace it.'
  return (
    <Dialog title={title} onClose={() => !save.isPending && onClose()}>
      <form onSubmit={submit} noValidate>
        <Field label="Registration number" error={errors.registration_number}>
          {(p) => <input {...p} data-autofocus value={v.registration} maxLength={30} autoComplete="off" onChange={(e) => set('registration', e.target.value)} />}
        </Field>
        <Field label="Category" error={errors.category}>
          {(p) => (
            <select {...p} value={v.category} onChange={(e) => set('category', e.target.value as VehicleCategory | '')}>
              <option value="">Choose...</option>
              {CATEGORIES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Owner name (optional)" error={errors.owner_name}>
          {(p) => <input {...p} value={v.owner} maxLength={200} onChange={(e) => set('owner', e.target.value)} />}
        </Field>
        <Field
          label="Mobile number for reminders (optional)"
          hint="Only when it is not the customer's own number. A valid Indian mobile (10 digits, starting 6 to 9) gets a WhatsApp link."
          error={errors.contact_phone}
        >
          {(p) => <input {...p} type="tel" inputMode="tel" autoComplete="off" value={v.phone} onChange={(e) => set('phone', e.target.value)} />}
        </Field>
        {canNumbers && (
          <>
            <Field label="Chassis number (optional)" hint={numberHint} error={errors.chassis_number}>
              {(p) => <input {...p} value={v.chassis} autoComplete="off" maxLength={40} onChange={(e) => set('chassis', e.target.value)} />}
            </Field>
            <Field label="Engine number (optional)" hint={numberHint} error={errors.engine_number}>
              {(p) => <input {...p} value={v.engine} autoComplete="off" maxLength={40} onChange={(e) => set('engine', e.target.value)} />}
            </Field>
          </>
        )}
        {isAdmin && (
          <Field label="Responsible" hint="Gets the expiry reminders and may reveal the full chassis and engine numbers." error={errors.assigned_to}>
            {(p) => (
              <select {...p} value={v.assignedTo} onChange={(e) => set('assignedTo', e.target.value)}>
                <option value="">Nobody</option>
                {(users.data?.items ?? []).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {!isAdmin && mode.kind === 'create' && <p className="hint">You will be responsible for this vehicle.</p>}
        {isAdmin && mode.kind === 'edit' && (
          <div className="field">
            <label className="check">
              <input type="checkbox" checked={v.active} onChange={(e) => set('active', e.target.checked)} />
              Vehicle is active
            </label>
            <span className="hint">Inactive vehicles have no reminders and are left out of lists by default.</span>
          </div>
        )}
        {formError && (
          <div role="alert" className="notice notice-error">
            {formError}
          </div>
        )}
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {save.isPending ? 'Saving...' : mode.kind === 'create' ? 'Add vehicle' : 'Save changes'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  )
}
