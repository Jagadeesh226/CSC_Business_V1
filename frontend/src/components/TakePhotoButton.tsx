import { useRef, useState } from 'react'
import { MAX_UPLOAD_BYTES } from '../lib/files'
import { shrinkPhoto } from '../lib/photo'
import { Icon } from './Icon'

/** Photos straight from the camera (phones and tablets save them as JPEG). */
export const CAMERA_ACCEPT = 'image/jpeg,image/png'

export const PHOTO_TOO_LARGE = 'This photo is still larger than 10 MB after shrinking it. Set the camera to a lower resolution and take it again.'

/**
 * "Take photo" next to a file picker: on phones and tablets it opens the camera
 * (the picker beside it still chooses an existing file or PDF). Shown only
 * where there is a touch screen. Big camera photos are shrunk before they are
 * handed over, so they fit under the upload limit.
 */
export function TakePhotoButton({
  onFile,
  disabled = false,
  label = 'Take photo',
}: {
  onFile: (file: File | undefined) => void
  disabled?: boolean
  label?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const [preparing, setPreparing] = useState(false)
  const [problem, setProblem] = useState('')
  return (
    <span className="take-photo">
      <button type="button" className="btn" disabled={disabled || preparing} onClick={() => input.current?.click()}>
        <Icon name="camera" />
        {preparing ? 'Preparing photo...' : label}
      </button>
      <input
        ref={input}
        type="file"
        accept={CAMERA_ACCEPT}
        capture="environment"
        // Never shown: the button above opens it (a hidden file input still opens when clicked from code).
        hidden
        tabIndex={-1}
        disabled={disabled}
        onChange={async (e) => {
          const taken = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          setProblem('')
          if (!taken) return onFile(undefined)
          setPreparing(true)
          const file = await shrinkPhoto(taken)
          setPreparing(false)
          if (file.size > MAX_UPLOAD_BYTES) {
            setProblem(PHOTO_TOO_LARGE)
            return
          }
          onFile(file)
        }}
      />
      {problem && (
        <span role="alert" className="field-error">
          {problem}
        </span>
      )}
    </span>
  )
}
