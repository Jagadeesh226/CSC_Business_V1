import { useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import type { ExpiryType, Vehicle, VehicleCategory } from '../lib/types'
import { isLowConfidence, type ReadResult, type VehicleReadFields } from '../lib/documentRead'
import { isRealDate } from '../lib/people'
import { CATEGORIES, EXPIRY_TYPES, errorText, expiryLabel } from '../lib/vehicles'
import { Dialog } from './Dialog'
import { Field } from './Field'
import { FillFromDocument } from './FillFromDocument'

type Create = NonNullable<Parameters<typeof api.post<'/api/v1/vehicles'>>[1]>['body']
type Update = NonNullable<Parameters<typeof api.patch<'/api/v1/vehicles/{vehicle_id}'>>[1]>['body']

interface Values {
  registration: string
  category: VehicleCategory | ''
  owner: string
  chassis: string
  engine: string
  phone: string
  vehicleClass: string
  fuelType: string
  registrationDate: string
  registeringAuthority: string
  emissionNorm: string
  hypothecated: '' | 'yes' | 'no'
  vehicleStatus: string
  assignedTo: string
  active: boolean
}

type TextKey = Exclude<keyof Values, 'category' | 'hypothecated' | 'assignedTo' | 'active'>
/** What a vehicle document can give for the form's text fields. */
const READ_TEXT: [keyof VehicleReadFields, TextKey][] = [
  ['registration_number', 'registration'],
  ['owner_name', 'owner'],
  ['chassis_number', 'chassis'],
  ['engine_number', 'engine'],
  ['vehicle_class', 'vehicleClass'],
  ['fuel_type', 'fuelType'],
  ['registration_date', 'registrationDate'],
  ['registering_authority', 'registeringAuthority'],
  ['emission_norm', 'emissionNorm'],
  ['vehicle_status', 'vehicleStatus'],
]
const READ_EXPIRY: [keyof VehicleReadFields, ExpiryType][] = [
  ['fitness_valid_until', 'fitness'],
  ['tax_valid_until', 'tax'],
  ['insurance_valid_until', 'insurance'],
  ['pucc_valid_until', 'pucc'],
  ['permit_valid_until', 'permit'],
  ['national_permit_valid_until', 'national_permit'],
]
const FIELD_NAME: Record<string, string> = {
  registration: 'Registration number',
  owner: 'Owner name',
  chassis: 'Chassis number',
  engine: 'Engine number',
  vehicleClass: 'Vehicle class',
  fuelType: 'Fuel type',
  registrationDate: 'Registration date',
  registeringAuthority: 'Registering authority',
  emissionNorm: 'Emission norm',
  hypothecated: 'Hypothecated',
  vehicleStatus: 'Vehicle status',
}

export type VehicleFormMode =
  | { kind: 'create'; customer: { id: number; name: string }; /** filled in when the number is already known */ registration?: string }
  | { kind: 'edit'; vehicle: Vehicle; /** may change chassis/engine (admin or responsible employee) */ canEditNumbers: boolean }

const plainNumber = (s: string) => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
const blankToNull = (v: string) => (v.trim() === '' ? null : v.trim())
const hypothecatedValue = (v: '' | 'yes' | 'no') => (v === '' ? null : v === 'yes')

/**
 * Add a vehicle, or edit one. Chassis and engine numbers are shown in full.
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
    registration: editing?.registration_number ?? (mode.kind === 'create' ? (mode.registration ?? '') : ''),
    category: editing?.category ?? '',
    owner: editing?.owner_name ?? '',
    chassis: editing?.chassis_number ?? '',
    engine: editing?.engine_number ?? '',
    phone: editing?.contact_phone ?? '',
    vehicleClass: editing?.vehicle_class ?? '',
    fuelType: editing?.fuel_type ?? '',
    registrationDate: editing?.registration_date ?? '',
    registeringAuthority: editing?.registering_authority ?? '',
    emissionNorm: editing?.emission_norm ?? '',
    hypothecated: editing?.hypothecated == null ? '' : editing.hypothecated ? 'yes' : 'no',
    vehicleStatus: editing?.vehicle_status ?? '',
    assignedTo: editing ? String(editing.assigned_to?.id ?? '') : meId ? String(meId) : '',
    active: editing?.is_active ?? true,
  }
  const [v, setV] = useState<Values>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  // A vehicle document (create only): its id, the expiry dates it gave, and which values still need checking.
  const [readId, setReadId] = useState<number | null>(null)
  // The registration number the document gave (to tell the person when they typed another).
  const [readNumber, setReadNumber] = useState('')
  const [expiries, setExpiries] = useState<Partial<Record<ExpiryType, string>>>({})
  const [showExpiries, setShowExpiries] = useState(false)
  const [checks, setChecks] = useState<Set<string>>(new Set())
  const [kept, setKept] = useState<string[]>([])
  const [docBusy, setDocBusy] = useState(false)
  // Fields that still hold exactly what the last document read gave (a new document may replace them).
  const fromRead = useRef(new Set<string>())
  const forget = (key: string) => {
    fromRead.current.delete(key)
    setChecks((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }
  const set = <K extends keyof Values>(k: K, value: Values[K]) => {
    forget(k)
    setV((prev) => ({ ...prev, [k]: value }))
  }
  const flag = (key: string) =>
    checks.has(key) ? (
      <p className="read-note read-note-check">
        <span aria-hidden="true">⚠ </span>Please check: {FIELD_NAME[key].toLowerCase()} was read from the document but may be wrong.
      </p>
    ) : null

  /** Puts what the document says into the form. A value the person typed is never overwritten. */
  const applyRead = (read: ReadResult) => {
    const found = read.vehicleFields ?? {}
    const nextChecks = new Set<string>()
    const keptKeys: string[] = []
    const patch: Partial<Values> = {}
    const take = (key: keyof Values, value: string, confidence: number | null) => {
      const current = String(v[key] ?? '').trim()
      if (current !== '' && !fromRead.current.has(key)) {
        if (current.toLowerCase() !== value.toLowerCase()) keptKeys.push(key)
        return
      }
      ;(patch as Record<string, string>)[key] = value
      fromRead.current.add(key)
      if (isLowConfidence(confidence)) nextChecks.add(key)
    }
    for (const [from, key] of READ_TEXT) {
      const f = found[from]
      const value = f?.value.trim()
      if (!f || !value) continue
      if (key === 'registrationDate' && !isRealDate(value)) continue
      take(key, value, f.confidence)
    }
    const hyp = found.hypothecated?.value.trim().toLowerCase()
    if (found.hypothecated && (hyp === 'yes' || hyp === 'no')) take('hypothecated', hyp, found.hypothecated.confidence)
    const dates: Partial<Record<ExpiryType, string>> = {}
    for (const [from, type] of READ_EXPIRY) {
      const f = found[from]
      const value = f?.value.trim()
      if (!f || !value || !isRealDate(value)) continue
      dates[type] = value
      if (isLowConfidence(f.confidence)) nextChecks.add(`expiry_${type}`)
    }
    setV((prev) => ({ ...prev, ...patch }))
    setExpiries(dates)
    setShowExpiries(Object.keys(dates).length > 0)
    setChecks(nextChecks)
    setKept(keptKeys.map((k) => FIELD_NAME[k] ?? k))
    setReadId(read.id)
    setReadNumber(found.registration_number?.value.trim() ?? '')
  }
  const canNumbers = mode.kind === 'create' || mode.canEditNumbers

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
        if (v.vehicleClass.trim()) body.vehicle_class = v.vehicleClass.trim()
        if (v.fuelType.trim()) body.fuel_type = v.fuelType.trim()
        if (v.registrationDate) body.registration_date = v.registrationDate
        if (v.registeringAuthority.trim()) body.registering_authority = v.registeringAuthority.trim()
        if (v.emissionNorm.trim()) body.emission_norm = v.emissionNorm.trim()
        if (v.hypothecated) body.hypothecated = v.hypothecated === 'yes'
        if (v.vehicleStatus.trim()) body.vehicle_status = v.vehicleStatus.trim()
        if (isAdmin && v.assignedTo) body.assigned_to = Number(v.assignedTo)
        if (readId !== null) body.document_read_id = readId
        const dates = Object.fromEntries(EXPIRY_TYPES.flatMap((t) => (expiries[t] ? [[t, expiries[t]]] : [])))
        if (Object.keys(dates).length > 0) body.expiries = dates
        return api.post('/api/v1/vehicles', { body })
      }
      const was = mode.vehicle
      const body: NonNullable<Update> = {}
      if (v.registration.trim() !== was.registration_number) body.registration_number = v.registration.trim()
      if (v.category && v.category !== was.category) body.category = v.category
      if (v.owner.trim() !== (was.owner_name ?? '')) body.owner_name = blankToNull(v.owner)
      if (v.phone.trim() !== (was.contact_phone ?? '')) body.contact_phone = blankToNull(v.phone)
      if (v.vehicleClass.trim() !== (was.vehicle_class ?? '')) body.vehicle_class = blankToNull(v.vehicleClass)
      if (v.fuelType.trim() !== (was.fuel_type ?? '')) body.fuel_type = blankToNull(v.fuelType)
      if (v.registrationDate !== (was.registration_date ?? '')) body.registration_date = v.registrationDate || null
      if (v.registeringAuthority.trim() !== (was.registering_authority ?? '')) body.registering_authority = blankToNull(v.registeringAuthority)
      if (v.emissionNorm.trim() !== (was.emission_norm ?? '')) body.emission_norm = blankToNull(v.emissionNorm)
      if (v.hypothecated !== initial.hypothecated) body.hypothecated = hypothecatedValue(v.hypothecated)
      if (v.vehicleStatus.trim() !== (was.vehicle_status ?? '')) body.vehicle_status = blankToNull(v.vehicleStatus)
      if (mode.canEditNumbers) {
        if (v.chassis.trim() && v.chassis.trim() !== (was.chassis_number ?? '')) body.chassis_number = v.chassis.trim()
        if (v.engine.trim() && v.engine.trim() !== (was.engine_number ?? '')) body.engine_number = v.engine.trim()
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
      } else if (err instanceof ApiError && err.status === 409 && readId === null) {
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
  const numberHint = '6 to 25 letters and digits.'
  return (
    <Dialog title={title} onClose={() => !save.isPending && onClose()}>
      <form onSubmit={submit} noValidate>
        {mode.kind === 'create' && (
          <>
            <FillFromDocument
              mode="vehicle"
              onStart={() => {
                // The previous document (if any) is no longer the one on screen.
                setReadId(null)
                setKept([])
              }}
              onBusyChange={setDocBusy}
              onRead={applyRead}
              onDiscard={() => {
                setReadId(null)
                setReadNumber('')
                setChecks(new Set())
                setKept([])
              }}
            />
            {kept.length > 0 && (
              <p role="status" className="hint">
                Left as you typed it: {kept.join(', ')}.
              </p>
            )}
          </>
        )}
        <Field label="Registration number" error={errors.registration_number}>
          {(p) => <input {...p} data-autofocus value={v.registration} maxLength={30} autoComplete="off" onChange={(e) => set('registration', e.target.value)} />}
        </Field>
        {flag('registration')}
        {readId !== null && readNumber !== '' && plainNumber(readNumber) !== plainNumber(v.registration) && (
          <p className="read-note read-note-check">
            <span aria-hidden="true">⚠ </span>The document says {readNumber}
          </p>
        )}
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
        {flag('owner')}
        <Field
          label="Mobile number for reminders (optional)"
          hint="Only when it is not the customer's own number. A valid Indian mobile (10 digits, starting 6 to 9) gets a WhatsApp link."
          error={errors.contact_phone}
        >
          {(p) => <input {...p} type="tel" inputMode="tel" autoComplete="off" value={v.phone} onChange={(e) => set('phone', e.target.value)} />}
        </Field>
        <Field label="Vehicle class (optional)" error={errors.vehicle_class}>
          {(p) => <input {...p} value={v.vehicleClass} maxLength={100} autoComplete="off" onChange={(e) => set('vehicleClass', e.target.value)} />}
        </Field>
        {flag('vehicleClass')}
        <Field label="Fuel type (optional)" error={errors.fuel_type}>
          {(p) => <input {...p} value={v.fuelType} maxLength={50} autoComplete="off" onChange={(e) => set('fuelType', e.target.value)} />}
        </Field>
        {flag('fuelType')}
        <Field label="Registration date (optional)" error={errors.registration_date}>
          {(p) => <input {...p} type="date" value={v.registrationDate} onChange={(e) => set('registrationDate', e.target.value)} />}
        </Field>
        {flag('registrationDate')}
        <Field label="Registering authority (optional)" error={errors.registering_authority}>
          {(p) => <input {...p} value={v.registeringAuthority} maxLength={150} autoComplete="off" onChange={(e) => set('registeringAuthority', e.target.value)} />}
        </Field>
        {flag('registeringAuthority')}
        <Field label="Emission norm (optional)" error={errors.emission_norm}>
          {(p) => <input {...p} value={v.emissionNorm} maxLength={50} autoComplete="off" onChange={(e) => set('emissionNorm', e.target.value)} />}
        </Field>
        {flag('emissionNorm')}
        <Field label="Hypothecated (optional)" error={errors.hypothecated}>
          {(p) => (
            <select {...p} value={v.hypothecated} onChange={(e) => set('hypothecated', e.target.value as '' | 'yes' | 'no')}>
              <option value="">Not known</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          )}
        </Field>
        {flag('hypothecated')}
        <Field label="Vehicle status (optional)" error={errors.vehicle_status}>
          {(p) => <input {...p} value={v.vehicleStatus} maxLength={50} autoComplete="off" onChange={(e) => set('vehicleStatus', e.target.value)} />}
        </Field>
        {flag('vehicleStatus')}
        {canNumbers && (
          <>
            <Field label="Chassis number (optional)" hint={numberHint} error={errors.chassis_number}>
              {(p) => <input {...p} value={v.chassis} autoComplete="off" maxLength={40} onChange={(e) => set('chassis', e.target.value)} />}
            </Field>
        {flag('chassis')}
            <Field label="Engine number (optional)" hint={numberHint} error={errors.engine_number}>
              {(p) => <input {...p} value={v.engine} autoComplete="off" maxLength={40} onChange={(e) => set('engine', e.target.value)} />}
            </Field>
        {flag('engine')}
          </>
        )}
        {mode.kind === 'create' && showExpiries && (
          <fieldset className="apply-box">
            <legend>Expiry dates</legend>
            <p className="hint">Read from the document. Change or clear a date if it is wrong; a cleared date is not saved.</p>
            {EXPIRY_TYPES.filter((t) => expiries[t] !== undefined).map((t) => (
              <div key={t}>
                <Field label={`${expiryLabel(t)} valid until`} error={errors[`expiries.${t}`]}>
                  {(p) => (
                    <input
                      {...p}
                      type="date"
                      value={expiries[t] ?? ''}
                      onChange={(e) => {
                        forget(`expiry_${t}`)
                        setExpiries((prev) => ({ ...prev, [t]: e.target.value }))
                      }}
                    />
                  )}
                </Field>
                {checks.has(`expiry_${t}`) && (
                  <p className="read-note read-note-check">
                    <span aria-hidden="true">⚠ </span>Please check: {expiryLabel(t).toLowerCase()} date was read from the document but may be wrong.
                  </p>
                )}
              </div>
            ))}
          </fieldset>
        )}
        {isAdmin && (
          <Field label="Responsible" hint="Gets the expiry reminders and may change the chassis and engine numbers." error={errors.assigned_to}>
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
          <button type="submit" className="btn btn-primary" disabled={save.isPending || docBusy}>
            {save.isPending ? 'Saving...' : mode.kind === 'create' ? 'Add vehicle' : 'Save changes'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
          {docBusy && <span className="hint">Wait for the document to finish reading.</span>}
        </div>
      </form>
    </Dialog>
  )
}
