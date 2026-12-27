import { useId, useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api, type PostBody } from '../lib/api'
import { invalidateDocument, reviewErrorMessage } from '../lib/documents'
import type { Customer, CustomerField, DocumentDetail, OcrField, OcrRead } from '../lib/types'
import { Empty } from './Status'
import { UnsavedWarning } from './UnsavedWarning'
import { fieldBox, fieldText } from '../lib/capitals'
import { CUSTOMER_FIELDS, isAnotherPersons, isBlank, looksRight, sourceFor } from '../lib/customerDetails'

/** `auto`: ticked by itself, because the customer does not have this detail yet. */
type ApplyChoice = { on: boolean; source: string; auto?: boolean }
type ApplyEntry = { customer_field: CustomerField; ocr_field: string; only_if_empty?: boolean }

function pct(confidence: number | null): string {
  return confidence === null ? '' : ` (${Math.round(confidence * 100)}% sure)`
}

/** The confirmed value: what was typed, else what OCR read (or a person confirmed before). */
function baseValue(f: OcrField): string {
  return f.reviewed_value ?? f.value ?? ''
}

type ReviewBody = PostBody<'/api/v1/documents/{document_id}/ocr/review'>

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

  const fields = ocr.fields

  const customer = useQuery({
    queryKey: ['customer', doc.customer_id],
    queryFn: () => api.get('/api/v1/customers/{customer_id}', { params: { customer_id: doc.customer_id } }),
  })

  const valueOf = (f: OcrField) => edits[f.key] ?? baseValue(f)

  // Customer fields an OCR value could be copied to: plain (not sensitive) fields with a value.
  const candidates = useMemo(() => fields.filter((f) => !f.sensitive), [fields])
  // Someone else's card (a tenant's, a nominee's): its details are not offered for this customer.
  const another = customer.data ? isAnotherPersons(customer.data, fields, valueOf) : false
  // Only an exact key (or a well-known alias) is suggested; otherwise the person must choose.
  // A detail the customer does not have yet is ticked by itself; one it has is never replaced unasked.
  const choiceFor = (cf: CustomerField, c: Customer | undefined = customer.data): ApplyChoice => {
    const chosen = apply[cf]
    if (chosen) return chosen
    const source = sourceFor(cf, fields)
    const from = fields.find((f) => f.key === source)
    const auto = !!c && !!from && !another && isBlank(c, cf) && looksRight(cf, valueOf(from))
    return { on: auto, source, auto }
  }
  const choose = (cf: CustomerField, change: Partial<ApplyChoice>) =>
    setApply((prev) => {
      const { on, source } = prev[cf] ?? choiceFor(cf)
      return { ...prev, [cf]: { on, source, ...change } }
    })

  const submit = useMutation({
    mutationFn: (body: ReviewBody) =>
      api.post('/api/v1/documents/{document_id}/ocr/review', { params: { document_id: doc.id }, body }),
    onError: (err) => {
      // 409: the document changed while this page was open. Reload what the server has.
      if (err instanceof ApiError && err.status === 409) void invalidateDocument(qc, doc)
    },
    onSuccess: async (res) => {
      // The customer first: the verified page must not say, even for a moment, that a detail just saved is missing.
      if (res.customer_fields_updated.length > 0) await qc.invalidateQueries({ queryKey: ['customer', doc.customer_id] })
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
    const confirmed: Record<string, string | null> = {}
    for (const f of fields) confirmed[f.key] = valueOf(f).trim() || null
    const entries: ApplyEntry[] = []
    for (const cf of CUSTOMER_FIELDS) {
      const c = choiceFor(cf.key)
      if (!c.on) continue
      if (!c.source || !confirmed[c.source]) {
        setFormError(`The value to use for the customer's ${cf.label.toLowerCase()} is empty. Choose another field or untick it.`)
        return
      }
      // Ticked by itself: the server keeps a value that someone saved meanwhile.
      entries.push({ customer_field: cf.key, ocr_field: c.source, ...(c.auto ? { only_if_empty: true } : {}) })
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
    submit.mutate({ decision: 'verify', fields: confirmed, apply_to_customer: entries as ReviewBody['apply_to_customer'], document_version: expectedVersion })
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

      {fields.map((f) => {
        const hintId = `${id}-${f.key}-hint`
        const flagText =
          f.flag === 'low_confidence'
            ? `Low confidence${pct(f.confidence)}. Check this against the document.`
            : f.flag === 'missing'
              ? 'Not found on the document. Type it in, or leave it empty if it is not there.'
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
              value={valueOf(f)}
              aria-describedby={flagText ? hintId : undefined}
              {...fieldBox(f.key)}
              onChange={(e) => {
                const text = fieldText(f.key, e)
                setEdits((prev) => ({ ...prev, [f.key]: text }))
              }}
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

      {ocr.raw_text && (
        <details className="section">
          <summary>Text read from the document</summary>
          <pre className="raw-text">{ocr.raw_text}</pre>
        </details>
      )}

      {candidates.length > 0 && (
        <fieldset className="apply-box">
          <legend>Also update the customer&apos;s details</legend>
          <p className="hint">
            {another
              ? 'The name on this document is not this customer\u2019s, so nothing is ticked.'
              : 'Details the customer does not have yet are ticked. The others change only if you tick them.'}
          </p>
          {customer.isError && <p className="hint">The customer&apos;s current details could not be loaded.</p>}
          {CUSTOMER_FIELDS.filter((cf) => cf.key !== 'date_of_birth' || sourceFor(cf.key, fields)).map((cf) => {
            const c = choiceFor(cf.key)
            const source = fields.find((f) => f.key === c.source)
            const next = source ? valueOf(source).trim() : ''
            return (
              <div key={cf.key} className="apply-row">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={c.on}
                    onChange={(e) => choose(cf.key, { on: e.target.checked })}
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
                    onChange={(e) => choose(cf.key, { source: e.target.value })}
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
