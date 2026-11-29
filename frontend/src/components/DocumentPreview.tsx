import { useState } from 'react'
import { downloadUrl, previewUrl } from '../lib/documents'
import type { DocumentDetail } from '../lib/types'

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
  // The current version needs no ?version.
  const asked = version === doc.current_version ? undefined : version
  const src = previewUrl(doc.id, asked)
  const name = `Preview of ${doc.filename}, version ${version}`
  const [failed, setFailed] = useState(false)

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
      <div className="preview-frame">
        {isImage && !failed && <img key={src} src={src} alt={name} onError={() => setFailed(true)} />}
        {isPdf && (
          <object key={src} data={src} type="application/pdf" aria-label={name}>
            <p>Your browser cannot show this PDF here.</p>
          </object>
        )}
        {(failed || (!isImage && !isPdf)) && (
          <p className="hint">The preview could not be shown. Use Download to open the file.</p>
        )}
      </div>
      <p className="hint">
        <a href={downloadUrl(doc.id, asked)} download>
          Download this file<span className="visually-hidden"> ({doc.filename}, version {version})</span>
        </a>{' '}
        if it does not show above.
      </p>
    </section>
  )
}
