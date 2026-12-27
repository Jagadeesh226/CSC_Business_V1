import { useEffect, useRef, useState } from 'react'
import { PagePicker } from './PagePicker'
import { isLowConfidence, isVehiclePaper, readKindLabel, useDocumentRead, type ReadResult } from '../lib/documentRead'

/**
 * "Fill from a document": any document (photo or PDF) is read and `onRead`
 * receives what was found and what kind of document it was. Nothing is written
 * to the form here. The document is kept as the new customer's document when the
 * customer is saved with the returned id.
 */
export function FillFromDocument({
  mode = 'person',
  onRead,
  onUnread,
  onDiscard,
  onStart,
  onBusyChange,
}: {
  /** `person`: a new customer's form (any document). `vehicle`: the add-vehicle form (a vehicle document). */
  mode?: 'person' | 'vehicle'
  /** May answer with how many "Please check" notes are now shown (else the unsure values of this reading are counted). */
  onRead: (read: ReadResult) => number | void
  /** The document reached the server but nothing could be read from it. It can still be saved. */
  onUnread?: (id: number, typeId: number | null) => void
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
    const shown = onRead(read)
    setNeedCheck(typeof shown === 'number' ? shown : values.filter((x) => x && x.value.trim() && isLowConfidence(x.confidence)).length)
  })
  const busy = state.phase === 'uploading' || state.phase === 'reading'
  useEffect(() => {
    onBusyChange?.(busy)
    return () => onBusyChange?.(false)
  }, [busy, onBusyChange])

  // Told once per upload: a new upload always passes through other phases first.
  const unread = useRef(onUnread)
  useEffect(() => {
    unread.current = onUnread
  })
  const unreadId = state.phase === 'failed' || state.phase === 'timeout' ? state.id : state.phase === 'error' ? (state.id ?? null) : null
  const unreadType = state.phase === 'failed' ? state.typeId : null
  useEffect(() => {
    if (unreadId !== null) unread.current?.(unreadId, unreadType)
  }, [unreadId, unreadType])
  const keeps = onUnread !== undefined

  const discard = (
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
  )

  // False when the upload did not go through: the pictures then stay in the tray for another try.
  const chosen = (file: File) => {
    onStart?.()
    return start(file, vehicle ? 'vehicle' : undefined)
  }

  return (
    <fieldset className="fill-box">
      <legend>{vehicle ? 'Fill from a vehicle document (RC recommended)' : 'Fill from a document (Aadhaar, PAN, RC or any other)'}</legend>
      <p className="hint">
        {vehicle
          ? 'Upload the RC, insurance, PUC, permit, fitness certificate, tax receipt or a vehicle status screenshot (a photo or a PDF). The vehicle details and expiry dates found on it are filled in for you.'
          : 'A photo or a PDF. The details found on it are filled in for you.'}
      </p>
      <PagePicker
        trigger={vehicle ? 'Upload a vehicle document to fill' : 'Upload a document to fill'}
        inputLabel={`Choose the ${noun} file`}
        cameraLabel={`Take a photo of the ${noun}`}
        submitLabel="Read the document"
        disabled={busy}
        moreAfter={state.phase === 'done' || unreadId !== null}
        onSubmit={(file) => chosen(file)}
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
            Read as: {readKindLabel(state.type)}. Please check the details below.{needCheck > 0 ? ` ${needCheck} ${needCheck === 1 ? 'value needs' : 'values need'} checking.` : ''}
            {!vehicle && isVehiclePaper(state.type) ? ' The name is the vehicle owner\u2019s.' : ''}
            {!vehicle && state.type === 'rc' ? ' The vehicle is added to the customer too.' : ''} The document will be saved with this {vehicle ? 'vehicle' : 'customer'}.{' '}
            {discard}
          </p>
        )}
        {state.phase === 'failed' && <p className="field-error">The document could not be read. Please type the details yourself, or try another photo.</p>}
        {state.phase === 'timeout' && (
          <p className="field-error">Reading is taking too long. Please type the details yourself, or try again in a moment.</p>
        )}
        {state.phase === 'error' && <p className="field-error">{state.message}</p>}
        {keeps && unreadId !== null && (
          <p>
            The picture will still be saved with this customer. {discard}
          </p>
        )}
      </div>
    </fieldset>
  )
}
