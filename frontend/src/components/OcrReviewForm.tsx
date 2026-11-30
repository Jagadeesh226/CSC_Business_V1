import { useCallback, useId, useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api, type PostBody } from '../lib/api'
import { invalidateDocument, reviewErrorMessage } from '../lib/documents'
import { useReveal } from '../lib/hooks'
import type { Customer, CustomerField, DocumentDetail, OcrField, OcrRead } from '../lib/types'
import { Empty } from './Status'
import { UnsavedWarning } from './UnsavedWarning'

const CUSTOMER_FIELDS: { key: CustomerField; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'phone', label: 'Mobile number' },
  { key: 'email', label: 'Email' },
  { key: 'address', label: 'Address' },
]

const ALIASES: Record<CustomerField, string[]> = {
  name: ['full_name', 'customer_name'],
  phone: ['mobile', 'mobile_number', 'phone_number'],
  email: ['email_address'],
  address: ['full_address'],
}

type ApplyChoice = { on: boolean; source: string }

function pct(confidence: number | null): string {
  return confidence === null ? '' : ` (${Math.round(confidence * 100)}% sure)`
}

/** The confirmed value: what was typed, else what OCR read (or a person confirmed before). */
function baseValue(f: OcrField): string {
  return f.reviewed_value ?? f.value ?? ''
}

export interface ReviewOutcome {
  customerFieldsUpdated: CustomerField[]
}

export function OcrReviewForm({
  doc,
  ocr,
  onVerified,
  onReject,
  onRetry,
  retrying,
  retryError,
}: {
  doc: DocumentDetail
  ocr: OcrRead
  onVerified: (outcome: ReviewOutcome) => void
  onReject: () => void
  onRetry: () => void
  retrying: boolean
  retryError: unknown
}) {
  const qc = useQueryClient()
  const id = useId()
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [apply, setApply] = useState<Partial<Record<CustomerField, ApplyChoice>>>({})
  const [formError, setFormError] = useState('')
  const [checking, setChecking] = useState(false)

  // Sensitive values are fetched on request (audited by the server) and dropped when leaving.
  const fetchRevealed = useCallback(
    () => api.get('/api/v1/documents/{document_id}/ocr', { params: { document_id: doc.id }, query: { reveal: true } }),
    [doc.id],
  )
  const dropSensitiveEdits = useCallback(() => {
    // Edits made next to a revealed value go with it. A value the person typed into a field
    // that was never hidden (nothing read, nothing masked) is theirs and stays.
    setEdits((prev) => {
      const next = { ...prev }
      for (const f of ocr.fields) if (f.sensitive && f.masked) delete next[f.key]
      return next
    })
  }, [ocr.fields])
  const reveal = useReveal(fetchRevealed, dropSensitiveEdits)

  const showing = reveal.data ?? ocr
  const fields = showing.fields
  // The reveal box matters only when something is hidden (or was revealed).
  const hasSensitive = ocr.fields.some((f) => f.sensitive && f.masked) || reveal.data !== null
  const stillMasked = fields.some((f) => f.masked)

  const customer = useQuery({
    queryKey: ['customer', doc.customer_id],
    queryFn: () => api.get('/api/v1/customers/{customer_id}', { params: { customer_id: doc.customer_id } }),
  })

  const valueOf = (f: OcrField) => edits[f.key] ?? baseValue(f)

  const hide = () => {
    reveal.hide()
    dropSensitiveEdits()
  }

  // Customer fields an OCR value could be copied to: plain (not sensitive) fields with a value.
  const candidates = useMemo(() => fields.filter((f) => !f.sensitive && !f.masked), [fields])
  // Only an exact key (or a well-known alias) is suggested; otherwise the person must choose.
  const defaultSource = (cf: CustomerField): string =>
    candidates.find((f) => f.key === cf || ALIASES[cf].includes(f.key))?.key ?? ''
  const choiceFor = (cf: CustomerField): ApplyChoice => apply[cf] ?? { on: false, source: defaultSource(cf) }

  const submit = useMutation({
    mutationFn: (body: PostBody<'/api/v1/documents/{document_id}/ocr/review'>) =>
      api.post('/api/v1/documents/{document_id}/ocr/review', { params: { document_id: doc.id }, body }),
    onError: (err) => {
      // 409: the document changed while this page was open. Reload what the server has.
      if (err instanceof ApiError && err.status === 409) void invalidateDocument(qc, doc)
    },
    onSuccess: async (res) => {
      qc.setQueryData(['document', doc.id], res.document)
      await invalidateDocument(qc, doc)
      onVerified({ customerFieldsUpdated: res.customer_fields_updated })
    },
  })

  const dirty = Object.keys(edits).length > 0 || Object.values(apply).some((a) => a?.on)

  // The version these values were read for. A reviewer must never verify a newer file with them.
  const expectedVersion = ocr.document_version

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (submit.isPending || checking) return
    setFormError('')
    if (stillMasked) {
      setFormError('Reveal the hidden values first. Every field has to be confirmed against the document.')
      return
    }
    const confirmed: Record<string, string | null> = {}
    for (const f of fields) confirmed[f.key] = valueOf(f).trim() || null
    const entries: { customer_field: CustomerField; ocr_field: string }[] = []
    for (const cf of CUSTOMER_FIELDS) {
      const c = choiceFor(cf.key)
      if (!c.on) continue
      if (!c.source || !confirmed[c.source]) {
        setFormError(`The value to use for the customer's ${cf.label.toLowerCase()} is empty. Choose another field or untick it.`)
        return
      }
      entries.push({ customer_field: cf.key, ocr_field: c.source })
    }
    setChecking(true)
    try {
      const fresh = await qc.fetchQuery({
        queryKey: ['document', doc.id],
        queryFn: () => api.get('/api/v1/documents/{document_id}', { params: { document_id: doc.id } }),
        staleTime: 0,
      })
      if (fresh.current_version !== expectedVersion) {
        await invalidateDocument(qc, doc)
        return
      }
    } catch {
      // The server answers the real request below.
    } finally {
      setChecking(false)
    }
    submit.mutate({ decision: 'verify', fields: confirmed, apply_to_customer: entries, document_version: expectedVersion })
  }

  const currentOf = (cf: CustomerField, c: Customer | undefined): string => (c ? (c[cf] ?? '') : '')

  return (
    <form onSubmit={onSubmit} noValidate aria-labelledby={`${id}-title`}>
      <UnsavedWarning dirty={dirty} message="You have changed values on this document that are not saved. If you leave now, they are lost." />
      <h2 id={`${id}-title`}>Check what was read</h2>

      {ocr.ocr_status === 'failed' && (
        <div role="alert" className="notice notice-error">
          <p style={{ margin: 0 }}>
            <span aria-hidden="true">✕ </span>
            Reading this document failed{ocr.failure_reason ? `: ${ocr.failure_reason}` : '.'} You can try again, or type the
            values in yourself from the document.
          </p>
          <button type="button" className="btn" style={{ marginTop: 8 }} disabled={retrying} onClick={onRetry}>
            {retrying ? 'Retrying...' : 'Retry OCR'}
          </button>
          {retryError != null && <p style={{ margin: '8px 0 0' }}>{reviewErrorMessage(retryError)}</p>}
        </div>
      )}

      {fields.length === 0 && <Empty>This document has no fields to check.</Empty>}

      {hasSensitive && (
        <div className="notice">
          {stillMasked ? (
            <>
              <p style={{ margin: 0 }}>
                Aadhaar, PAN and similar numbers are hidden. Revealing them is recorded in the audit log.
              </p>
              <button
                type="button"
                className="btn"
                style={{ marginTop: 8 }}
                disabled={reveal.pending}
                onClick={() => void reveal.reveal()}
              >
                {reveal.pending ? 'Revealing...' : 'Reveal hidden values'}
              </button>
            </>
          ) : (
            <>
              <p style={{ margin: 0 }}>Hidden values are showing. They are hidden again when you leave this page.</p>
              <button type="button" className="btn" style={{ marginTop: 8 }} onClick={hide}>
                Hide values
              </button>
            </>
          )}
          {reveal.error != null && (
            <p role="alert" className="field-error" style={{ marginBottom: 0 }}>
              {reviewErrorMessage(reveal.error)}
            </p>
          )}
        </div>
      )}

      {fields.map((f) => {
        const hintId = `${id}-${f.key}-hint`
        const locked = f.masked
        const flagText =
          f.flag === 'low_confidence'
            ? `Low confidence${pct(f.confidence)}. Check this against the document.`
            : f.flag === 'missing'
              ? 'Not found on the document. Type it in, or leave it empty if it is not there.'
              : locked
                ? 'Hidden. Reveal to see and confirm this value.'
                : f.confidence !== null
                  ? `Read with confidence${pct(f.confidence)}.`
                  : ''
        const warn = f.flag !== 'ok'
        return (
          <div key={f.key} className={`field${warn ? ' field-flagged' : ''}`}>
            <label htmlFor={`${id}-${f.key}`}>{f.label}</label>
            <input
              id={`${id}-${f.key}`}
              type="text"
              maxLength={500}
              autoComplete="off"
              value={locked ? (f.value ?? '') : valueOf(f)}
              readOnly={locked}
              aria-describedby={flagText ? hintId : undefined}
              onChange={(e) => setEdits((prev) => ({ ...prev, [f.key]: e.target.value }))}
            />
            {flagText && (
              <span id={hintId} className={warn ? 'flag-text' : 'hint'}>
                {warn && <span aria-hidden="true">{f.flag === 'missing' ? '✕ ' : '⚠ '}</span>}
                {flagText}
              </span>
            )}
          </div>
        )
      })}

      {reveal.data?.raw_text && (
        <details className="section">
          <summary>Text read from the document</summary>
          <pre className="raw-text">{reveal.data.raw_text}</pre>
        </details>
      )}

      {candidates.length > 0 && (
        <fieldset className="apply-box">
          <legend>Also update the customer&apos;s details</legend>
          <p className="hint">
            Nothing changes on the customer unless you tick it. Only the values you confirm above are used.
          </p>
          {customer.isError && <p className="hint">The customer&apos;s current details could not be loaded.</p>}
          {CUSTOMER_FIELDS.map((cf) => {
            const c = choiceFor(cf.key)
            const source = fields.find((f) => f.key === c.source)
            const next = source ? valueOf(source).trim() : ''
            return (
              <div key={cf.key} className="apply-row">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={c.on}
                    onChange={(e) => setApply((prev) => ({ ...prev, [cf.key]: { ...choiceFor(cf.key), on: e.target.checked } }))}
                  />
                  Update customer&apos;s {cf.label.toLowerCase()}
                </label>
                <div className="apply-detail">
                  <label htmlFor={`${id}-src-${cf.key}`} className="visually-hidden">
                    Take the new {cf.label.toLowerCase()} from
                  </label>
                  <select
                    id={`${id}-src-${cf.key}`}
                    value={c.source}
                    disabled={!c.on}
                    onChange={(e) => setApply((prev) => ({ ...prev, [cf.key]: { ...choiceFor(cf.key), source: e.target.value } }))}
                  >
                    <option value="">Choose a field</option>
                    {candidates.map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <span>
                    <span className="hint">Now:</span> <strong>{currentOf(cf.key, customer.data) || '-'}</strong>{' '}
                    <span aria-hidden="true">→</span>
                    <span className="visually-hidden"> will become </span> <strong>{next || '-'}</strong>
                  </span>
                </div>
              </div>
            )
          })}
        </fieldset>
      )}

      {formError && (
        <div role="alert" className="notice notice-error">
          {formError}
        </div>
      )}
      {submit.isError && (
        <div role="alert" className="notice notice-error">
          {reviewErrorMessage(submit.error)}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={submit.isPending || checking}>
          {submit.isPending || checking ? 'Verifying...' : 'Verify document'}
        </button>
        <button type="button" className="btn btn-danger" disabled={submit.isPending} onClick={onReject}>
          Reject...
        </button>
      </div>
    </form>
  )
}
