import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { invalidateDocument, reviewErrorMessage } from '../lib/documents'
import type { DocumentDetail } from '../lib/types'
import { PagePicker } from './PagePicker'

/**
 * "Add another page" for a document that was already uploaded: the back of a card
 * remembered afterwards. The page goes into the same document, which is read again.
 */
export function AddPage({
  doc,
  onAdded,
  onBusyChange,
}: {
  /** `current_version`: the one the person sees; a newer one is never added to by mistake. */
  doc: { id: number; filename: string; current_version: number }
  onAdded?: (updated: DocumentDetail) => void
  /** True while a page is being sent. */
  onBusyChange?: (busy: boolean) => void
}) {
  const qc = useQueryClient()
  const [done, setDone] = useState(false)
  const add = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      form.append('document_version', String(doc.current_version))
      return api.postForm('/api/v1/documents/{document_id}/pages', { params: { document_id: doc.id }, form })
    },
    onSuccess: (updated) => {
      setDone(true)
      qc.setQueryData(['document', doc.id], updated)
      void invalidateDocument(qc, updated)
      onAdded?.(updated)
    },
    onError: (err) => {
      // Someone uploaded a newer version meanwhile: show it.
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: ['document', doc.id] })
    },
  })
  const busy = add.isPending
  const tell = useRef(onBusyChange)
  useEffect(() => {
    tell.current = onBusyChange
  })
  // True once when it starts, false once when it ends (or the row goes away).
  useEffect(() => {
    if (!busy) return
    tell.current?.(true)
    return () => tell.current?.(false)
  }, [busy])

  return (
    <div className="add-page">
      <PagePicker
        trigger="Add another page"
        triggerFor={`to ${doc.filename}`}
        triggerClassName="btn"
        inputLabel={`Choose another page for ${doc.filename}`}
        cameraLabel="Take photo of the next page"
        submitLabel="Add to this document"
        hint={false}
        extra
        disabled={busy}
        onSubmit={async (file) => {
          setDone(false)
          try {
            await add.mutateAsync(file)
            return true
          } catch {
            return false // the message is shown below; the pages stay for another try
          }
        }}
      />
      <p role="status" className="hint add-page-status">
        {busy ? 'Adding the page...' : done ? 'Page added.' : ''}
      </p>
      {add.isError && (
        <p role="alert" className="field-error">
          {reviewErrorMessage(add.error)}
        </p>
      )}
    </div>
  )
}
