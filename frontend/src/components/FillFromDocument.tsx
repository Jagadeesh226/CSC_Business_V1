import { useEffect, useRef, useState } from 'react'
import { isLowConfidence, readKindLabel, useDocumentRead, type ReadResult } from '../lib/documentRead'

const ACCEPT_PHOTO_OR_PDF = 'image/*,application/pdf'

/**
 * "Fill from a document": any document (photo or PDF) is read and `onRead`
 * receives what was found and what kind of document it was. Nothing is written
 * to the form here. The document is kept as the new customer's document when the
 * customer is saved with the returned id.
 */
export function FillFromDocument({
  mode = 'person',
  onRead,
  onDiscard,
  onStart,
  onBusyChange,
}: {
  /** `person`: a new customer's form (any document). `vehicle`: the add-vehicle form (a vehicle document). */
  mode?: 'person' | 'vehicle'
  onRead: (read: ReadResult) => void
  /** The person chose not to keep the card. */
  onDiscard: () => void
  /** A new upload is starting: whatever card was read before is no longer the one on screen. */
  onStart?: () => void
  /** True while a card is being sent or read. */
  onBusyChange?: (busy: boolean) => void
}) {
  const vehicle = mode === 'vehicle'
  const noun = vehicle ? 'vehicle document' : 'document'
  const [needCheck, setNeedCheck] = useState(0)
  const { state, start, reset } = useDocumentRead((read) => {
    const f = read.fields
    const values = vehicle ? Object.values(read.vehicleFields ?? {}) : [f.name, f.address, f.date_of_birth, f.gender, f.mobile, f.email]
    setNeedCheck(values.filter((x) => x && x.value.trim() && isLowConfidence(x.confidence)).length)
    onRead(read)
  })
  const pick = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const busy = state.phase === 'uploading' || state.phase === 'reading'
  useEffect(() => {
    onBusyChange?.(busy)
    return () => onBusyChange?.(false)
  }, [busy, onBusyChange])

  const chosen = (file: File | undefined, input: HTMLInputElement) => {
    input.value = ''
    if (file) {
      onStart?.()
      void start(file, vehicle ? 'vehicle' : undefined)
    }
  }

  return (
    <fieldset className="fill-box">
      <legend>{vehicle ? 'Fill from a vehicle document (RC recommended)' : 'Fill from a document (Aadhaar or PAN recommended)'}</legend>
      <p className="hint">
        {vehicle
          ? 'Upload the RC, insurance, PUC, permit, fitness certificate, tax receipt or a vehicle status screenshot (a photo or a PDF). The vehicle details and expiry dates found on it are filled in for you.'
          : 'Upload any document of the customer (a photo or a PDF) and the name, mobile number, address, email, gender and date of birth are filled in for you when they are found on it.'}
      </p>
      <div className="actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => pick.current?.click()}>
          {vehicle ? 'Upload a vehicle document to fill' : 'Upload a document to fill'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => camera.current?.click()}>
          Take a photo of the {noun}
        </button>
      </div>
      <input
        ref={pick}
        type="file"
        className="visually-hidden"
        tabIndex={-1}
        accept={ACCEPT_PHOTO_OR_PDF}
        aria-label={`Choose the ${noun} file`}
        onChange={(e) => chosen(e.target.files?.[0], e.target)}
      />
      <input
        ref={camera}
        type="file"
        className="visually-hidden"
        tabIndex={-1}
        accept={ACCEPT_PHOTO_OR_PDF}
        capture="environment"
        aria-label={`Take a photo of the ${noun}`}
        onChange={(e) => chosen(e.target.files?.[0], e.target)}
      />
      <div role="status" aria-live="polite">
        {state.phase === 'uploading' && (
          <p>
            <progress aria-label="Sending the document" /> Sending the document...
          </p>
        )}
        {state.phase === 'reading' && (
          <p>
            <progress aria-label="Reading the document" /> Reading the document... this can take about 10 seconds.
          </p>
        )}
        {state.phase === 'done' && (
          <p>
            Read as: {readKindLabel(state.type)}. Please check the details below.{needCheck > 0 ? ` ${needCheck} ${needCheck === 1 ? 'value needs' : 'values need'} checking.` : ''} The document will be saved with this {vehicle ? 'vehicle' : 'customer'}.{' '}
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                reset()
                onDiscard()
              }}
            >
              Do not keep the document
            </button>
          </p>
        )}
        {state.phase === 'failed' && <p className="field-error">The document could not be read. Please type the details yourself, or try another photo.</p>}
        {state.phase === 'timeout' && (
          <p className="field-error">Reading is taking too long. Please type the details yourself, or try again in a moment.</p>
        )}
        {state.phase === 'error' && <p className="field-error">{state.message}</p>}
      </div>
    </fieldset>
  )
}
