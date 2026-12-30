import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { ApiError, api } from '../lib/api'
import { Toast, VerifiedTick } from '../components/Toast'
import { documentStatusLabel, documentStatusText, invalidateDocument, isProcessing, pollConfig, reviewErrorMessage } from '../lib/documents'
import { formatDate, formatDateTime } from '../lib/format'
import { useJobsCancelled } from '../lib/useJobsCancelled'
import type { CustomerField, DocumentDetail, OcrRead } from '../lib/types'
import { takesMorePages } from '../lib/pages'
import { AddPage } from '../components/AddPage'
import { BackLink } from '../components/BackLink'
import { DetailsToSave } from '../components/DetailsToSave'
import { DocumentActions } from '../components/DocumentActions'
import { DocumentPreview } from '../components/DocumentPreview'
import { OcrReviewForm, type ReviewOutcome } from '../components/OcrReviewForm'
import { ReasonDialog } from '../components/ReasonDialog'
import { REJECT_REASONS } from '../lib/suggestions'
import { SnowHold } from '../components/Snow'
import { ErrorNotice, Loading } from '../components/Status'
import { VehicleIntakePanel } from '../components/VehicleIntakePanel'

const CUSTOMER_FIELD_TEXT: Record<CustomerField, string> = {
  name: 'name',
  phone: 'mobile number',
  email: 'email',
  address: 'address',
  date_of_birth: 'date of birth',
}

export function DocumentReviewPage() {
  const { id } = useParams()
  const documentId = Number(id)
  const valid = Number.isInteger(documentId) && documentId > 0
  const me = useMe()
  const isAdmin = me.data?.role === 'admin'
  const qc = useQueryClient()
  const [started, setStarted] = useState(() => Date.now())
  const [outcome, setOutcome] = useState<string>('')
  const [toast, setToast] = useState('')
  const hideToast = useCallback(() => setToast(''), [])
  const [rejecting, setRejecting] = useState(false)
  // The version this page started from. When a newer one arrives the form is dropped (with
  // anything typed or revealed) until the person chooses to look at the new version.
  const [seenVersion, setSeenVersion] = useState<number | null>(null)
  const outcomeRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    const message = outcomeRef.current
    if (!outcome || !message) return
    message.focus({ preventScroll: true })
    // To the top, where the message is and the link back is above it.
    document.documentElement.scrollTop = 0
    if (message.getBoundingClientRect().bottom > window.innerHeight) message.scrollIntoView?.({ block: 'nearest' })
  }, [outcome])

  // The version the person is looking at; the server refuses actions on any other.
  const shownVersion = seenVersion ?? undefined

  const withinPolling = () => Date.now() - started < pollConfig.maxMs

  const doc = useQuery({
    queryKey: ['document', documentId],
    queryFn: () => api.get('/api/v1/documents/{document_id}', { params: { document_id: documentId } }),
    enabled: valid,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (q.state.data && isProcessing(q.state.data.status) && withinPolling() ? pollConfig.ms : false),
  })
  const ocr = useQuery({
    queryKey: ['document', documentId, 'ocr'],
    queryFn: () => api.get('/api/v1/documents/{document_id}/ocr', { params: { document_id: documentId } }),
    enabled: valid && doc.isSuccess,
    refetchInterval: (q) => {
      const d = q.state.data
      const busy = d && (d.ocr_status === 'pending' || isProcessing(d.document_status))
      return busy && withinPolling() ? pollConfig.ms : false
    },
  })

  // 409: a newer version exists. Reload; the server's own message stays on screen.
  const reloadOn409 = (err: unknown) => {
    if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: ['document', documentId] })
  }

  const customer = useQuery({
    queryKey: ['customer', doc.data?.customer_id],
    queryFn: () =>
      api.get('/api/v1/customers/{customer_id}', { params: { customer_id: doc.data?.customer_id ?? 0 } }),
    enabled: doc.isSuccess,
  })

  // A document whose every job was cancelled is read-only. If any job cannot be read (for
  // example an employee not assigned to it) we cannot tell, and the server's refusal is shown.
  const { loading: jobsLoading, allCancelled: allJobsCancelled } = useJobsCancelled(doc.data?.job_ids ?? [])

  // The document says whether it needs checking (from the jobs using it, or its type).
  const noCheck = doc.data?.needs_verification === false

  const retry = useMutation({
    mutationFn: () => api.post('/api/v1/documents/{document_id}/ocr/retry', { params: { document_id: documentId } }),
    onSuccess: async (data) => {
      setStarted(Date.now())
      qc.setQueryData(['document', documentId, 'ocr'], data)
      if (doc.data) await invalidateDocument(qc, doc.data)
    },
  })

  const verify = useMutation({
    mutationFn: () => api.post('/api/v1/documents/{document_id}/verify', {
        params: { document_id: documentId },
        body: { document_version: shownVersion },
      }),
    onError: reloadOn409,
    onSuccess: async (d) => {
      qc.setQueryData(['document', documentId], d)
      setOutcome('Document verified.')
      setToast('Verified!')
      await invalidateDocument(qc, d)
    },
  })
  const reject = useMutation({
    mutationFn: (reason: string) =>
      api.post('/api/v1/documents/{document_id}/reject', {
        params: { document_id: documentId },
        body: { reason, document_version: shownVersion },
      }),
    onError: reloadOn409,
    onSuccess: async (d) => {
      qc.setQueryData(['document', documentId], d)
      setRejecting(false)
      setOutcome(
        d.status === 'rejected'
          ? 'Document rejected. The employee can upload a new file.'
          : 'This verified document is used by more than one job, so it stays verified for them. It is now flagged and cannot be used for new jobs.',
      )
      await invalidateDocument(qc, d)
    },
  })

  if (!valid) {
    return (
      <div role="alert" className="notice notice-error">
        This document address is not valid. <BackLink />
      </div>
    )
  }
  if (doc.isPending) return <Loading label="Loading document..." />
  if (doc.isError) {
    const forbidden = doc.error instanceof ApiError && doc.error.kind === 'forbidden'
    return (
      <div>
        <ErrorNotice
          error={forbidden ? new ApiError('forbidden', 403, "You don't have access to this document.") : doc.error}
          onRetry={() => void doc.refetch()}
        />
        <BackLink />
      </div>
    )
  }

  const d = doc.data
  if (seenVersion === null) setSeenVersion(d.current_version)
  const stale = seenVersion !== null && seenVersion !== d.current_version
  const typeName = d.document_type?.name ?? 'Document'
  // A new file (or page) starts a new reading: wait for it again, and look at the new version.
  const onNewVersion = (updated: DocumentDetail) => {
    setStarted(Date.now())
    setSeenVersion(updated.current_version)
    setOutcome('')
  }

  return (
    <div>
      <p>
        <BackLink />
      </p>
      <header className="job-head">
        <h1>
          {typeName} <span className="hint">version {d.current_version}</span>
          {d.status === 'verified' && <VerifiedTick />}
        </h1>
        <dl className="facts">
          <div>
            <dt>File</dt>
            <dd>{d.filename}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>
              {documentStatusText(d.status, !noCheck)}
              {d.archived_at ? ' (archived)' : ''}
            </dd>
          </div>
          <div>
            <dt>Customer</dt>
            <dd>
              <Link to={`/customers/${d.customer_id}`}>{customer.data?.name ?? `Customer ${d.customer_id}`}</Link>
            </dd>
          </div>
          <div>
            <dt>Jobs</dt>
            <dd>
              {d.job_ids.length === 0
                ? '-'
                : d.job_ids.map((jid, i) => (
                    <span key={jid}>
                      {i > 0 && ', '}
                      <Link to={`/jobs/${jid}`}>Job {jid}</Link>
                    </span>
                  ))}
            </dd>
          </div>
          {d.verified_at && (
            <div>
              <dt>Verified</dt>
              <dd>
                {formatDate(d.verified_at)}
                {d.verified_by ? ` by ${d.verified_by.name}` : ''}
              </dd>
            </div>
          )}
        </dl>
      </header>

      <Toast message={toast} onHide={hideToast} />
      <p role="status" ref={outcomeRef} tabIndex={-1} className={outcome ? 'notice' : undefined}>
        {outcome}
      </p>
      {d.rejection_reason && d.status === 'rejected' && (
        <div className="notice notice-warning">
          <strong>Rejected:</strong> {d.rejection_reason}
        </div>
      )}
      {d.reuse_block_reason && (
        <div className="notice notice-warning">
          <strong>Flagged, cannot be reused for new jobs:</strong> {d.reuse_block_reason}
        </div>
      )}
      {d.archived_at && (
        <div className="notice notice-warning">
          Archived on {formatDateTime(d.archived_at)}
          {d.archive_reason ? `: ${d.archive_reason}` : '.'}
        </div>
      )}

      <div className="review-layout">
        <div className="preview-side">
          <DocumentPreview key={`${d.id}-${d.current_version}`} doc={d} />
          {!stale && !jobsLoading && !allJobsCancelled && !d.archived_at && takesMorePages(d.document_type?.code) && (
            <AddPage key={`add-${d.id}`} doc={d} onAdded={onNewVersion} />
          )}
          <SnowHold />
        </div>
        <div className="review-side">
          {stale && (
            <div role="alert" className="notice notice-warning">
              <p style={{ margin: 0 }}>A new version was uploaded. What you see here was for the earlier file, so review the new one.</p>
              <button type="button" className="btn" style={{ marginTop: 8 }} onClick={() => setSeenVersion(d.current_version)}>
                Review the new version
              </button>
            </div>
          )}
          {!stale && !jobsLoading && allJobsCancelled && (
            <section className="section">
              <h2>Review</h2>
              <div className="notice notice-warning">
                {d.job_ids.length === 1 ? 'The job using this document was cancelled.' : 'Every job using this document was cancelled.'} It is read-only: it cannot be verified, rejected, replaced or changed.
              </div>
              {ocr.data && ocr.data.fields.length > 0 && (
                <dl className="facts" aria-label="What was read">
                  {ocr.data.fields.map((f) => (
                    <div key={f.key}>
                      <dt>{f.label}</dt>
                      <dd>{f.reviewed_value ?? f.value ?? '-'}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
          )}
          {!stale && jobsLoading && <Loading label="Checking the jobs this document belongs to..." visible />}
          {!stale && !jobsLoading && !allJobsCancelled && noCheck && (
            <section className="section">
              <h2>Review</h2>
              <p>This document does not need checking. You can view it or replace it.</p>
            </section>
          )}
          {!stale && !jobsLoading && !allJobsCancelled && !noCheck && <ReviewPanel
            doc={d}
            ocr={ocr}
            onVerified={(o: ReviewOutcome) => {
              setToast('Verified!')
              const updated = o.customerFieldsUpdated.map((f) => CUSTOMER_FIELD_TEXT[f])
              setOutcome(
                updated.length > 0
                  ? `Document verified. The customer's ${updated.join(', ')} ${updated.length === 1 ? 'was' : 'were'} updated.`
                  : 'Document verified. No customer details were changed.',
              )
            }}
            onReject={() => {
              reject.reset()
              setRejecting(true)
            }}
            onPlainVerify={() => verify.mutate()}
            verifying={verify.isPending}
            verifyError={verify.error}
            onRetry={() => retry.mutate()}
            retrying={retry.isPending}
            retryError={retry.error}
          />}
          {!stale && !jobsLoading && !allJobsCancelled && d.status === 'verified' && ocr.data && customer.data && (
            <DetailsToSave ocr={ocr.data} customer={customer.data} version={d.current_version} />
          )}
          {!stale && !jobsLoading && !allJobsCancelled && <VehicleIntakePanel key={`${d.id}-${d.current_version}`} doc={d} enabled={ocr.data?.ocr_status === 'completed' && ocr.data.document_version === d.current_version} />}
          <section className="section" aria-label="Document actions">
            <h2>File</h2>
            <DocumentActions
              doc={d}
              isAdmin={isAdmin}
              readOnly={allJobsCancelled || jobsLoading}
              noCheck={noCheck}
              onChanged={onNewVersion}
            />
          </section>
        </div>
      </div>

      {rejecting && (
        <ReasonDialog
          title="Reject document"
          intro={<>Reject <strong>{d.filename}</strong>? The reason is shown to whoever uploads the next file.{d.status !== 'verified' && ' Every job waiting for this document will ask for a new one.'}</>}
          reasonLabel="Reason for rejecting"
          suggestions={REJECT_REASONS}
          submitLabel="Reject document"
          pendingLabel="Rejecting..."
          danger
          pending={reject.isPending}
          error={reject.error ? new ApiError('http', 0, reviewErrorMessage(reject.error)) : null}
          onSubmit={(reason) => reject.mutate(reason)}
          onClose={() => setRejecting(false)}
        />
      )}
    </div>
  )
}

function ReviewPanel({
  doc,
  ocr,
  onVerified,
  onReject,
  onPlainVerify,
  verifying,
  verifyError,
  onRetry,
  retrying,
  retryError,
}: {
  doc: DocumentDetail
  ocr: { data?: OcrRead; isPending: boolean; isError: boolean; error: unknown; refetch: () => Promise<unknown> }
  onVerified: (o: ReviewOutcome) => void
  onReject: () => void
  onPlainVerify: () => void
  verifying: boolean
  verifyError: unknown
  onRetry: () => void
  retrying: boolean
  retryError: unknown
}) {
  if (ocr.isPending) return <Loading label="Loading what was read..." />
  if (ocr.isError || !ocr.data) return <ErrorNotice error={ocr.error} onRetry={() => void ocr.refetch()} />
  const o = ocr.data

  if (doc.archived_at) return null
  if (o.document_version !== doc.current_version) return <Loading label="Loading the new version..." visible />
  if (isProcessing(doc.status) || o.ocr_status === 'pending') {
    return <Loading label="Reading the document. This updates by itself." visible />
  }
  const canDecide = doc.status === 'needs_review' || doc.status === 'uploaded'
  if (!canDecide) {
    return (
      <section className="section">
        <h2>Review</h2>
        <p>
          This document is {documentStatusLabel(doc.status).toLowerCase()}.
          {doc.status === 'rejected' ? ' Replace the file to have it checked again.' : ''}
        </p>
        {doc.status === 'verified' && !doc.reuse_block_reason && (
          <p>
            <button type="button" className="btn btn-danger" onClick={onReject}>
              Reject...
            </button>
          </p>
        )}
        {o.reviewed_by && (
          <p className="hint">
            Checked by {o.reviewed_by.name} on {formatDateTime(o.reviewed_at)}.
          </p>
        )}
      </section>
    )
  }

  if (doc.status === 'needs_review' && o.fields.length > 0 && (o.ocr_status === 'completed' || o.ocr_status === 'failed')) {
    return <OcrReviewForm key={`${doc.id}-${o.document_version}`} doc={doc} ocr={o} onVerified={onVerified} onReject={onReject} onRetry={onRetry} retrying={retrying} retryError={retryError} />
  }

  // No fields to read (or OCR has not run): the document is checked by eye.
  return (
    <section className="section">
      <h2>Review</h2>
      {o.ocr_status === 'failed' && (
        <div role="alert" className="notice notice-error">
          Reading this document failed{o.failure_reason ? `: ${o.failure_reason}` : '.'}
        </div>
      )}
      {o.ocr_status === 'not_started' && <p className="hint">This document has not been read by OCR.</p>}
      {(o.ocr_status === 'failed' || o.ocr_status === 'not_started') && (
        <p>
          <button type="button" className="btn" disabled={retrying} onClick={onRetry}>
            {retrying ? 'Retrying...' : 'Retry OCR'}
          </button>
          {retryError != null && <span className="field-error"> {reviewErrorMessage(retryError)}</span>}
        </p>
      )}
      {o.ocr_status === 'not_applicable' && <p className="hint">No details are read from this type of document. Check it by eye.</p>}
      {verifyError != null && (
        <div role="alert" className="notice notice-error">
          {reviewErrorMessage(verifyError)}
        </div>
      )}
      <div className="actions">
        <button type="button" className="btn btn-primary" disabled={verifying} onClick={onPlainVerify}>
          {verifying ? 'Verifying...' : 'Verify document'}
        </button>
        <button type="button" className="btn btn-danger" disabled={verifying} onClick={onReject}>
          Reject...
        </button>
      </div>
    </section>
  )
}
