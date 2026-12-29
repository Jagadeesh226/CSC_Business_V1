import { useId, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import type { ExpiryType, Vehicle, VehicleCategory } from '../lib/types'
import { isLowConfidence, type ReadResult, type VehicleReadFields } from '../lib/documentRead'
import { dateProblem } from '../lib/dates'
import { todayInIndia } from '../lib/format'
import { isRealDate } from '../lib/people'
import { CATEGORIES, EXPIRY_TYPES, errorText, expiryLabel } from '../lib/vehicles'
import { Dialog } from './Dialog'
import { DateInput } from './DateInput'
import { Field } from './Field'
import { FillFromDocument } from './FillFromDocument'
import { CAPITALS_BOX, capitals } from '../lib/capitals'

/** Vehicles older than this are not registered here (the server's rule too). */
const EARLIEST_REGISTRATION = '1950-01-01'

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
  | { kind: 'create'; customer: { id: number; name: string; /** their own number, from the profile */ phone: string | null }; /** filled in when the number is already known */ registration?: string }
  | { kind: 'edit'; vehicle: Vehicle; /** may change chassis/engine (admin or responsible employee) */ canEditNumbers: boolean }

const plainNumber = (s: string) => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
const blankToNull = (v: string) => (v.trim() === '' ? null : v.trim())
/** The same number however it was typed: "+91 98765 43210" and "9876543210". */
const lastTen = (s: string) => s.replace(/\D/g, '').slice(-10)
const hypothecatedValue = (v: '' | 'yes' | 'no') => (v === '' ? null : v === 'yes')

/**
 * Add a vehicle, or edit one. Chassis and engine numbers are shown in full.
 * The mobile number starts as the customer's own. While it is that one, the vehicle
 * keeps none itself, so a number changed on the profile later is used here too.
 */
export function VehicleFormDialog({
  mode,
  isAdmin,
  meId,
  onClose,
  onSaved,
  allowFill = true,
}: {
  /** False where the document is already known (the reading it is added from): no second upload box. */
  allowFill?: boolean
  mode: VehicleFormMode
  isAdmin: boolean
  meId: number | undefined
  onClose: () => void
  onSaved: (vehicle: Vehicle) => void
}) {
  const editing = mode.kind === 'edit' ? mode.vehicle : null
  const ownPhone = (mode.kind === 'create' ? mode.customer.phone : mode.vehicle.customer.phone)?.trim() ?? ''
  const isOwnPhone = (text: string) => lastTen(ownPhone) !== '' && lastTen(text) === lastTen(ownPhone)
  const initial: Values = {
    registration: editing?.registration_number ?? (mode.kind === 'create' ? (mode.registration ?? '') : ''),
    category: editing?.category ?? '',
    owner: editing?.owner_name ?? '',
    chassis: editing?.chassis_number ?? '',
    engine: editing?.engine_number ?? '',
    phone: editing?.contact_phone ?? ownPhone,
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
  // The attached document could not be used when saving: it expired (404) or was already used (409).
  const [docProblem, setDocProblem] = useState<'expired' | 'used' | null>(null)
  const uid = useId()
  const noteId = (key: string) => `${uid}-note-${key}`
  // Fields and expiry dates that still hold exactly what the last document read gave (a new document may replace them).
  const fromRead = useRef(new Set<string>())
  const expiryFromRead = useRef(new Set<ExpiryType>())
  // The notes shown before a new document was sent: kept for the values it does not replace.
  const pendingChecks = useRef(new Set<string>())
  const forget = (key: string) => {
    fromRead.current.delete(key)
    if (key.startsWith('expiry_')) expiryFromRead.current.delete(key.slice(7) as ExpiryType)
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
  /** Links a control to the notes shown for it, so a screen reader reads them with the field. */
  const describe = <P extends { 'aria-describedby'?: string }>(p: P, ...keys: string[]) => {
    const ids = [p['aria-describedby'], ...keys.filter((k) => checks.has(k) || (k === 'docnum' && numberDiffers)).map(noteId)].filter(Boolean).join(' ')
    return { ...p, 'aria-describedby': ids || undefined }
  }
  const flag = (key: string) =>
    checks.has(key) ? (
      <p id={noteId(key)} className="read-note read-note-check">
        <span aria-hidden="true">⚠ </span>Please check: {FIELD_NAME[key].toLowerCase()} was read from the document but may be wrong.
      </p>
    ) : null
  const numberDiffers = readId !== null && readNumber !== '' && plainNumber(readNumber) !== plainNumber(v.registration)
  /** The document is no longer the one on screen: its values stay as typed, without notes. */
  const detach = () => {
    setReadId(null)
    setReadNumber('')
    setChecks(new Set())
    setKept([])
    setDocProblem(null)
    pendingChecks.current = new Set()
    fromRead.current.clear()
    expiryFromRead.current.clear()
  }

  /** Puts what the document says into the form. A value or date the person typed is never overwritten; what an earlier document gave is replaced when this one gives it too. */
  const applyRead = (read: ReadResult): number => {
    const found = read.vehicleFields ?? {}
    const nextChecks = new Set([...pendingChecks.current].filter((k) => (k.startsWith('expiry_') ? expiryFromRead.current.has(k.slice(7) as ExpiryType) : fromRead.current.has(k))))
    pendingChecks.current = new Set()
    const keptKeys: string[] = []
    const patch: Partial<Values> = {}
    const take = (key: keyof Values, value: string, confidence: number | null) => {
      const current = String(v[key] ?? '').trim()
      if (current !== '' && !fromRead.current.has(key)) {
        if (current.toLowerCase() !== value.toLowerCase()) keptKeys.push(FIELD_NAME[key] ?? key)
        return
      }
      ;(patch as Record<string, string>)[key] = value
      fromRead.current.add(key)
      nextChecks.delete(key)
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
    const dates: Partial<Record<ExpiryType, string>> = { ...expiries }
    for (const [from, type] of READ_EXPIRY) {
      const f = found[from]
      const value = f?.value.trim()
      if (!f || !value || !isRealDate(value)) continue
      const current = (expiries[type] ?? '').trim()
      if (current !== '' && !expiryFromRead.current.has(type)) {
        if (current !== value) keptKeys.push(`${expiryLabel(type)} valid until`)
        continue
      }
      dates[type] = value
      expiryFromRead.current.add(type)
      nextChecks.delete(`expiry_${type}`)
      if (isLowConfidence(f.confidence)) nextChecks.add(`expiry_${type}`)
    }
    setV((prev) => ({ ...prev, ...patch }))
    setExpiries(dates)
    setShowExpiries((prev) => prev || Object.values(dates).some(Boolean))
    setChecks(nextChecks)
    setKept(keptKeys)
    setReadId(read.id)
    setReadNumber(found.registration_number?.value.trim() ?? '')
    return nextChecks.size
  }
  const canNumbers = mode.kind === 'create' || mode.canEditNumbers

  const users = useQuery({
    queryKey: ['users', 'active'],
    queryFn: () => api.get('/api/v1/users', { query: { is_active: true, page_size: 100 } }),
    enabled: isAdmin,
  })

  const save = useMutation({
    mutationFn: async (opts?: { withoutDocument?: boolean }): Promise<Vehicle> => {
      if (mode.kind === 'create') {
        const body: NonNullable<Create> = {
          customer_id: mode.customer.id,
          registration_number: v.registration.trim(),
          category: v.category as VehicleCategory,
        }
        if (v.owner.trim()) body.owner_name = v.owner.trim()
        if (v.chassis.trim()) body.chassis_number = v.chassis.trim()
        if (v.engine.trim()) body.engine_number = v.engine.trim()
        if (v.phone.trim() && !isOwnPhone(v.phone)) body.contact_phone = v.phone.trim()
        if (v.vehicleClass.trim()) body.vehicle_class = v.vehicleClass.trim()
        if (v.fuelType.trim()) body.fuel_type = v.fuelType.trim()
        if (v.registrationDate) body.registration_date = v.registrationDate
        if (v.registeringAuthority.trim()) body.registering_authority = v.registeringAuthority.trim()
        if (v.emissionNorm.trim()) body.emission_norm = v.emissionNorm.trim()
        if (v.hypothecated) body.hypothecated = v.hypothecated === 'yes'
        if (v.vehicleStatus.trim()) body.vehicle_status = v.vehicleStatus.trim()
        if (isAdmin && v.assignedTo) body.assigned_to = Number(v.assignedTo)
        if (readId !== null && !opts?.withoutDocument) body.document_read_id = readId
        const dates = Object.fromEntries(EXPIRY_TYPES.flatMap((t) => (expiries[t] ? [[t, expiries[t]]] : [])))
        if (Object.keys(dates).length > 0) body.expiries = dates
        return api.post('/api/v1/vehicles', { body })
      }
      const was = mode.vehicle
      const body: NonNullable<Update> = {}
      if (v.registration.trim() !== was.registration_number) body.registration_number = v.registration.trim()
      if (v.category && v.category !== was.category) body.category = v.category
      if (v.owner.trim() !== (was.owner_name ?? '')) body.owner_name = blankToNull(v.owner)
      if (v.phone.trim() !== initial.phone) {
        const phone = isOwnPhone(v.phone) ? null : blankToNull(v.phone)
        if (phone !== was.contact_phone) body.contact_phone = phone
      }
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
    onError: (err, opts) => {
      if (err instanceof ApiError && readId !== null && !opts?.withoutDocument && (err.status === 404 || (err.status === 409 && /document read/i.test(err.message)))) {
        // The server's own sentence is for staff who know the system: say what to do next.
        setErrors({})
        setFormError('')
        setDocProblem(err.status === 404 ? 'expired' : 'used')
      } else if (err instanceof ApiError && err.kind === 'validation') {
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
    if (v.registrationDate !== '' && (v.registrationDate < EARLIEST_REGISTRATION || v.registrationDate > todayInIndia())) {
      local.registration_date = 'Check the date: it must be from 1950 to today.'
    }
    if (mode.kind === 'create') {
      for (const t of EXPIRY_TYPES) {
        const wrong = dateProblem(expiries[t] ?? '')
        if (wrong) local[`expiries.${t}`] = wrong
      }
    }
    setErrors(local)
    setFormError('')
    setDocProblem(null)
    if (Object.keys(local).length === 0) save.mutate(undefined)
  }

  const title = mode.kind === 'create' ? `Add vehicle for ${mode.customer.name}` : `Edit ${mode.vehicle.registration_number}`
  const numberHint = '6 to 25 letters and digits.'
  return (
    <Dialog title={title} onClose={onClose} busy={save.isPending}>
      <form onSubmit={submit} noValidate>
        {mode.kind === 'create' && allowFill && (
          <>
            <FillFromDocument
              mode="vehicle"
              onStart={() => {
                // The previous document (if any) is no longer the one on screen; its notes come back for the values the new one leaves.
                pendingChecks.current = new Set(checks)
                setReadId(null)
                setReadNumber('')
                setChecks(new Set())
                setKept([])
                setDocProblem(null)
              }}
              onBusyChange={setDocBusy}
              onRead={applyRead}
              onDiscard={detach}
            />
            {kept.length > 0 && (
              <p role="status" className="hint">
                Left as you typed it: {kept.join(', ')}.
              </p>
            )}
          </>
        )}
        <Field label="Registration number" error={errors.registration_number}>
          {(p) => <input {...describe(p, 'registration', 'docnum')} data-autofocus value={v.registration} maxLength={30} autoComplete="off" {...CAPITALS_BOX} onChange={(e) => set('registration', capitals(e))} />}
        </Field>
        {flag('registration')}
        {numberDiffers && (
          <p id={noteId('docnum')} className="read-note read-note-check">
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
          {(p) => <input {...describe(p, 'owner')} value={v.owner} maxLength={200} onChange={(e) => set('owner', e.target.value)} />}
        </Field>
        {flag('owner')}
        <Field
          label="Mobile number for reminders (optional)"
          hint={
            isOwnPhone(v.phone)
              ? 'From the customer\u2019s profile. Change it only if reminders should go to another number.'
              : `${ownPhone ? 'Empty: reminders go to the customer\u2019s own number.' : 'The customer\u2019s profile has no number.'} A valid Indian mobile (10 digits, starting 6 to 9) gets a WhatsApp link.`
          }
          error={errors.contact_phone}
        >
          {(p) => <input {...p} type="tel" inputMode="tel" autoComplete="off" value={v.phone} onChange={(e) => set('phone', e.target.value)} />}
        </Field>
        <Field label="Vehicle class (optional)" error={errors.vehicle_class}>
          {(p) => <input {...describe(p, 'vehicleClass')} value={v.vehicleClass} maxLength={100} autoComplete="off" onChange={(e) => set('vehicleClass', e.target.value)} />}
        </Field>
        {flag('vehicleClass')}
        <Field label="Fuel type (optional)" error={errors.fuel_type}>
          {(p) => <input {...describe(p, 'fuelType')} value={v.fuelType} maxLength={50} autoComplete="off" onChange={(e) => set('fuelType', e.target.value)} />}
        </Field>
        {flag('fuelType')}
        <Field label="Registration date (optional)" error={errors.registration_date}>
          {(p) => <DateInput {...describe(p, 'registrationDate')} min={EARLIEST_REGISTRATION} max={todayInIndia()} value={v.registrationDate} onChange={(date) => set('registrationDate', date)} />}
        </Field>
        {flag('registrationDate')}
        <Field label="Registering authority (optional)" error={errors.registering_authority}>
          {(p) => <input {...describe(p, 'registeringAuthority')} value={v.registeringAuthority} maxLength={150} autoComplete="off" onChange={(e) => set('registeringAuthority', e.target.value)} />}
        </Field>
        {flag('registeringAuthority')}
        <Field label="Emission norm (optional)" error={errors.emission_norm}>
          {(p) => <input {...describe(p, 'emissionNorm')} value={v.emissionNorm} maxLength={50} autoComplete="off" onChange={(e) => set('emissionNorm', e.target.value)} />}
        </Field>
        {flag('emissionNorm')}
        <Field label="Hypothecated (optional)" error={errors.hypothecated}>
          {(p) => (
            <select {...describe(p, 'hypothecated')} value={v.hypothecated} onChange={(e) => set('hypothecated', e.target.value as '' | 'yes' | 'no')}>
              <option value="">Not known</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          )}
        </Field>
        {flag('hypothecated')}
        <Field label="Vehicle status (optional)" error={errors.vehicle_status}>
          {(p) => <input {...describe(p, 'vehicleStatus')} value={v.vehicleStatus} maxLength={50} autoComplete="off" onChange={(e) => set('vehicleStatus', e.target.value)} />}
        </Field>
        {flag('vehicleStatus')}
        {canNumbers && (
          <>
            <Field label="Chassis number (optional)" hint={numberHint} error={errors.chassis_number}>
              {(p) => <input {...describe(p, 'chassis')} value={v.chassis} autoComplete="off" maxLength={40} {...CAPITALS_BOX} onChange={(e) => set('chassis', capitals(e))} />}
            </Field>
        {flag('chassis')}
            <Field label="Engine number (optional)" hint={numberHint} error={errors.engine_number}>
              {(p) => <input {...describe(p, 'engine')} value={v.engine} autoComplete="off" maxLength={40} {...CAPITALS_BOX} onChange={(e) => set('engine', capitals(e))} />}
            </Field>
        {flag('engine')}
          </>
        )}
        {mode.kind === 'create' && showExpiries && (
          <fieldset className="apply-box">
            <legend>Expiry dates</legend>
            <p className="hint">
              {readId !== null
                ? 'Read from the document. Change or clear a date if it is wrong; a cleared date is not saved.'
                : 'These dates are saved as typed by staff, with no document. Change or clear a date if it is wrong; a cleared date is not saved.'}
            </p>
            {EXPIRY_TYPES.filter((t) => expiries[t] !== undefined).map((t) => (
              <div key={t}>
                <Field label={`${expiryLabel(t)} valid until`} error={errors[`expiries.${t}`]}>
                  {(p) => (
                    <DateInput
                      {...describe(p, `expiry_${t}`)}
                      value={expiries[t] ?? ''}
                      onChange={(date) => {
                        forget(`expiry_${t}`)
                        setExpiries((prev) => ({ ...prev, [t]: date }))
                      }}
                    />
                  )}
                </Field>
                {checks.has(`expiry_${t}`) && (
                  <p id={noteId(`expiry_${t}`)} className="read-note read-note-check">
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
        {docProblem && (
          <div role="alert" className="notice notice-warning">
            <p>
              {docProblem === 'expired'
                ? 'This document can no longer be used. Upload it again or save without it.'
                : 'This document was already used, so the vehicle may already be saved. Look for it in the vehicles list before saving again, or save without the document.'}
            </p>
            <div className="actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={save.isPending}
                onClick={() => {
                  detach()
                  save.mutate({ withoutDocument: true })
                }}
              >
                {save.isPending ? 'Saving...' : 'Save without the document'}
              </button>
            </div>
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
