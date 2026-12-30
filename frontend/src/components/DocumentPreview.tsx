import { useEffect, useState } from 'react'
import { getBlob } from '../lib/api'
import { downloadUrl, previewUrl } from '../lib/documents'
import type { DocumentDetail } from '../lib/types'
import { Icon } from './Icon'
import { useSlow } from '../lib/useSlow'

/**
 * A picture that is left before it arrived stops loading, so that it does not slow down the next one.
 * (Checked a moment later: React also calls this for a picture that stays.)
 */
const stopWhenGone = (img: HTMLImageElement | null) => () =>
  queueMicrotask(() => {
    if (img && !img.isConnected) img.removeAttribute('src')
  })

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
  // Always ask for the version being shown, the current one included. Each version
  // then has its own address, so a browser (Safari) cannot reuse the old file's
  // decoded image when a new version replaces it.
  const asked = version
  const src = previewUrl(doc.id, asked)
  const name = `Preview of ${doc.filename}, version ${version}`
  const [failed, setFailed] = useState(false)
  // Counts "Try again": each one asks for the file anew.
  const [round, setRound] = useState(0)
  // Which picture has arrived, by its address and try.
  const [arrived, setArrived] = useState('')
  const picture = `${src}#${round}`
  const tryAgain = () => {
    setFailed(false)
    setPdf(null)
    setRound((n) => n + 1)
  }

  // The server sends the pages of a PDF as one light picture, or the PDF itself when it cannot draw it.
  // Chromium will not draw a PDF whose own response says "sandbox". The same bytes,
  // fetched with the session and shown from a local blob address, display normally.
  const [pdf, setPdf] = useState<{ src: string; url: string | null; drawn: boolean; failed: boolean } | null>(null)
  useEffect(() => {
    if (!isPdf) return
    let url: string | null = null
    const ctl = new AbortController()
    getBlob('/api/v1/documents/{document_id}/preview', { params: { document_id: doc.id }, query: { version: asked }, signal: ctl.signal })
      .then((blob) => {
        if (ctl.signal.aborted) return
        const drawn = blob.type.startsWith('image/')
        url = URL.createObjectURL(drawn ? blob : new Blob([blob], { type: 'application/pdf' }))
        setPdf({ src, url, drawn, failed: false })
      })
      .catch(() => {
        if (!ctl.signal.aborted) setPdf({ src, url: null, drawn: false, failed: true })
      })
    return () => {
      ctl.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [isPdf, doc.id, asked, src, round])
  const pdfNow = pdf && pdf.src === src ? pdf : null
  const slow = useSlow((isImage && !failed && arrived !== picture) || (isPdf && !pdfNow))

  const [large, setLarge] = useState(false)
  const isPicture = (isImage && !failed) || Boolean(pdfNow?.url && pdfNow.drawn)

  return (
    <section aria-label="Document preview" className="preview">
      {doc.versions.length > 1 && (
        <div className="field">
          <label htmlFor="version-select">Version</label>
          <select
            id="version-select"
            value={version}
            onChange={(e) => {
              setChosen(Number(e.target.value))
              setFailed(false)
            }}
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
        {isImage && !failed && (
          <img key={picture} ref={stopWhenGone} src={src} alt={name} onLoad={() => setArrived(picture)} onError={() => setFailed(true)} />
        )}
        {isPdf && !pdfNow && !slow && <p role="status">Loading the preview...</p>}
        {slow && <p role="status">Slow internet. The {isPdf ? 'document' : 'picture'} is still loading.</p>}
        {isPdf && pdfNow?.url && pdfNow.drawn && <img src={pdfNow.url} alt={name} />}
        {isPdf && pdfNow?.url && !pdfNow.drawn && (
          <object key={pdfNow.url} data={pdfNow.url} type="application/pdf" aria-label={name}>
            <p>Your browser cannot show this PDF here.</p>
          </object>
        )}
        {isPdf && pdfNow?.failed && <p role="alert">The preview could not be loaded. Use Download to open the file.</p>}
        {(failed || (!isImage && !isPdf)) && (
          <p className="hint">The preview could not be shown. Use Download to open the file.</p>
        )}
        {(slow || failed || pdfNow?.failed) && (
          <p>
            <button type="button" className="btn" onClick={tryAgain}>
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
      <p className="hint">
        <a href={downloadUrl(doc.id, asked)} download>
          Download this file<span className="visually-hidden"> ({doc.filename}, version {version})</span>
        </a>{' '}
        if it does not show above.
      </p>
    </section>
  )
}
