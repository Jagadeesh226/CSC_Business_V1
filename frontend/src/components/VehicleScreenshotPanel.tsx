import { useEffect, useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { ApiError, api } from '../lib/api'
import { isProcessing, pollConfig, uploadDocument } from '../lib/documents'
import { validateUpload, ACCEPT } from '../lib/files'
import { prepareUpload } from '../lib/photo'
import { useAlive } from '../lib/hooks'
import { UPLOAD_KINDS, readingKindLabel, typeForKind, type UploadKind } from '../lib/vehicles'
import type { IntakeRead, Vehicle } from '../lib/types'
import { VehicleIntakePanel } from './VehicleIntakePanel'
import { ErrorNotice } from './Status'
import { Help } from './Help'

// Any picture (a gallery or WhatsApp screenshot); one that is not PNG or JPEG is turned into JPEG. No PDFs.
const SCREENSHOT_ACCEPT = 'image/*,.png,.jpg,.jpeg,.webp'
const SCREENSHOT_TYPES = new Set(['image/png', 'image/jpeg'])
const SCREENSHOT_NAME = /\.(png|jpe?g)$/i
const MAX_BYTES = 10 * 1024 * 1024

function screenshotProblem(file: File): string | null {
  const typeOk = file.type ? SCREENSHOT_TYPES.has(file.type) : SCREENSHOT_NAME.test(file.name)
  if (!typeOk || !SCREENSHOT_NAME.test(file.name)) return `"${file.name}" is not allowed. Choose a PNG or JPEG picture (a phone screenshot).`
  if (file.size === 0) return `"${file.name}" is empty.`
  if (file.size > MAX_BYTES) return `"${file.name}" is larger than 10 MB. Choose a smaller file.`
  return null
}

/** One button on the vehicle page: upload a vehicle document (RC, screenshot, insurance, ...), then check and save what was read. */
export function VehicleScreenshotPanel({ vehicle }: { vehicle: Vehicle }) {
  const isAdmin = useMe().data?.role === 'admin'
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [documentId, setDocumentId] = useState<number | null>(null)
  const [kind, setKind] = useState<UploadKind>('registration_certificate')
  const [sentKind, setSentKind] = useState<UploadKind>('registration_certificate')
  const kindId = useId()
  const screenshot = kind === 'vehicle_status_screenshot'

  const types = useQuery({
    queryKey: ['document-types', 'active'],
    queryFn: () => api.get('/api/v1/document-types', { query: { active: true } }),
  })
  const typeId = typeForKind(types.data, kind)?.id
  const kindLabel = UPLOAD_KINDS.find((k) => k.kind === kind)?.label ?? ''

  const alive = useAlive()
  // One file at a time, from the moment it is chosen; the kind select is locked meanwhile.
  const working = useRef(false)

  const onFile = async (chosen: File | undefined) => {
    if (!chosen || working.current || typeId === undefined) return
    working.current = true
    setError('')
    setBusy(`Getting ${chosen.name} ready...`)
    // A status screenshot is read field by field: it is only made smaller when over 10 MB.
    const prepared = await prepareUpload(chosen, screenshot ? 'screenshot' : 'document')
    if (!alive.current) return
    const file = prepared.file
    const problem = prepared.error ?? (file ? (screenshot ? screenshotProblem(file) : validateUpload(file)) : null)
    if (problem || !file) {
      working.current = false
      setBusy('')
      setError(problem ?? '')
      if (input.current) input.current.value = ''
      return
    }
    setBusy(`Uploading ${file.name}...`)
    try {
      const uploaded = await uploadDocument(file, { customerId: vehicle.customer.id, documentTypeId: typeId })
      setSentKind(kind)
      setDocumentId(uploaded.id)
    } catch (err) {
      setError(err instanceof ApiError ? (err.kind === 'forbidden' && err.detail ? err.detail : err.message) : 'Something went wrong. Please try again.')
    } finally {
      working.current = false
      setBusy('')
      if (input.current) input.current.value = ''
    }
  }

  return (
    <section className="section" aria-labelledby="screenshot-heading">
      <div className="title-help">
        <h2 id="screenshot-heading">Update from a vehicle document</h2>
        <Help label="What can I upload?">
          <p>
            Upload the vehicle&apos;s RC, insurance, PUC, permit, fitness certificate or tax receipt, or a screenshot of the vehicle in your vehicle-search app. The
            dates and details are read for you to check.
          </p>
        </Help>
      </div>
      <div className="field">
        <label htmlFor={kindId}>Document kind</label>
        <select id={kindId} value={kind} disabled={busy !== ''} onChange={(e) => setKind(e.target.value as UploadKind)}>
          {UPLOAD_KINDS.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </select>
      </div>
      <div className="actions">
        <button type="button" className="btn btn-primary" disabled={busy !== '' || typeId === undefined} onClick={() => input.current?.click()}>
          Upload vehicle document
        </button>
        <input
          ref={input}
          type="file"
          accept={screenshot ? SCREENSHOT_ACCEPT : ACCEPT}
          className="visually-hidden"
          tabIndex={-1}
          aria-label={screenshot ? 'Vehicle document file (PNG or JPEG)' : 'Vehicle document file (PDF, PNG or JPEG)'}
          onChange={(e) => void onFile(e.currentTarget.files?.[0])}
        />
      </div>
      {types.isError && <ErrorNotice error={types.error} onRetry={() => void types.refetch()} />}
      {types.isSuccess && typeId === undefined && (
        <p className="hint">
          {kindLabel} documents are not set up yet.
          {isAdmin ? ' Set the vehicle role on a document type in Service catalogue.' : ' Ask an admin to set them up.'}
        </p>
      )}
      {busy && <p role="status" className="hint">{busy}</p>}
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
      {documentId !== null && <ScreenshotReading documentId={documentId} vehicleId={vehicle.id} noun={sentKind === 'vehicle_status_screenshot' ? 'screenshot' : 'document'} />}
      <OpenReadings vehicle={vehicle} skip={documentId} />
    </section>
  )
}

const plain = (s: string | null | undefined) => (s ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()

/** Unsaved readings (any vehicle document) of this customer that belong to this vehicle, still waiting for a person. */
function OpenReadings({ vehicle, skip }: { vehicle: Vehicle; skip: number | null }) {
  const queue = useQuery({
    queryKey: ['review-queue', { readingsOf: vehicle.customer.id }],
    queryFn: () => api.get('/api/v1/review-queue', { query: { vehicle_readings: true, customer_id: vehicle.customer.id, page_size: 20 } }),
  })
  const items = (queue.data?.items ?? []).filter((i) => i.document_id !== skip)
  if (items.length === 0) return null
  return (
    <div>
      <h3>Earlier readings waiting for you</h3>
      {items.map((i) => (
        <OpenReading key={i.document_id} documentId={i.document_id} vehicle={vehicle} />
      ))}
    </div>
  )
}

function OpenReading({ documentId, vehicle }: { documentId: number; vehicle: Vehicle }) {
  const intake = useQuery({
    queryKey: ['document', documentId, 'intake'],
    queryFn: async (): Promise<IntakeRead | null> => {
      try {
        return await api.get('/api/v1/documents/{document_id}/vehicle-intake', { params: { document_id: documentId } })
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null
        throw err
      }
    },
    retry: false,
  })
  const r = intake.data
  if (!r) return null
  const number = r.check_fields.find((c) => c.key === 'registration_number')?.read_value
  const mine = r.vehicle ? r.vehicle.id === vehicle.id : !!number && plain(number) === plain(vehicle.registration_number)
  if (!mine || r.status === 'resolved' || r.status === 'no_changes' || r.status === 'mismatch') return null
  return (
    <div>
      <p className="hint">{readingKindLabel(r.kind)}</p>
      <ScreenshotReading documentId={documentId} vehicleId={vehicle.id} noun={r.kind === 'vehicle_status_screenshot' ? 'screenshot' : 'document'} />
    </div>
  )
}

function ScreenshotReading({ documentId, vehicleId, noun }: { documentId: number; vehicleId: number; noun: 'screenshot' | 'document' }) {
  const [started, setStarted] = useState(() => Date.now())
  const [timedOut, setTimedOut] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setTimedOut(true), pollConfig.maxMs)
    return () => clearTimeout(t)
  }, [started])
  const withinPolling = () => Date.now() - started < pollConfig.maxMs
  const doc = useQuery({
    queryKey: ['document', documentId],
    queryFn: () => api.get('/api/v1/documents/{document_id}', { params: { document_id: documentId } }),
    refetchInterval: (q) => (q.state.data && isProcessing(q.state.data.status) && withinPolling() ? pollConfig.ms : false),
  })
  const ocr = useQuery({
    queryKey: ['document', documentId, 'ocr'],
    queryFn: () => api.get('/api/v1/documents/{document_id}/ocr', { params: { document_id: documentId } }),
    enabled: doc.isSuccess,
    refetchInterval: (q) => {
      const d = q.state.data
      return d && (d.ocr_status === 'pending' || d.ocr_status === 'not_started' || isProcessing(d.document_status)) && withinPolling() ? pollConfig.ms : false
    },
  })

  if (doc.isError) return <ErrorNotice error={doc.error} onRetry={() => void doc.refetch()} />
  if (ocr.isError) return <ErrorNotice error={ocr.error} onRetry={() => void ocr.refetch()} />
  const done = ocr.data?.ocr_status === 'completed' && ocr.data.document_version === doc.data?.current_version
  const failed = ocr.data?.ocr_status === 'failed'
  const stillReading = !done && !failed && timedOut
  const retry = () => {
    setTimedOut(false)
    setStarted(Date.now())
    void doc.refetch()
    void ocr.refetch()
  }
  return (
    <div>
      {!done && !failed && !stillReading && (
        <p role="status" className="hint">
          Reading the {noun}...
        </p>
      )}
      {stillReading && (
        <div role="status">
          <p className="hint">Still reading. Try again in a minute.</p>
          <button type="button" className="btn" onClick={retry}>
            Check again
          </button>
        </div>
      )}
      {failed && (
        <p role="alert" className="notice notice-error">
          The {noun} could not be read{ocr.data?.failure_reason ? `: ${ocr.data.failure_reason}` : '.'} Try a clearer {noun === 'screenshot' ? 'screenshot' : 'photo or file'}.
        </p>
      )}
      {doc.data && <VehicleIntakePanel key={`${doc.data.id}-${doc.data.current_version}`} doc={doc.data} enabled={done} vehicleId={vehicleId} />}
    </div>
  )
}
