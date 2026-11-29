import { useCallback, useId, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { invalidateDocument } from '../lib/documents'
import { useReveal } from '../lib/hooks'
import type { DocumentDetail, IntakeRead } from '../lib/types'
import { ErrorNotice, Loading } from './Status'

const FIELD_LABEL: Record<string, string> = {
  registration_number: 'Registration number',
  owner_name: 'Owner name',
  chassis_number: 'Chassis number',
  engine_number: 'Engine number',
}
const INTAKE_FIELDS = Object.keys(FIELD_LABEL)
type IntakeField = 'registration_number' | 'owner_name' | 'chassis_number' | 'engine_number'
const isIntakeField = (k: string): k is IntakeField => INTAKE_FIELDS.includes(k)
const labelOf = (key: string) => FIELD_LABEL[key] ?? key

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

function intakeMessage(err: unknown): string {
  if (err instanceof ApiError) return err.detail && err.kind === 'forbidden' ? err.detail : err.message
  return 'Something went wrong. Please try again.'
}

/** What OCR read for the vehicle on a registration certificate, and what still needs a person. */
export function VehicleIntakePanel({ doc, enabled }: { doc: DocumentDetail; enabled: boolean }) {

  const intake = useQuery({
    queryKey: ['document', doc.id, 'intake'],
    queryFn: async (): Promise<IntakeRead | null> => {
      try {
        return await api.get('/api/v1/documents/{document_id}/vehicle-intake', { params: { document_id: doc.id } })
      } catch (err) {
        // Documents that are not registration certificates have no reading.
        if (err instanceof ApiError && err.status === 404) return null
        throw err
      }
    },
    enabled,
    retry: false,
  })

  const fetchFull = useCallback(
    () =>
      api.get('/api/v1/documents/{document_id}/vehicle-intake', { params: { document_id: doc.id }, query: { reveal: true } }),
    [doc.id],
  )
  const full = useReveal(fetchFull)
  const revealed = full.data !== null

  if (!enabled) return null
  if (intake.isPending) return <Loading label="Loading vehicle details..." />
  if (intake.isError) return <ErrorNotice error={intake.error} onRetry={() => void intake.refetch()} />
  if (!intake.data) return null

  const shown = full.data ?? intake.data
  // A rejected or archived document must not change the vehicle.
  const unusable = !!doc.archived_at || doc.status === 'rejected'
  const canResolve = !doc.archived_at && (doc.status === 'needs_review' || doc.status === 'verified')
  return (
    <section className="section" aria-labelledby={`intake-${doc.id}`}>
      <h2 id={`intake-${doc.id}`}>Vehicle from this document</h2>
      <p role="status">
        {unusable
          ? `This document was ${doc.archived_at ? 'archived' : 'rejected'}, so its vehicle details are not used.`
          : (STATUS_TEXT[shown.status] ?? shown.status)}
      </p>
      {shown.vehicle && (
        <p>
          Vehicle: <Link to={`/vehicles/${shown.vehicle.id}`}>{shown.vehicle.registration_number}</Link>
        </p>
      )}
      {unusable ? null : shown.values_masked ? (
        <p>
          <button type="button" className="btn" disabled={full.pending} onClick={() => void full.reveal()}>
            {full.pending ? 'Revealing...' : 'Reveal chassis and engine numbers'}
          </button>{' '}
          <span className="hint">Recorded in the audit log.</span>
        </p>
      ) : (
        revealed && (
          <p>
            <button type="button" className="btn" onClick={full.hide}>
              Hide numbers
            </button>
          </p>
        )
      )}
      {full.error != null && (
        <p role="alert" className="field-error">
          {intakeMessage(full.error)}
        </p>
      )}
      {(shown.status === 'needs_check' || shown.status === 'conflict') && canResolve && (
        <IntakeResolveForm
          key={`${shown.document_version}-${shown.values_masked}`}
          doc={doc}
          intake={shown}
          // The full numbers on screen are out of date now: back to the masked reading.
          onResolved={full.hide}
        />
      )}
    </section>
  )
}

function IntakeResolveForm({ doc, intake, onResolved }: { doc: DocumentDetail; intake: IntakeRead; onResolved: () => void }) {
  const qc = useQueryClient()
  const id = useId()
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      intake.check_fields.map((c) => [
        c.key,
        // Masked numbers cannot be edited from their mask: start empty.
        intake.values_masked && (c.key === 'chassis_number' || c.key === 'engine_number') ? '' : (c.read_value ?? ''),
      ]),
    ),
  )
  const [accept, setAccept] = useState(false)

  const resolve = useMutation({
    mutationFn: () => {
      const body: Partial<Record<IntakeField, string | null>> = {}
      for (const c of intake.check_fields) {
        if (isIntakeField(c.key)) body[c.key] = values[c.key]?.trim() || null
      }
      return api.post('/api/v1/documents/{document_id}/vehicle-intake/resolve', {
        params: { document_id: doc.id },
        body: { values: body, accept_changes: accept, document_version: intake.document_version },
      })
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: ['document', doc.id] })
    },
    onSuccess: async (res) => {
      qc.setQueryData(['document', doc.id, 'intake'], res)
      onResolved()
      await Promise.all([invalidateDocument(qc, doc), qc.invalidateQueries({ queryKey: ['vehicles'] })])
    },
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
                <strong>{labelOf(p.key)}</strong>: {p.current ?? '-'} <span aria-hidden="true">→</span>
                <span className="visually-hidden"> would become </span> {p.proposed ?? '-'}
              </li>
            ))}
          </ul>
          <label className="check">
            <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
            Accept new values (replace the vehicle&apos;s current details)
          </label>
        </fieldset>
      )}
      {resolve.isError && (
        <div role="alert" className="notice notice-error">
          {resolve.error instanceof ApiError ? resolve.error.message : 'Something went wrong. Please try again.'}
        </div>
      )}
      <button type="submit" className="btn btn-primary" disabled={resolve.isPending}>
        {resolve.isPending ? 'Saving...' : 'Save vehicle details'}
      </button>
    </form>
  )
}
