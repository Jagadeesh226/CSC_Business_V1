import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { formatDate } from '../lib/format'
import {
  checklistStateLabel,
  documentStatusLabel,
  documentStatusText,
  isReading,
  pollConfig,
  reviewPath,
  uploadDocument,
} from '../lib/documents'
import { UPLOAD_HINT, validateUpload } from '../lib/files'
import { useAlive } from '../lib/hooks'
import { prepareUpload } from '../lib/photo'
import type { ChecklistItem, ChecklistResponse, DocumentRead } from '../lib/types'
import { takesMorePages } from '../lib/pages'
import { AddPage } from './AddPage'
import { ErrorNotice, Loading } from './Status'
import { VerifiedTick } from './Toast'
import { PagePicker } from './PagePicker'
import { StatusBadge } from './StatusBadge'
import { checklistStateTone, documentStatusTone } from '../lib/statusTone'

/** Documents are polled while any is being read. An item that needs no checking is never read, so its documents stay "uploaded" and are not polled. */
function itemReading(item: ChecklistItem): boolean {
  return item.needs_verification && item.documents.some((d) => isReading(d.status))
}

function messageOf(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'
}

/**
 * Earlier documents of the customer that may be linked to this item, newest first.
 * Types that need checking: verified documents only. No-check types (photos):
 * any live upload that the backend marks reusable (not archived, rejected or blocked).
 * The list is newest first by first-upload time (the list has no per-version time).
 */
function reuseCandidates(item: ChecklistItem, docs: DocumentRead[]): DocumentRead[] {
  const fits = docs.filter(
    (d) =>
      d.document_type?.id === item.document_type_id &&
      !d.archived_at &&
      !item.documents.some((x) => x.id === d.id) &&
      d.reusable &&
      (item.needs_verification ? d.status === 'verified' : d.status !== 'rejected' && (d.status === 'verified' || d.needs_verification === false)),
  )
  if (item.needs_verification) return fits
  return [...fits].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
}

interface Props {
  jobId: number
  customerId: number
  /** Staff may add documents (false for closed jobs seen by employees). */
  canChange: boolean
  /** True while a file is being sent, so the page can warn before leaving. */
  onBusyChange?: (busy: boolean) => void
}

export function ChecklistPanel({ jobId, customerId, canChange, onBusyChange }: Props) {
  const qc = useQueryClient()
  const [uploading, setUploading] = useState<Record<number, string>>({})
  const [errors, setErrors] = useState<Record<number, string>>({})
  const [timedOut, setTimedOut] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const sending = useRef(new Set<number>())
  const alive = useAlive()

  const checklist = useQuery({
    queryKey: ['job', jobId, 'checklist'],
    queryFn: () => api.get('/api/v1/jobs/{job_id}/checklist', { params: { job_id: jobId } }),
    // Keep checking while any document is being read; stop when done, after a few
    // minutes, or when this panel is closed.
    refetchInterval: (query) => {
      const anyReading = query.state.data?.items.some(itemReading) ?? false
      return anyReading && !timedOut ? pollConfig.ms : false
    },
  })

  const customerDocs = useQuery({
    queryKey: ['customer', customerId, 'documents'],
    queryFn: () => api.get('/api/v1/customers/{customer_id}/documents', { params: { customer_id: customerId } }),
    enabled: canChange,
  })

  const [addingPages, setAddingPages] = useState(0)
  const busy = Object.keys(uploading).length > 0 || addingPages > 0
  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  const reading = checklist.data?.items.some(itemReading) ?? false
  useEffect(() => {
    if (!reading) return
    const t = setTimeout(() => setTimedOut(true), pollConfig.maxMs)
    return () => {
      clearTimeout(t)
      setTimedOut(false)
    }
  }, [reading, attempt])

  // Once reading finishes, the job's own document progress is out of date too.
  const wasReading = useRef(false)
  useEffect(() => {
    if (wasReading.current && !reading) {
      void qc.invalidateQueries({ queryKey: ['job', jobId], exact: true })
      void qc.invalidateQueries({ queryKey: ['jobs'] })
    }
    wasReading.current = reading
  }, [reading, qc, jobId])

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['job', jobId] })
    void qc.invalidateQueries({ queryKey: ['jobs'] })
    void qc.invalidateQueries({ queryKey: ['customer', customerId, 'documents'] })
  }

  const upload = async (item: ChecklistItem, chosen: File | undefined): Promise<boolean> => {
    if (!chosen || sending.current.has(item.id)) return false
    setErrors((e) => ({ ...e, [item.id]: '' }))
    sending.current.add(item.id)
    // Shown (and the row's upload controls hidden) from the moment the file is chosen.
    setUploading((u) => ({ ...u, [item.id]: `Getting ${chosen.name} ready...` }))
    const prepared = await prepareUpload(chosen)
    if (!alive.current) return false
    const file = prepared.file
    const problem = prepared.error ?? (file ? validateUpload(file) : null)
    if (problem || !file) {
      sending.current.delete(item.id)
      setUploading((u) => {
        const rest = { ...u }
        delete rest[item.id]
        return rest
      })
      setErrors((e) => ({ ...e, [item.id]: problem ?? '' }))
      return false
    }
    setUploading((u) => ({ ...u, [item.id]: `Uploading ${file.name}...` }))
    try {
      await uploadDocument(file, {
        customerId,
        jobId,
        checklistItemId: item.id,
        documentTypeId: item.document_type_id,
      })
      setAttempt((n) => n + 1)
      await qc.invalidateQueries({ queryKey: ['job', jobId, 'checklist'] })
      refresh()
      return true
    } catch (err) {
      setErrors((e) => ({ ...e, [item.id]: messageOf(err) }))
      return false
    } finally {
      sending.current.delete(item.id)
      setUploading((u) => {
        const rest = { ...u }
        delete rest[item.id]
        return rest
      })
    }
  }

  const link = useMutation({
    mutationFn: ({ itemId, documentId }: { itemId: number; documentId: number }) =>
      api.post('/api/v1/jobs/{job_id}/checklist/{item_id}/documents', {
        params: { job_id: jobId, item_id: itemId },
        body: { document_id: documentId },
      }),
    onSuccess: (data: ChecklistResponse) => {
      qc.setQueryData(['job', jobId, 'checklist'], data)
      refresh()
    },
  })

  const unlink = useMutation({
    mutationFn: ({ itemId, documentId }: { itemId: number; documentId: number }) =>
      api.delete('/api/v1/jobs/{job_id}/checklist/{item_id}/documents/{document_id}', {
        params: { job_id: jobId, item_id: itemId, document_id: documentId },
      }),
    onSuccess: (data: ChecklistResponse) => {
      qc.setQueryData(['job', jobId, 'checklist'], data)
      refresh()
    },
  })

  if (checklist.isPending) return <Loading label="Loading document checklist..." />
  if (checklist.isError) return <ErrorNotice error={checklist.error} onRetry={() => void checklist.refetch()} />
  const data = checklist.data
  if (data.items.length === 0) {
    return <p className="hint">This service needs no documents.</p>
  }

  return (
    <div>
      <p>
        <strong>
          {data.required_verified} of {data.required_total}
        </strong>{' '}
        required documents ready.{data.complete ? ' The checklist is complete.' : ''}
      </p>
      {reading && (
        <p role="status" className="hint">
          {timedOut
            ? 'Reading is taking longer than usual. You can keep working.'
            : 'Reading documents. You can keep working; this updates by itself.'}{' '}
          {timedOut && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setAttempt((n) => n + 1)
                void checklist.refetch()
              }}
            >
              Check again
            </button>
          )}
        </p>
      )}
      {link.isError && (
        <div role="alert" className="notice notice-error">
          {messageOf(link.error)}
        </div>
      )}
      {unlink.isError && (
        <div role="alert" className="notice notice-error">
          {messageOf(unlink.error)}
        </div>
      )}
      <ul className="plain-list checklist">
        {data.items.map((item) => (
          <ChecklistRow
            key={item.id}
            item={item}
            canChange={canChange}
            uploadingStatus={uploading[item.id]}
            error={errors[item.id]}
            candidates={reuseCandidates(item, customerDocs.data ?? [])}
            linking={link.isPending && link.variables?.itemId === item.id}
            onUpload={(file) => upload(item, file)}
            onReuse={(documentId) => link.mutate({ itemId: item.id, documentId })}
            removing={unlink.isPending}
            onRemove={(documentId) => unlink.mutate({ itemId: item.id, documentId })}
            onPageBusy={(on) => setAddingPages((n) => n + (on ? 1 : -1))}
            onPageAdded={() => {
              setAttempt((n) => n + 1)
              refresh()
            }}
          />
        ))}
      </ul>
    </div>
  )
}

function ChecklistRow({
  item,
  canChange,
  uploadingStatus,
  error,
  candidates,
  linking,
  onUpload,
  onReuse,
  removing,
  onRemove,
  onPageBusy,
  onPageAdded,
}: {
  item: ChecklistItem
  canChange: boolean
  uploadingStatus?: string
  error?: string
  candidates: DocumentRead[]
  linking: boolean
  onUpload: (file: File) => Promise<boolean>
  onReuse: (documentId: number) => void
  removing: boolean
  /** Take a saved document off this job; the customer keeps it. */
  onRemove: (documentId: number) => void
  onPageBusy: (busy: boolean) => void
  onPageAdded: () => void
}) {
  const id = useId()
  const [reuseId, setReuseId] = useState('')
  const [confirmId, setConfirmId] = useState<number | null>(null)
  const canAdd = canChange && (item.allow_multiple || item.documents.length === 0 || item.state === 'rejected')
  // A filled no-check item may take a different file; the backend adds a version or
  // relinks this job to a new document, so other jobs keep the current one.
  const canChangeFile = !canAdd && canChange && !item.needs_verification && item.documents.length > 0
  return (
    <li className="checklist-item">
      <div className="row-between">
        <h3 id={`${id}-title`} style={{ margin: 0 }}>
          {item.document_type_name}
          {!item.is_required && <span className="hint"> (optional)</span>}
        </h3>
        <StatusBadge tone={checklistStateTone(item.state)}>{checklistStateLabel(item.state)}</StatusBadge>
      </div>

      {item.documents.length > 0 && (
        <ul className="plain-list">
          {item.documents.map((d) => (
            <li key={d.id} className="row-between">
              <span>
                {d.filename} <span className="hint">(version {d.current_version})</span>
                {d.from_customer && <span className="hint"> · From the customer&apos;s saved documents</span>}
              </span>
              <span>
                <span role={item.needs_verification && isReading(d.status) ? 'status' : undefined}>
                  <StatusBadge tone={documentStatusTone(d.status, item.needs_verification)}>
                    {item.needs_verification && isReading(d.status) ? `${documentStatusLabel(d.status)}...` : documentStatusText(d.status, item.needs_verification)}
                  </StatusBadge>
                </span>
                {item.needs_verification && d.status === 'verified' && <VerifiedTick />}
                {' '}
                <Link to={reviewPath(d.id)}>
                  {item.needs_verification && d.status === 'needs_review' ? 'Review' : 'View'}
                  <span className="visually-hidden"> {d.filename}</span>
                </Link>
                {canChange && d.can_remove && confirmId !== d.id && (
                  <button type="button" className="btn btn-quiet" onClick={() => setConfirmId(d.id)}>
                    Use a different one<span className="visually-hidden">: {item.document_type_name}</span>
                  </button>
                )}
              </span>
              {canChange && d.can_remove && confirmId === d.id && (
                <span className="inline" role="group" aria-label={`Use a different ${item.document_type_name}`}>
                  <span>Take this one off the job? The customer keeps it, and you add another one here.</span>
                  <button type="button" className="btn" disabled={removing} onClick={() => onRemove(d.id)}>
                    {removing ? 'Removing...' : 'Yes, take it off'}
                  </button>
                  <button type="button" className="btn btn-quiet" disabled={removing} onClick={() => setConfirmId(null)}>
                    Keep it
                  </button>
                </span>
              )}
              {canChange && takesMorePages(item.document_type_code) && confirmId !== d.id && (
                <AddPage doc={d} onBusyChange={onPageBusy} onAdded={onPageAdded} />
              )}
            </li>
          ))}
        </ul>
      )}

      {uploadingStatus && (
        <p role="status" className="hint">
          {uploadingStatus}
        </p>
      )}
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}

      {(canAdd || canChangeFile) && (
        // Hidden (not removed) while a file is being sent, so the pages already chosen are kept if the upload fails.
        <div className="checklist-actions" hidden={!!uploadingStatus}>
          <div className="field">
            <label htmlFor={`${id}-file`}>
              {canChangeFile ? `Upload a different ${item.document_type_name}` : `Upload ${item.document_type_name}`}
            </label>
            <PagePicker
              inputId={`${id}-file`}
              describedBy={`${id}-help`}
              cameraLabel={`Take photo of ${item.document_type_name}`}
              submitLabel="Upload"
              onSubmit={onUpload}
            />
            <span id={`${id}-help`} className="hint">
              {UPLOAD_HINT}
              {canChangeFile && ' Other jobs that use the current photo keep it.'}
            </span>
          </div>
          {canAdd && candidates.length > 0 && (
            <div className="field">
              <label htmlFor={`${id}-reuse`}>{item.needs_verification ? `Reuse a verified ${item.document_type_name}` : `Reuse an earlier ${item.document_type_name}`}</label>
              <div className="inline">
                <select id={`${id}-reuse`} value={reuseId} onChange={(e) => setReuseId(e.target.value)}>
                  <option value="">Choose a document</option>
                  {candidates.map((d) => (
                    <option key={d.id} value={d.id}>
                      {item.needs_verification
                        ? `${d.filename} (verified ${formatDate(d.verified_at)})`
                        : `${d.filename} (first uploaded ${formatDate(d.created_at)})`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn"
                  disabled={!reuseId || linking}
                  onClick={() => {
                    onReuse(Number(reuseId))
                    setReuseId('')
                  }}
                >
                  {linking ? 'Adding...' : 'Use this document'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  )
}
