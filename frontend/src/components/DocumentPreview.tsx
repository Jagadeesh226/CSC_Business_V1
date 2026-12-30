import { useEffect, useState } from 'react'
import { getBlob, patience } from '../lib/api'
import { downloadUrl } from '../lib/documents'
import type { DocumentDetail } from '../lib/types'
import { Icon } from './Icon'
import { useSlow } from '../lib/useSlow'

/**
 * The file itself. The address needs the signed-in session and is never
 * cached, so it is safe to show but cannot be shared as a link.
 */
export function DocumentPreview({ doc }: { doc: DocumentDetail }) {
  const [chosen, setChosen] = useState<number | null>(null)
  const version = chosen ?? doc.current_version
  const meta = doc.versions.find((v) => v.version === version)
  const type = meta?.content_type ?? doc.content_type ?? ''
  const isImage = type.startsWith('image/')
  const isPdf = type === 'application/pdf'
  const name = `Preview of ${doc.filename}, version ${version}`
  // What is being shown: this version of this document, asked for this many times.
  const [round, setRound] = useState(0)
  const wanted = `${doc.id}/${version}/${round}`

  // The file is fetched with the session and shown from a local address, for three reasons: a download
  // that got stuck is noticed and asked for again, leaving the document stops it, and Chromium does not
  // draw a PDF whose own response says "sandbox". Every fetch has its own address, so a browser (Safari)
  // cannot show the old picture when a new version replaces it.
  // The server sends the pages of a PDF as one light picture, or the PDF itself when it cannot draw it.
  const [file, setFile] = useState<{ wanted: string; url: string | null; picture: boolean } | null>(null)
  useEffect(() => {
    if (!isImage && !isPdf) return
    let url: string | null = null
    const ctl = new AbortController()
    getBlob('/api/v1/documents/{document_id}/preview', {
      params: { document_id: doc.id },
      query: { version },
      signal: ctl.signal,
      quietMs: patience.previewMs,
    })
      .then((blob) => {
        if (ctl.signal.aborted) return
        const picture = isImage || blob.type.startsWith('image/')
        url = URL.createObjectURL(picture ? blob : new Blob([blob], { type: 'application/pdf' }))
        setFile({ wanted, url, picture })
      })
      .catch(() => {
        if (!ctl.signal.aborted) setFile({ wanted, url: null, picture: false })
      })
    return () => {
      ctl.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [isImage, isPdf, doc.id, version, wanted])
  const now = file?.wanted === wanted ? file : null
  const waiting = (isImage || isPdf) && !now
  const slow = useSlow(waiting)
  // Arrived, but the browser cannot draw it.
  const [broken, setBroken] = useState('')
  const failed = now !== null && (!now.url || broken === wanted)

  const [large, setLarge] = useState(false)
  const isPicture = now !== null && now.picture && !failed

  return (
    <section aria-label="Document preview" className="preview">
      {doc.versions.length > 1 && (
        <div className="field">
          <label htmlFor="version-select">Version</label>
          <select
            id="version-select"
            value={version}
            onChange={(e) => setChosen(Number(e.target.value))}
          >
            {[...doc.versions]
              .sort((a, b) => b.version - a.version)
              .map((v) => (
                <option key={v.version} value={v.version}>
                  Version {v.version}
                  {v.version === doc.current_version ? ' (current)' : ''}
                  {v.change_reason ? `: ${v.change_reason}` : ''}
                </option>
              ))}
          </select>
        </div>
      )}
      {version !== doc.current_version && (
        <p role="status" className="notice notice-warning">
          This is an older version. Review applies to the current version.
        </p>
      )}
      <div className={large && isPicture ? 'preview-frame is-large' : 'preview-frame'}>
        {waiting && <p role="status">{slow ? 'Slow internet. The document is still loading.' : 'Loading the preview...'}</p>}
        {isPicture && <img src={now.url ?? ''} alt={name} onError={() => setBroken(wanted)} />}
        {now?.url && !now.picture && (
          <object key={now.url} data={now.url} type="application/pdf" aria-label={name}>
            <p>Your browser cannot show this PDF here.</p>
          </object>
        )}
        {failed && <p role="alert">The preview could not be loaded. Use Download to open the file.</p>}
        {!isImage && !isPdf && <p className="hint">The preview could not be shown. Use Download to open the file.</p>}
        {(slow || failed) && (
          <p>
            <button type="button" className="btn" onClick={() => setRound((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
      </div>
      {isPicture && (
        <button type="button" className="btn btn-zoom" aria-pressed={large} onClick={() => setLarge(!large)}>
          <Icon name="search" /> {large ? 'Zoom out' : 'Zoom in'}
        </button>
      )}
      {/* The page's own Download is for the current version. */}
      {version !== doc.current_version && (
        <p>
          <a href={downloadUrl(doc.id, version)} download>
            Download version {version}
            <span className="visually-hidden"> of {doc.filename}</span>
          </a>
        </p>
      )}
    </section>
  )
}
