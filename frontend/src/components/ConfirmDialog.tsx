import { useId, type ReactNode } from 'react'
import { ApiError } from '../lib/api'
import { Dialog } from './Dialog'

/** A yes/no question before a step that changes something others rely on. Nothing is sent until the person confirms. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  pendingLabel,
  danger = false,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  title: string
  children: ReactNode
  confirmLabel: string
  pendingLabel: string
  danger?: boolean
  pending: boolean
  error: unknown
  onConfirm: () => void
  onClose: () => void
}) {
  const id = useId()
  return (
    <Dialog title={title} onClose={() => !pending && onClose()} alert describedBy={`${id}-text`}>
      <div id={`${id}-text`} className={danger ? 'notice notice-warning' : 'notice'}>
        {children}
      </div>
      {error != null && (
        <div role="alert" className="notice notice-error">
          {error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'}
        </div>
      )}
      <div className="actions">
        <button type="button" className={danger ? 'btn btn-danger' : 'btn btn-primary'} disabled={pending} onClick={onConfirm} data-autofocus>
          {pending ? pendingLabel : confirmLabel}
        </button>
        <button type="button" className="btn" onClick={onClose} disabled={pending}>
          Cancel
        </button>
      </div>
    </Dialog>
  )
}
