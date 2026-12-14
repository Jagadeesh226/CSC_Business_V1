import { isLowConfidence } from '../lib/documentRead'

export interface ReadValue {
  /** Exactly what was read from the document. */
  value: string
  confidence: number | null
  /** True once the value was put in the field. */
  applied: boolean
}

/**
 * Under a field that the document filled in (or could have): says so, marks values
 * read with low confidence as "Please check", and offers "Use this" when the
 * person had already typed something different.
 */
export function ReadNote({
  read,
  current,
  display,
  label,
  onUse,
}: {
  read: ReadValue | undefined
  current: string
  /** The read value as people read it (a date written 21-11-1990, a gender as Male). */
  display: string
  label: string
  onUse: () => void
}) {
  if (!read) return null
  const same = current.trim().toLowerCase() === read.value.trim().toLowerCase()
  const low = isLowConfidence(read.confidence)
  if (same) {
    return low ? (
      <p className="read-note read-note-check">
        <span aria-hidden="true">⚠ </span>Please check: {label} was read from the document but may be wrong.
      </p>
    ) : (
      <p className="read-note hint">{label} filled in from the document.</p>
    )
  }
  if (read.applied) return null // typed over after it was filled in
  return (
    <p className={`read-note${low ? ' read-note-check' : ''}`}>
      {low && (
        <>
          <span aria-hidden="true">⚠ </span>Please check:{' '}
        </>
      )}
      The document says {label}: <strong>{display}</strong>{' '}
      <button type="button" className="btn btn-quiet" onClick={onUse}>
        Use this{' '}
        <span className="visually-hidden">{label} from the document</span>
      </button>
    </p>
  )
}
