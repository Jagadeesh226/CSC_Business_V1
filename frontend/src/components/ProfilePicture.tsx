import { useId, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { MAX_UPLOAD_BYTES } from '../lib/files'
import { useAlive } from '../lib/hooks'
import { prepareUpload } from '../lib/photo'
import type { Customer } from '../lib/types'
import { CustomerPhoto } from './CustomerPhoto'
import { Dialog } from './Dialog'
import { Icon } from './Icon'
import { TakePhotoButton } from './TakePhotoButton'

const NOT_A_PICTURE = "That file can't be used. Choose a picture (JPG or PNG)."
const TOO_BIG = 'That picture is too big. Choose a smaller one.'

function wording(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Something went wrong. Please try again.'
  if (err.status === 413) return TOO_BIG
  if (err.status === 422) return NOT_A_PICTURE
  return err.message
}

/** The picture at the top of the customer page. Tapping it opens the window to change or remove it. */
export function ProfilePicture({ customer }: { customer: Customer }) {
  const [open, setOpen] = useState(false)
  const has = customer.photo_version != null
  return (
    <div className="profile-picture">
      <button type="button" className="photo-button" onClick={() => setOpen(true)}>
        <CustomerPhoto id={customer.id} version={customer.photo_version} size="lg" />
        <span className="photo-badge">
          <Icon name="camera" />
        </span>
        <span className="visually-hidden">{has ? 'Change profile picture' : 'Add profile picture'}</span>
      </button>
      <p role="status" className="hint">
        {customer.photo_pending ? 'Looking for the photo on the document...' : ''}
      </p>
      {open && <PictureDialog customer={customer} onClose={() => setOpen(false)} />}
    </div>
  )
}

function PictureDialog({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const qc = useQueryClient()
  const alive = useAlive()
  const input = useRef<HTMLInputElement>(null)
  const problemId = useId()
  const [preparing, setPreparing] = useState(false)
  const [problem, setProblem] = useState('')
  const has = customer.photo_version != null

  const saved = (c: Customer) => {
    qc.setQueryData(['customer', customer.id], c)
    void qc.invalidateQueries({ queryKey: ['customers'] })
    void qc.invalidateQueries({ queryKey: ['customer', customer.id, 'activity'] })
    onClose()
  }
  const failed = (err: unknown) => setProblem(wording(err))
  const params = { customer_id: customer.id }
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return api.putForm('/api/v1/customers/{customer_id}/photo', { params, form })
    },
    onSuccess: saved,
    onError: failed,
  })
  const remove = useMutation({
    mutationFn: () => api.delete('/api/v1/customers/{customer_id}/photo', { params }),
    onSuccess: saved,
    onError: failed,
  })
  const busy = preparing || upload.isPending || remove.isPending

  const choose = async (chosen: File | undefined) => {
    if (!chosen || busy) return
    setProblem('')
    setPreparing(true)
    // Big phone photos are made smaller, and other kinds of picture are turned into JPEG.
    const prepared = await prepareUpload(chosen, 'camera')
    if (!alive.current) return
    setPreparing(false)
    if (!prepared.file || !prepared.file.type.startsWith('image/')) return setProblem(NOT_A_PICTURE)
    if (prepared.file.size > MAX_UPLOAD_BYTES) return setProblem(TOO_BIG)
    upload.mutate(prepared.file)
  }

  return (
    <Dialog title="Profile picture" onClose={onClose} className="picture-dialog">
      <CustomerPhoto id={customer.id} version={customer.photo_version} size="xl" />
      <p className="picture-name">{customer.name}</p>
      <div className="actions">
        <button
          type="button"
          className="btn btn-primary"
          data-autofocus
          disabled={busy}
          aria-describedby={problem ? problemId : undefined}
          onClick={() => input.current?.click()}
        >
          {has ? 'Choose another picture' : 'Choose picture'}
        </button>
        <input
          ref={input}
          type="file"
          accept="image/*"
          aria-label="Picture file"
          hidden
          tabIndex={-1}
          onChange={(e) => {
            void choose(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <TakePhotoButton disabled={busy} onFile={(file) => void choose(file)} />
        {has && (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => remove.mutate()}>
            Remove
          </button>
        )}
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
      {busy && (
        <p role="status" className="hint">
          {remove.isPending ? 'Removing...' : 'Saving the picture...'}
        </p>
      )}
      {problem && !busy && (
        <div role="alert" id={problemId} className="notice notice-error">
          {problem}
        </div>
      )}
    </Dialog>
  )
}
