import { useId, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { invalidateDocument } from '../lib/documents'
import { formatDate } from '../lib/format'
import type { DocumentDetail, IntakeField, IntakeRead } from '../lib/types'
import { expiryLabel } from '../lib/vehicles'
import { ErrorNotice, Loading } from './Status'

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
  if (v === 'true') return 'Yes'
  if (v === 'false') return 'No'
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
const SCREENSHOT_STATUS_TEXT: Record<string, string> = {
  applied: 'The dates and details were saved from the screenshot.',
  no_changes: 'The screenshot matches what is already saved. Nothing changed.',
  needs_check: 'Tick the values that are right, then press Save selected.',
  conflict: "This registration belongs to another customer's vehicle. An admin can move the vehicle to this customer first.",
  resolved: 'These details were checked and saved.',
  mismatch: 'This screenshot is for a different vehicle.',
}

/** What OCR read for the vehicle on a registration certificate or a status screenshot, and what still needs a person. */
export function VehicleIntakePanel({ doc, enabled }: { doc: DocumentDetail; enabled: boolean }) {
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
  const screenshot = shown.kind === 'vehicle_status_screenshot'
  // A rejected or archived document must not change the vehicle.
  const unusable = !!doc.archived_at || doc.status === 'rejected'
  const canResolve = !doc.archived_at && (doc.status === 'needs_review' || doc.status === 'verified')
  const statusText = unusable
    ? `This document was ${doc.archived_at ? 'archived' : 'rejected'}, so its vehicle details are not used.`
    : ((screenshot ? SCREENSHOT_STATUS_TEXT : STATUS_TEXT)[shown.status] ?? shown.status)
  const mismatch = shown.status === 'mismatch'
  return (
    <section className="section" aria-labelledby={`intake-${doc.id}`}>
      <h2 id={`intake-${doc.id}`}>{screenshot ? 'Read from the status screenshot' : 'Vehicle from this document'}</h2>
      {mismatch ? (
        <div role="alert" className="notice notice-error">
          <strong>{shown.message || 'This screenshot is for a different vehicle. Upload the right screenshot.'}</strong>
        </div>
      ) : (
        <p role="status">{statusText}</p>
      )}
      {shown.vehicle && !mismatch && !screenshot && (
        <p>
          Vehicle: <Link to={`/vehicles/${shown.vehicle.id}`}>{shown.vehicle.registration_number}</Link>
        </p>
      )}
      {screenshot && !mismatch && (shown.pending_changes.length > 0 || shown.check_fields.length > 0) && !unusable && (
        <ScreenshotReview key={`${shown.document_version}-${shown.status}`} doc={doc} intake={shown} canSave={canResolve && shown.status !== 'resolved'} />
      )}
      {!screenshot && (shown.status === 'needs_check' || shown.status === 'conflict') && canResolve && (
        <IntakeResolveForm key={shown.document_version} doc={doc} intake={shown} />
      )}
    </section>
  )
}

function useResolve(doc: DocumentDetail, intake: IntakeRead, body: () => { values: Record<string, string | null>; accept_changes: boolean; accept_fields?: IntakeField[] }) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post('/api/v1/documents/{document_id}/vehicle-intake/resolve', {
        params: { document_id: doc.id },
        body: { ...body(), document_version: intake.document_version },
      }),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: ['document', doc.id] })
    },
    onSuccess: async (res) => {
      qc.setQueryData(['document', doc.id, 'intake'], res)
      await Promise.all([
        invalidateDocument(qc, doc),
        qc.invalidateQueries({ queryKey: ['vehicles'] }),
        qc.invalidateQueries({ queryKey: ['vehicle'] }),
        qc.invalidateQueries({ queryKey: ['vehicle-expiries'] }),
        qc.invalidateQueries({ queryKey: ['reminders'] }),
      ])
    },
  })
}

function ResolveError({ error }: { error: unknown }) {
  return (
    <div role="alert" className="notice notice-error">
      {error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'}
    </div>
  )
}

/** The values read from a status screenshot: expiry dates and details, each changed one with a tick box. */
function ScreenshotReview({ doc, intake, canSave }: { doc: DocumentDetail; intake: IntakeRead; canSave: boolean }) {
  const id = useId()
  const changes = new Map(intake.pending_changes.map((p) => [p.key, p]))
  const doubtful = new Map(intake.check_fields.map((c) => [c.key, c]))
  const [checked, setChecked] = useState<Set<string>>(() => new Set(intake.pending_changes.map((p) => p.key)))
  const save = useResolve(doc, intake, () => ({
    values: {},
    accept_changes: false,
    accept_fields: intake.pending_changes.filter((p) => checked.has(p.key)).map((p) => p.key as IntakeField),
  }))
  const toggle = (key: string, on: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!save.isPending && checked.size > 0) save.mutate()
  }

  const groups: [string, [IntakeField, string][]][] = [
    ['Expiry dates', EXPIRY_KEYS.map(([k, l]) => [k, l])],
    ['Details', DETAIL_KEYS],
  ]
  return (
    <form onSubmit={onSubmit} noValidate aria-label="Values read from the screenshot">
      {groups.map(([title, keys]) => {
        const rows = keys.filter(([k]) => changes.has(k) || doubtful.get(k)?.read_value)
        if (rows.length === 0) return null
        return (
          <fieldset key={title} className="apply-box">
            <legend>{title}</legend>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">{canSave ? 'Save' : 'Field'}</th>
                    <th scope="col">Now</th>
                    <th scope="col">Read from screenshot</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([key, label]) => {
                    const change = changes.get(key)
                    const flag = doubtful.get(key)
                    const read = change ? change.proposed : (flag?.read_value ?? null)
                    return (
                      <tr key={key}>
                        <th scope="row">
                          {change && canSave ? (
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
                          {shownValue(read)}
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
            </div>
          </fieldset>
        )
      })}
      {save.isError && <ResolveError error={save.error} />}
      {canSave && intake.pending_changes.length > 0 && (
        <button type="submit" className="btn btn-primary" disabled={save.isPending || checked.size === 0}>
          {save.isPending ? 'Saving...' : 'Save selected'}
        </button>
      )}
    </form>
  )
}

function IntakeResolveForm({ doc, intake }: { doc: DocumentDetail; intake: IntakeRead }) {
  const id = useId()
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      intake.check_fields.map((c) => [c.key, c.read_value ?? '']),
    ),
  )
  const [accept, setAccept] = useState(false)

  const resolve = useResolve(doc, intake, () => {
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
              onChange={(e) => setValues((prev) => ({ ...prev, [c.key]: e.target.value }))}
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
