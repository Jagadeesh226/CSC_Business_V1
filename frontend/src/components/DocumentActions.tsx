import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { downloadUrl, invalidateDocument } from '../lib/documents'
import type { DocumentDetail, DocumentRead } from '../lib/types'
import { ARCHIVE_REASONS, REPLACE_REASONS } from '../lib/suggestions'
import { ReasonDialog } from './ReasonDialog'

type DocLike = Pick<DocumentRead, 'id' | 'customer_id' | 'job_ids' | 'filename' | 'current_version' | 'archived_at'>

/** Download, replace (new version) and archive (admins) for one document. */
export function DocumentActions({
  doc,
  isAdmin,
  version,
  readOnly = false,
  noCheck = false,
  onChanged,
}: {
  doc: DocLike
  isAdmin: boolean
  /** Download this version instead of the current one. */
  version?: number
  /** Every job using this document was cancelled: download only. */
  readOnly?: boolean
  /** The type needs no checking: a new file is simply received. */
  noCheck?: boolean
  onChanged?: (updated: DocumentDetail) => void
}) {
  const qc = useQueryClient()
  const [dialog, setDialog] = useState<'replace' | 'archive' | null>(null)
  const [done, setDone] = useState('')

  const finish = (message: string, updated: DocumentDetail) => {
    setDialog(null)
    setDone(message)
    void invalidateDocument(qc, doc)
    onChanged?.(updated)
  }

  const replace = useMutation({
    mutationFn: ({ reason, file }: { reason: string; file: File }) => {
      const form = new FormData()
      form.append('file', file)
      form.append('change_reason', reason)
      return api.postForm('/api/v1/documents/{document_id}/versions', { params: { document_id: doc.id }, form })
    },
    onSuccess: (d) => finish(noCheck ? 'New file uploaded.' : 'New file uploaded. The document needs to be checked again.', d),
  })
  const archive = useMutation({
    mutationFn: (reason: string) =>
      api.post('/api/v1/documents/{document_id}/archive', { params: { document_id: doc.id }, body: { reason } }),
    onSuccess: (d) => finish('Document archived.', d),
  })

  const open = (which: 'replace' | 'archive') => {
    setDone('')
    replace.reset()
    archive.reset()
    setDialog(which)
  }

  return (
    <>
      <span className="doc-actions">
        <a className="btn" href={downloadUrl(doc.id, version)} download>
          Download<span className="visually-hidden"> {doc.filename}</span>
        </a>
        {!readOnly && !doc.archived_at && (
          <button type="button" className="btn" onClick={() => open('replace')}>
            Replace<span className="visually-hidden"> {doc.filename}</span>
          </button>
        )}
        {isAdmin && !readOnly && !doc.archived_at && (
          <button type="button" className="btn btn-danger" onClick={() => open('archive')}>
            Archive<span className="visually-hidden"> {doc.filename}</span>
          </button>
        )}
      </span>
      <p role="status" className="hint">
        {done}
      </p>
      {dialog === 'replace' && (
        <ReasonDialog
          title="Replace file"
          intro={
            <>
              This uploads a new version of <strong>{doc.filename}</strong>. The document will no longer be verified
              and has to be checked again. The earlier version is kept.
            </>
          }
          reasonLabel="Why is the file being replaced?"
          suggestions={REPLACE_REASONS}
          submitLabel="Replace file"
          pendingLabel="Uploading..."
          withFile
          pending={replace.isPending}
          error={replace.error}
          onSubmit={(reason, file) => file && replace.mutate({ reason, file })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'archive' && (
        <ReasonDialog
          title="Archive document"
          intro={
            <>
              <strong>{doc.filename}</strong> will be archived. Documents are never deleted, but an archived document
              can no longer be used or changed.
            </>
          }
          reasonLabel="Why is it being archived?"
          suggestions={ARCHIVE_REASONS}
          submitLabel="Archive document"
          pendingLabel="Archiving..."
          danger
          pending={archive.isPending}
          error={archive.error}
          onSubmit={(reason) => archive.mutate(reason)}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  )
}
