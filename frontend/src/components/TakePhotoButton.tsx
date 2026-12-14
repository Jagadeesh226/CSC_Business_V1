import { useRef } from 'react'
import { Icon } from './Icon'

/** Photos straight from the camera (phones and tablets save them as JPEG). */
export const CAMERA_ACCEPT = 'image/jpeg,image/png'

/**
 * "Take photo" next to a file picker: on phones and tablets it opens the camera
 * (the picker beside it still chooses an existing file or PDF). Hidden on
 * computers with a mouse, where there is usually no camera to point at a paper.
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
  return (
    <span className="take-photo">
      <button type="button" className="btn" disabled={disabled} onClick={() => input.current?.click()}>
        <Icon name="camera" />
        {label}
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
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          onFile(file)
        }}
      />
    </span>
  )
}
