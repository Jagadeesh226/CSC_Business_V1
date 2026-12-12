import { useEffect, useRef, useState } from 'react'
import { CARD_LABEL, isLowConfidence, useDocumentRead, type CardType, type ReadFields } from '../lib/documentRead'

const ACCEPT_PHOTO_OR_PDF = 'image/*,application/pdf'

/**
 * "Upload Aadhaar / PAN to fill": the card is read and `onRead` receives what was
 * found. Nothing is written to the form here. The card is kept as the new
 * customer's document when the customer is saved with the returned id.
 */
export function FillFromDocument({
  onRead,
  onDiscard,
  onStart,
  onBusyChange,
}: {
  onRead: (read: { id: number; type: CardType; fields: ReadFields }) => void
  /** The person chose not to keep the card. */
  onDiscard: () => void
  /** A new upload is starting: whatever card was read before is no longer the one on screen. */
  onStart?: () => void
  /** True while a card is being sent or read. */
  onBusyChange?: (busy: boolean) => void
}) {
  const [type, setType] = useState<CardType>('aadhaar')
  const [needCheck, setNeedCheck] = useState(0)
  const { state, start, reset } = useDocumentRead((read) => {
    const f = read.fields
    setNeedCheck([f.name, f.address, f.date_of_birth, f.gender].filter((x) => x && x.value.trim() && isLowConfidence(x.confidence)).length)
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
      void start(file, type)
    }
  }

  return (
    <fieldset className="fill-box">
      <legend>Fill from a card (optional)</legend>
      <p className="hint">Upload the customer&apos;s Aadhaar or PAN card and the name, address, date of birth and gender are filled in for you.</p>
      <div className="radio-group" role="radiogroup" aria-label="Which card">
        {(['aadhaar', 'pan'] as const).map((t) => (
          <label key={t} className="radio-big">
            <input type="radio" name="card-type" value={t} checked={type === t} disabled={busy} onChange={() => setType(t)} />
            {CARD_LABEL[t]} card
          </label>
        ))}
      </div>
      <div className="actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => pick.current?.click()}>
          Upload Aadhaar / PAN to fill
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => camera.current?.click()}>
          Take a photo of the card
        </button>
      </div>
      <input
        ref={pick}
        type="file"
        className="visually-hidden"
        tabIndex={-1}
        accept={ACCEPT_PHOTO_OR_PDF}
        aria-label="Choose the card file"
        onChange={(e) => chosen(e.target.files?.[0], e.target)}
      />
      <input
        ref={camera}
        type="file"
        className="visually-hidden"
        tabIndex={-1}
        accept={ACCEPT_PHOTO_OR_PDF}
        capture="environment"
        aria-label="Take a photo of the card"
        onChange={(e) => chosen(e.target.files?.[0], e.target)}
      />
      <div role="status" aria-live="polite">
        {state.phase === 'uploading' && (
          <p>
            <progress aria-label="Sending the card" /> Sending the card...
          </p>
        )}
        {state.phase === 'reading' && (
          <p>
            <progress aria-label="Reading the card" /> Reading the card... this can take about 10 seconds.
          </p>
        )}
        {state.phase === 'done' && (
          <p>
            {CARD_LABEL[state.type]} card read. Please check the details below.{needCheck > 0 ? ` ${needCheck} ${needCheck === 1 ? 'value needs' : 'values need'} checking.` : ''} The card will be saved with this customer.{' '}
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                reset()
                onDiscard()
              }}
            >
              Do not keep the card
            </button>
          </p>
        )}
        {state.phase === 'failed' && <p className="field-error">The card could not be read. Please type the details yourself, or try another photo.</p>}
        {state.phase === 'timeout' && (
          <p className="field-error">Reading is taking too long. Please type the details yourself, or try again in a moment.</p>
        )}
        {state.phase === 'error' && <p className="field-error">{state.message}</p>}
      </div>
    </fieldset>
  )
}
