import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { ApiError } from '../lib/api'
import { ACCEPT, validateUpload } from '../lib/files'
import { Dialog } from './Dialog'
import { TakePhotoButton } from './TakePhotoButton'

/**
 * Asks for a reason (and optionally a replacement file) before a destructive
 * step. Nothing is sent until the person confirms.
 */
export function ReasonDialog({
  title,
  intro,
  reasonLabel,
  submitLabel,
  pendingLabel,
  withFile = false,
  danger = false,
  pending,
  error,
  onSubmit,
  onClose,
}: {
  title: string
  intro: ReactNode
  reasonLabel: string
  submitLabel: string
  pendingLabel: string
  withFile?: boolean
  danger?: boolean
  pending: boolean
  error: unknown
  onSubmit: (reason: string, file: File | undefined) => void
  onClose: () => void
}) {
  const id = useId()
  const [reason, setReason] = useState('')
  const [file, setFile] = useState<File | undefined>()
  // A photo from the camera button (the file input itself then shows nothing chosen).
  const [photo, setPhotoState] = useState<File | undefined>()
  const setPhoto = (f: File) => {
    setFile(f)
    setPhotoState(f)
  }
  const [problem, setProblem] = useState('')
  const [reasonError, setReasonError] = useState('')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (pending) return
    let ok = true
    const trimmed = reason.trim()
    if (!trimmed) {
      setReasonError('Enter a reason.')
      ok = false
    } else setReasonError('')
    if (withFile) {
      const fileProblem = file ? validateUpload(file) : 'Choose the new file.'
      setProblem(fileProblem ?? '')
      if (fileProblem) ok = false
    }
    if (ok) onSubmit(trimmed, file)
  }

  return (
    <Dialog title={title} onClose={() => !pending && onClose()} alert describedBy={`${id}-intro`}>
      <form onSubmit={submit} noValidate>
        <div id={`${id}-intro`} className="notice notice-warning">
          {intro}
        </div>
        {withFile && (
          <div className="field">
            <label htmlFor={`${id}-file`}>New file</label>
            <input
              id={`${id}-file`}
              type="file"
              accept={ACCEPT}
              data-autofocus
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? `${id}-file-error` : `${id}-file-help`}
              onChange={(e) => setFile(e.currentTarget.files?.[0])}
            />
            <TakePhotoButton onFile={(f) => f && setPhoto(f)} label="Take a new photo" />
            {photo && file === photo && <span className="hint" role="status">Photo taken: {photo.name}</span>}
            {problem ? (
              <span id={`${id}-file-error`} className="field-error" role="alert">
                {problem}
              </span>
            ) : (
              <span id={`${id}-file-help`} className="hint">
                JPEG, PNG or PDF, up to 10 MB.
              </span>
            )}
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-reason`}>{reasonLabel}</label>
          <textarea
            id={`${id}-reason`}
            rows={3}
            maxLength={1000}
            value={reason}
            data-autofocus={withFile ? undefined : ''}
            aria-invalid={reasonError ? true : undefined}
            aria-describedby={reasonError ? `${id}-reason-error` : undefined}
            onChange={(e) => setReason(e.target.value)}
          />
          {reasonError && (
            <span id={`${id}-reason-error`} className="field-error" role="alert">
              {reasonError}
            </span>
          )}
        </div>
        {error != null && (
          <div role="alert" className="notice notice-error">
            {error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'}
          </div>
        )}
        <div className="actions">
          <button type="submit" className={danger ? 'btn btn-danger' : 'btn btn-primary'} disabled={pending}>
            {pending ? pendingLabel : submitLabel}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={pending}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  )
}
