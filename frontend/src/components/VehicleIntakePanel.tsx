import { useId, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { invalidateDocument } from '../lib/documents'
import { formatDate } from '../lib/format'
import type { DocumentDetail, IntakeField, IntakeRead } from '../lib/types'
import { documentNumberWarning, expiryLabel, readingKindLabel } from '../lib/vehicles'
import { useMe } from '../auth/useAuth'
import { ErrorNotice, Loading } from './Status'
import { VehicleFormDialog } from './VehicleFormDialog'
import { TableWrap } from './TableWrap'
import { CAPITALS_BOX, capitals, fieldBox, fieldText } from '../lib/capitals'

/** The expiry dates a status screenshot can carry, in the order they are shown. */
const EXPIRY_KEYS: [IntakeField, string][] = [
  ['fitness_valid_until', expiryLabel('fitness')],
  ['tax_valid_until', expiryLabel('tax')],
  ['insurance_valid_until', expiryLabel('insurance')],
  ['pucc_valid_until', expiryLabel('pucc')],
  ['permit_valid_until', expiryLabel('permit')],
  ['national_permit_valid_until', expiryLabel('national_permit')],
]
const DETAIL_KEYS: [IntakeField, string][] = [
  ['vehicle_class', 'Vehicle class'],
  ['fuel_type', 'Fuel type'],
  ['emission_norm', 'Emission norm'],
  ['registering_authority', 'Registering authority'],
  ['hypothecated', 'Hypothecated'],
  ['vehicle_status', 'Vehicle status'],
  ['registration_date', 'Registration date'],
]
const FIELD_LABEL: Record<string, string> = {
  registration_number: 'Registration number',
  owner_name: 'Owner name',
  chassis_number: 'Chassis number',
  engine_number: 'Engine number',
  ...Object.fromEntries(DETAIL_KEYS),
  ...Object.fromEntries(EXPIRY_KEYS.map(([k, l]) => [k, `${l} valid until`])),
}
const RC_FIELD_KEYS: IntakeField[] = ['registration_number', 'owner_name', 'chassis_number', 'engine_number', ...DETAIL_KEYS.map(([k]) => k)]
const isRcField = (k: string): k is IntakeField => (RC_FIELD_KEYS as string[]).includes(k)
const labelOf = (key: string) => FIELD_LABEL[key] ?? key

/** A value as a person reads it: dates as day-month-year, true/false as Yes/No. */
function shownValue(v: string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '-'
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return formatDate(v)
  if (v === 'yes' || v === 'true') return 'Yes'
  if (v === 'no' || v === 'false') return 'No'
  return v
}

const REASON_TEXT: Record<string, string> = {
  missing: 'Not found on the document.',
  low_confidence: 'OCR was unsure about this value.',
  invalid: 'This does not look like a valid value.',
  unusual_length: 'This has an unusual length.',
}

const STATUS_TEXT: Record<string, string> = {
  applied: 'The vehicle details were saved from this document.',
  no_changes: 'The document matches the vehicle already on file. Nothing changed.',
  needs_check: 'Some vehicle details could not be read with confidence. A person needs to check them.',
  conflict: "This registration belongs to another customer's vehicle. An admin can move the vehicle to this customer first.",
  resolved: 'A person checked these vehicle details.',
}
const screenshotStatusText = (noun: string): Record<string, string> => ({
  applied: `The dates and details were saved from the ${noun}.`,
  no_changes: `The ${noun} matches what is already saved. Nothing changed.`,
  needs_check: 'Tick the values that are right, then press Save selected.',
  conflict: "This registration belongs to another customer's vehicle. An admin can move the vehicle to this customer first.",
  resolved: 'These details were checked and saved.',
  mismatch: `This ${noun} is for a different vehicle.`,
})

const PROPOSAL_KINDS = new Set<string>(['vehicle_status_screenshot', 'insurance', 'puc', 'permit', 'fitness', 'tax_receipt'])
const nounOf = (kind: string) => (kind === 'vehicle_status_screenshot' ? 'screenshot' : 'document')

/** What OCR read for the vehicle on a registration certificate or a status screenshot, and what still needs a person. */
const NOT_ADDED = /^No vehicle with the number/
const NUMBER_IN_MESSAGE = /\(([^)]+)\)/

/** The mismatch said the vehicle has not been added: one button adds it, then the reading is read again. */
function AddMissingVehicle({ doc, message }: { doc: DocumentDetail; message: string }) {
  const me = useMe()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [warning, setWarning] = useState('')
  const customer = useQuery({
    queryKey: ['customer', doc.customer_id],
    queryFn: () => api.get('/api/v1/customers/{customer_id}', { params: { customer_id: doc.customer_id } }),
    enabled: open,
  })
  return (
    <>
      <p>
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
          Add vehicle
        </button>
      </p>
      {warning && (
        <div role="alert" className="notice notice-warning">
          {warning}
        </div>
      )}
      {open && customer.isError && <ErrorNotice error={customer.error} onRetry={() => void customer.refetch()} />}
      {open && customer.data && (
        <VehicleFormDialog
          allowFill={false}
          mode={{ kind: 'create', customer: { id: customer.data.id, name: customer.data.name, phone: customer.data.phone }, registration: NUMBER_IN_MESSAGE.exec(message)?.[1] }}
          isAdmin={me.data?.role === 'admin'}
          meId={me.data?.id}
          onClose={() => setOpen(false)}
          onSaved={(v) => {
            setOpen(false)
            setWarning(documentNumberWarning(v) ?? '')
            // Reading the reading again matches it to the new vehicle.
            void qc.invalidateQueries({ queryKey: ['document', doc.id] })
            void qc.invalidateQueries({ queryKey: ['vehicles'] })
            void qc.invalidateQueries({ queryKey: ['review-queue'] })
            void qc.invalidateQueries({ queryKey: ['work-queue'] })
          }}
        />
      )}
    </>
  )
}

export function VehicleIntakePanel({ doc, enabled, vehicleId }: { doc: DocumentDetail; enabled: boolean; /** the vehicle page this is shown on, if any */ vehicleId?: number }) {
  const [reloaded, setReloaded] = useState('')
  const intake = useQuery({
    queryKey: ['document', doc.id, 'intake'],
    queryFn: async (): Promise<IntakeRead | null> => {
      try {
        return await api.get('/api/v1/documents/{document_id}/vehicle-intake', { params: { document_id: doc.id } })
      } catch (err) {
        // Documents that are not registration certificates or status screenshots have no reading.
        if (err instanceof ApiError && err.status === 404) return null
        throw err
      }
    },
    enabled,
    retry: false,
  })

  if (!enabled) return null
  if (intake.isPending) return <Loading label="Loading vehicle details..." />
  if (intake.isError) return <ErrorNotice error={intake.error} onRetry={() => void intake.refetch()} />
  if (!intake.data) return null

  const shown = intake.data
  // Everything but a registration certificate is a document that proposes dates and details to tick.
  const screenshot = PROPOSAL_KINDS.has(shown.kind)
  const noun = nounOf(shown.kind)
  // A rejected or archived document must not change the vehicle.
  const unusable = !!doc.archived_at || doc.status === 'rejected'
  const canResolve = !doc.archived_at && (doc.status === 'needs_review' || doc.status === 'verified')
  // A status screenshot needs no check, so its document stays "uploaded": only its reading decides.
  const canSaveScreenshot = !doc.archived_at && doc.status !== 'rejected' && shown.status === 'needs_check'
  const statusText = unusable
    ? `This document was ${doc.archived_at ? 'archived' : 'rejected'}, so its vehicle details are not used.`
    : ((screenshot ? screenshotStatusText(noun) : STATUS_TEXT)[shown.status] ?? shown.status)
  const mismatch = shown.status === 'mismatch'
  return (
    <section className="section" aria-labelledby={`intake-${doc.id}`}>
      <h2 id={`intake-${doc.id}`}>{screenshot ? (noun === 'screenshot' ? 'Read from the status screenshot' : `Read from the document (${readingKindLabel(shown.kind)})`) : 'Vehicle from this document'}</h2>
      {reloaded && !mismatch && (
        <p role="status" className="notice">
          {reloaded}
        </p>
      )}
      {mismatch ? (
        <>
          <div role="alert" className="notice notice-error">
            <strong>{shown.message || `This ${noun} is for a different vehicle. Upload the right ${noun}.`}</strong>
          </div>
          {screenshot && !unusable && NOT_ADDED.test(shown.message ?? '') && <AddMissingVehicle doc={doc} message={shown.message ?? ''} />}
        </>
      ) : (
        <p role="status">{statusText}</p>
      )}
      {shown.vehicle && !mismatch && (!screenshot || vehicleId === undefined) && (
        <p>
          Vehicle: <Link to={`/vehicles/${shown.vehicle.id}`}>{shown.vehicle.registration_number}</Link>
        </p>
      )}
      {screenshot && !mismatch && (shown.pending_changes.length > 0 || shown.check_fields.length > 0) && !unusable && (
        <ScreenshotReview key={`${shown.document_version}-${shown.status}`} doc={doc} intake={shown} canSave={canSaveScreenshot} vehicleId={vehicleId} onReloaded={setReloaded} />
      )}
      {!screenshot && (shown.status === 'needs_check' || shown.status === 'conflict') && canResolve && (
        <IntakeResolveForm key={shown.document_version} doc={doc} intake={shown} onReloaded={setReloaded} />
      )}
    </section>
  )
}

function useResolve(doc: DocumentDetail, intake: IntakeRead, onReloaded: (message: string) => void, body: () => { values: Record<string, string | null>; accept_changes: boolean; accept_fields?: IntakeField[] }) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post('/api/v1/documents/{document_id}/vehicle-intake/resolve', {
        params: { document_id: doc.id },
        body: { ...body(), document_version: intake.document_version },
      }),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        // The reading changed under the person: show the server's words, then the new offer.
        onReloaded(err.message)
        void qc.invalidateQueries({ queryKey: ['document', doc.id] })
      }
    },
    onSuccess: async (res) => {
      qc.setQueryData(['document', doc.id, 'intake'], res)
      await Promise.all([
        invalidateDocument(qc, doc),
        qc.invalidateQueries({ queryKey: ['vehicles'] }),
        qc.invalidateQueries({ queryKey: ['vehicle'] }),
        qc.invalidateQueries({ queryKey: ['vehicle-expiries'] }),
        qc.invalidateQueries({ queryKey: ['reminders'] }),
        qc.invalidateQueries({ queryKey: ['review-queue'] }),
      ])
    },
  })
}

function ResolveError({ error }: { error: unknown }) {
  // A 409 is shown once, above the reading, together with the reloaded values.
  if (error instanceof ApiError && error.status === 409) return null
  return (
    <div role="alert" className="notice notice-error">
      {error instanceof ApiError ? (error.kind === 'forbidden' && error.detail ? error.detail : error.message) : 'Something went wrong. Please try again.'}
    </div>
  )
}

const HYPOTHECATED_CHOICES: [string, string][] = [['', 'Not known'], ['yes', 'Yes'], ['no', 'No']]
const toForm = (key: string, value: string | null) => (key === 'hypothecated' ? (value === 'true' ? 'yes' : value === 'false' ? 'no' : (value ?? '')) : (value ?? ''))

/** The values read from a status screenshot: expiry dates and details, each with a tick box. */
function ScreenshotReview({ doc, intake, canSave, vehicleId, onReloaded }: { doc: DocumentDetail; intake: IntakeRead; canSave: boolean; vehicleId?: number; onReloaded: (m: string) => void }) {
  const id = useId()
  const noun = nounOf(intake.kind)
  const changes = new Map(intake.pending_changes.map((p) => [p.key, p]))
  const doubtful = new Map(intake.check_fields.filter((c) => c.key !== 'registration_number').map((c) => [c.key, c]))
  const numberCheck = intake.check_fields.find((c) => c.key === 'registration_number')
  const [checked, setChecked] = useState<Set<string>>(() => new Set([...intake.pending_changes.map((p) => p.key), ...intake.check_fields.filter((c) => c.key !== 'registration_number' && c.read_value).map((c) => c.key)]))
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(intake.check_fields.map((c) => [c.key, toForm(c.key, c.read_value)])))
  const [numberError, setNumberError] = useState('')
  const otherVehicle = !!intake.vehicle && vehicleId !== undefined && intake.vehicle.id !== vehicleId
  const save = useResolve(doc, intake, onReloaded, () => {
    const values: Record<string, string | null> = {}
    const accept: IntakeField[] = intake.pending_changes.filter((p) => checked.has(p.key)).map((p) => p.key as IntakeField)
    if (numberCheck) values.registration_number = typed.registration_number.trim()
    for (const key of doubtful.keys()) {
      const value = (typed[key] ?? '').trim()
      if (checked.has(key) && value) {
        values[key] = value
        accept.push(key as IntakeField)
      }
    }
    return { values, accept_changes: false, accept_fields: accept }
  })
  const toggle = (key: string, on: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  const anything = [...checked].some((k) => changes.has(k) || (doubtful.has(k) && (typed[k] ?? '').trim() !== ''))
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (save.isPending) return
    if (numberCheck && !typed.registration_number.trim()) {
      setNumberError(`Type the vehicle number shown on the ${noun}.`)
      return
    }
    setNumberError('')
    if (anything || numberCheck) save.mutate()
  }

  const vehicleLine = intake.vehicle ? (
    <p>
      {otherVehicle ? `This ${noun} is for ` : `${noun === 'screenshot' ? 'Screenshot' : 'Document'} is for vehicle `}
      <Link to={`/vehicles/${intake.vehicle.id}`}>{intake.vehicle.registration_number}</Link>.
    </p>
  ) : null
  if (otherVehicle) {
    return (
      <div role="alert" className="notice notice-error">
        <p>
          <strong>
            This {noun} is for <Link to={`/vehicles/${intake.vehicle!.id}`}>{intake.vehicle!.registration_number}</Link>.
          </strong>{' '}
          It cannot be saved on this vehicle. Open that vehicle to save it, or upload the right {noun}.
        </p>
      </div>
    )
  }

  const groups: [string, [IntakeField, string][]][] = [
    ['Expiry dates', EXPIRY_KEYS.map(([k, l]) => [k, l])],
    ['Details', DETAIL_KEYS],
  ]
  return (
    <form onSubmit={onSubmit} noValidate aria-label={`Values read from the ${noun}`}>
      {vehicleLine}
      {numberCheck && canSave && (
        <div className="field field-flagged">
          <label htmlFor={`${id}-number`}>Vehicle number on the {noun}</label>
          <input
            id={`${id}-number`}
            type="text"
            required
            maxLength={30}
            autoComplete="off"
            value={typed.registration_number}
            aria-invalid={numberError ? true : undefined}
            aria-describedby={`${id}-number-hint`}
            {...CAPITALS_BOX}
            onChange={(e) => {
              const number = capitals(e)
              setTyped((prev) => ({ ...prev, registration_number: number }))
            }}
          />
          <span id={`${id}-number-hint`} className="flag-text">
            <span aria-hidden="true">⚠ </span>
            <strong>Please check</strong>: the number could not be read with confidence. Type it as shown on the {noun}.
          </span>
          {numberError && (
            <span role="alert" className="field-error">
              {numberError}
            </span>
          )}
        </div>
      )}
      {groups.map(([title, keys]) => {
        const rows = keys.filter(([k]) => changes.has(k) || doubtful.has(k))
        if (rows.length === 0) return null
        return (
          <fieldset key={title} className="apply-box">
            <legend>{title}</legend>
            <TableWrap layout="scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">{canSave ? 'Save' : 'Field'}</th>
                    <th scope="col">Now</th>
                    <th scope="col">Read from {noun}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([key, label]) => {
                    const change = changes.get(key)
                    const flag = doubtful.get(key)
                    return (
                      <tr key={key}>
                        <th scope="row">
                          {canSave ? (
                            <label className="check" htmlFor={`${id}-${key}`}>
                              <input id={`${id}-${key}`} type="checkbox" aria-label={`Save ${label}`} checked={checked.has(key)} onChange={(e) => toggle(key, e.target.checked)} />
                              <span>{label}</span>
                            </label>
                          ) : (
                            label
                          )}
                        </th>
                        <td>{change ? shownValue(change.current) : '-'}</td>
                        <td>
                          {flag && canSave ? (
                            <DoubtfulInput id={`${id}-${key}-value`} field={key} label={label} value={typed[key] ?? ''} onChange={(v) => { setTyped((prev) => ({ ...prev, [key]: v })); if (v.trim()) toggle(key, true) }} />
                          ) : (
                            shownValue(change ? change.proposed : (flag?.read_value ?? null))
                          )}
                          {flag && (
                            <span className="flag-text">
                              {' '}
                              <span aria-hidden="true">⚠ </span>
                              <strong>Please check</strong>
                              <span className="visually-hidden">: </span> <span className="hint">{REASON_TEXT[flag.reason] ?? flag.reason}</span>
                            </span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </TableWrap>
          </fieldset>
        )
      })}
      {save.isError && <ResolveError error={save.error} />}
      {canSave && (intake.pending_changes.length > 0 || intake.check_fields.length > 0) && (
        <button type="submit" className="btn btn-primary" disabled={save.isPending || (!anything && !numberCheck)}>
          {save.isPending ? 'Saving...' : 'Save selected'}
        </button>
      )}
    </form>
  )
}

function DoubtfulInput({ id, field, label, value, onChange }: { id: string; field: string; label: string; value: string; onChange: (v: string) => void }) {
  const name = `${label} as read`
  if (field === 'hypothecated') {
    return (
      <select id={id} aria-label={name} value={value} onChange={(e) => onChange(e.target.value)}>
        {HYPOTHECATED_CHOICES.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    )
  }
  const isDate = field.endsWith('_valid_until') || field === 'registration_date'
  return <input id={id} aria-label={name} type={isDate ? 'date' : 'text'} maxLength={isDate ? undefined : 150} autoComplete="off" value={value} {...fieldBox(field)} onChange={(e) => onChange(fieldText(field, e))} />
}

function IntakeResolveForm({ doc, intake, onReloaded }: { doc: DocumentDetail; intake: IntakeRead; onReloaded: (m: string) => void }) {
  const id = useId()
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      intake.check_fields.map((c) => [c.key, c.read_value ?? '']),
    ),
  )
  const [accept, setAccept] = useState(false)

  const resolve = useResolve(doc, intake, onReloaded, () => {
    const body: Record<string, string | null> = {}
    for (const c of intake.check_fields) {
      if (isRcField(c.key)) body[c.key] = values[c.key]?.trim() || null
    }
    return { values: body, accept_changes: accept }
  })

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!resolve.isPending) resolve.mutate()
  }

  return (
    <form onSubmit={onSubmit} noValidate aria-label="Check vehicle details">
      {intake.check_fields.map((c) => {
        const hint = `${id}-${c.key}-hint`
        return (
          <div key={c.key} className="field field-flagged">
            <label htmlFor={`${id}-${c.key}`}>{labelOf(c.key)}</label>
            <input
              id={`${id}-${c.key}`}
              type="text"
              maxLength={200}
              autoComplete="off"
              value={values[c.key] ?? ''}
              aria-describedby={hint}
              {...fieldBox(c.key)}
              onChange={(e) => {
                const text = fieldText(c.key, e)
                setValues((prev) => ({ ...prev, [c.key]: text }))
              }}
            />
            <span id={hint} className="flag-text">
              <span aria-hidden="true">⚠ </span>
              {REASON_TEXT[c.reason] ?? c.reason}
            </span>
          </div>
        )
      })}
      {intake.pending_changes.length > 0 && (
        <fieldset className="apply-box">
          <legend>Different from the vehicle on file</legend>
          <ul className="plain-list">
            {intake.pending_changes.map((p) => (
              <li key={p.key}>
                <strong>{labelOf(p.key)}</strong>: {shownValue(p.current)} <span aria-hidden="true">→</span>
                <span className="visually-hidden"> would become </span> {shownValue(p.proposed)}
              </li>
            ))}
          </ul>
          <label className="check">
            <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
            Accept new values (replace the vehicle&apos;s current details)
          </label>
        </fieldset>
      )}
      {resolve.isError && <ResolveError error={resolve.error} />}
      <button type="submit" className="btn btn-primary" disabled={resolve.isPending}>
        {resolve.isPending ? 'Saving...' : 'Save vehicle details'}
      </button>
    </form>
  )
}
