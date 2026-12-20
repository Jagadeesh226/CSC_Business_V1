import { useEffect, useId, useRef, useState } from 'react'
import { ACCEPT, validateUpload } from '../lib/files'
import { useAlive } from '../lib/hooks'
import { prepareUpload } from '../lib/photo'
import { picturesToPdf } from '../lib/pdf'
import { TakePhotoButton } from './TakePhotoButton'
import { MAX_PAGES, PAGES_HINT, PDF_MIX, READ_PAGES, pageLabel } from '../lib/pages'

interface Page {
  key: number
  file: File
  url: string | undefined
}

const makeUrl = (file: File) => (typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined)
const dropUrl = (url: string | undefined) => {
  if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
}

/**
 * Choosing or photographing a document, with several pictures allowed. The first
 * picture opens a tray of numbered pages (front, back, ...); more can be added, any
 * removed, and "submit" makes ONE file: the picture itself when there is one, a PDF
 * of all pictures when there are more. A PDF picked on its own is handed over at once.
 * `onSubmit` may answer `false` when the upload failed: the pages then stay for another try.
 */
export function PagePicker({
  inputId,
  describedBy,
  inputLabel,
  trigger,
  triggerClassName = 'btn btn-primary',
  cameraLabel,
  submitLabel,
  disabled = false,
  hint = true,
  onSubmit,
}: {
  /** Id for the file input (a label elsewhere points at it). */
  inputId?: string
  describedBy?: string
  /** Accessible name of the file input when no visible label points at it. */
  inputLabel?: string
  /** Show a button with this text instead of the visible file input. */
  trigger?: string
  triggerClassName?: string
  cameraLabel?: string
  submitLabel: string
  disabled?: boolean
  /** Show the "front and back" hint. */
  hint?: boolean
  onSubmit: (file: File) => void | boolean | Promise<void | boolean>
}) {
  const [pages, setPages] = useState<Page[]>([])
  const [problem, setProblem] = useState('')
  const [working, setWorking] = useState('')
  const alive = useAlive()
  const input = useRef<HTMLInputElement>(null)
  const nextKey = useRef(1)
  const busy = useRef(false)
  const live = useRef<Page[]>([])
  const trayId = useId()
  useEffect(() => {
    live.current = pages
  })
  // Thumbnails of pages still shown when the component goes away.
  useEffect(
    () => () => {
      live.current.forEach((p) => dropUrl(p.url))
    },
    [],
  )

  const clear = () => {
    pages.forEach((p) => dropUrl(p.url))
    setPages([])
    setProblem('')
  }

  const hand = async (file: File): Promise<boolean> => {
    busy.current = true
    try {
      return (await onSubmit(file)) !== false
    } finally {
      busy.current = false
    }
  }

  const add = async (chosen: File[]) => {
    if (chosen.length === 0 || busy.current) return
    setProblem('')
    busy.current = true
    setWorking('Getting the picture ready...')
    try {
      const prepared: File[] = []
      const problems: string[] = []
      for (const f of chosen) {
        const p = await prepareUpload(f)
        if (!alive.current) return
        const message = p.error ?? validateUpload(p.file)
        if (message || !p.file) problems.push(message ?? '')
        else prepared.push(p.file)
      }
      const pdfs = prepared.filter((f) => f.type === 'application/pdf')
      if (pdfs.length > 0) {
        if (prepared.length === 1 && pages.length === 0 && problems.length === 0) {
          busy.current = false
          setWorking('')
          await hand(prepared[0])
          return
        }
        setProblem(PDF_MIX)
        return
      }
      const room = MAX_PAGES - pages.length
      const taken = prepared.slice(0, room)
      if (prepared.length > room) problems.push(`Up to ${MAX_PAGES} pictures can be added to one document.`)
      if (taken.length > 0) {
        setPages((old) => [...old, ...taken.map((file) => ({ key: nextKey.current++, file, url: makeUrl(file) }))])
      }
      if (problems.length > 0) setProblem(problems.join(' '))
    } finally {
      busy.current = false
      if (alive.current) setWorking('')
    }
  }

  const remove = (key: number) => {
    setPages((old) => {
      old.filter((p) => p.key === key).forEach((p) => dropUrl(p.url))
      return old.filter((p) => p.key !== key)
    })
    setProblem('')
  }

  const finish = async () => {
    if (busy.current || pages.length === 0) return
    busy.current = true
    setProblem('')
    try {
      let file: File
      if (pages.length === 1) {
        file = pages[0].file
      } else {
        setWorking(`Combining ${pages.length} pictures into one document...`)
        try {
          file = await picturesToPdf(pages.map((p) => p.file))
        } catch (e) {
          if (alive.current) setProblem(e instanceof Error ? e.message : 'The pictures could not be combined.')
          return
        } finally {
          if (alive.current) setWorking('')
        }
      }
      if (!alive.current) return
      busy.current = false
      const ok = await hand(file)
      if (ok && alive.current) clear()
    } finally {
      busy.current = false
    }
  }

  const tray = pages.length > 0
  const off = disabled || working !== ''
  return (
    <div className="page-picker">
      {trigger && !tray && (
        <button type="button" className={triggerClassName} disabled={off} onClick={() => input.current?.click()}>
          {trigger}
        </button>
      )}
      <input
        ref={input}
        id={inputId}
        type="file"
        multiple
        accept={ACCEPT}
        aria-label={inputLabel}
        aria-describedby={describedBy}
        className={trigger ? 'visually-hidden' : undefined}
        tabIndex={trigger ? -1 : undefined}
        hidden={tray}
        disabled={off}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          void add(files)
        }}
      />
      {!tray && <TakePhotoButton disabled={off} label={cameraLabel} onFile={(f) => f && void add([f])} />}
      {!tray && hint && <span className="hint page-picker-hint">{PAGES_HINT}</span>}
      {tray && (
        <div className="page-tray" role="group" aria-label="Pages of this document">
          <ol className="page-tray-list" id={trayId}>
            {pages.map((p, i) => (
              <li key={p.key} className="page-thumb">
                {p.url ? <img src={p.url} alt={`${pageLabel(i)} picture`} /> : <span className="page-thumb-blank" aria-hidden="true" />}
                <span className="page-thumb-label">{pageLabel(i)}</span>
                <button type="button" className="btn btn-quiet" aria-label={`Remove ${pageLabel(i)}`} disabled={off} onClick={() => remove(p.key)}>
                  Remove
                </button>
              </li>
            ))}
          </ol>
          <p className="hint">
            {pages.length === 1 ? 'One picture is sent as it is. ' : `${pages.length} pictures are saved as one PDF document. `}
            Up to {MAX_PAGES} pictures; the first {READ_PAGES} pages are read for filling.
          </p>
          <div className="actions">
            <button type="button" className="btn btn-primary" disabled={off} onClick={() => void finish()}>
              {submitLabel}
            </button>
            <button type="button" className="btn" disabled={off || pages.length >= MAX_PAGES} onClick={() => input.current?.click()}>
              Add another page
            </button>
            <TakePhotoButton disabled={off || pages.length >= MAX_PAGES} label="Take photo of the next page" onFile={(f) => f && void add([f])} />
            <button type="button" className="btn btn-quiet" disabled={working !== ''} onClick={clear}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {working && (
        <p role="status" className="hint">
          {working}
        </p>
      )}
      {problem && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
    </div>
  )
}
