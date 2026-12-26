import { useEffect, useRef, useState } from 'react'
import { ACCEPT, validateUpload } from '../lib/files'
import { useAlive } from '../lib/hooks'
import { prepareUpload, toPageJpeg } from '../lib/photo'
import { picturesToPdf } from '../lib/pdf'
import { TakePhotoButton } from './TakePhotoButton'
import { MAX_PAGES, PAGES_HINT, PDF_MIX, READ_PAGES, extraPageLabel, pageLabel } from '../lib/pages'

interface Page {
  key: number
  file: File
  /** A small picture of the page (not the original, which can be many megapixels). */
  url: string | undefined
}

const THUMB_SIDE = 320
const makeUrl = (blob: Blob) => (typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : undefined)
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
  triggerFor,
  triggerClassName = 'btn btn-primary',
  cameraLabel,
  submitLabel,
  disabled = false,
  hint = true,
  extra = false,
  moreAfter = false,
  onSubmit,
}: {
  /** Id for the file input (a label elsewhere points at it). */
  inputId?: string
  describedBy?: string
  /** Accessible name of the file input when no visible label points at it. */
  inputLabel?: string
  /** What the trigger is for, said to screen readers after its text. */
  triggerFor?: string
  /** Show a button with this text instead of the visible file input. */
  trigger?: string
  triggerClassName?: string
  cameraLabel?: string
  submitLabel: string
  disabled?: boolean
  /** Show the "front and back" hint. */
  hint?: boolean
  /** The pages go after the ones a document already has (so they are not its front and back). */
  extra?: boolean
  /** Offer "Add another page" to the pictures that were just sent: they are then sent again, together with the new one. */
  moreAfter?: boolean
  onSubmit: (file: File) => void | boolean | Promise<void | boolean>
}) {
  const [pages, setPages] = useState<Page[]>([])
  const [problem, setProblem] = useState('')
  const [working, setWorking] = useState('')
  const [cameraBusy, setCameraBusy] = useState(false)
  // The pictures sent last (only when `moreAfter` may bring them back), and whether the next one joins them.
  const [sent, setSent] = useState<File[]>([])
  const joinSent = useRef(false)
  const alive = useAlive()
  const input = useRef<HTMLInputElement>(null)
  const triggerButton = useRef<HTMLButtonElement>(null)
  const trayRef = useRef<HTMLDivElement>(null)
  const nextKey = useRef(1)
  // Sending (combining and handing over) is one at a time; so is getting pictures ready, in the order they came.
  const sending = useRef(false)
  const adding = useRef(0)
  const queue = useRef<Promise<void>>(Promise.resolve())
  // Always the current pages, also inside code that started before the last render.
  const live = useRef<Page[]>([])
  const commit = (next: Page[]) => {
    live.current = next
    setPages(next)
  }
  // Thumbnails of pages still shown when the component goes away.
  useEffect(
    () => () => {
      live.current.forEach((p) => dropUrl(p.url))
    },
    [],
  )

  const tray = pages.length > 0
  // Focus follows the tray: into it when it opens, back to where the person started when it closes.
  const wasTray = useRef(false)
  useEffect(() => {
    if (tray && !wasTray.current) trayRef.current?.focus()
    if (!tray && wasTray.current) (triggerButton.current ?? input.current)?.focus()
    wasTray.current = tray
  }, [tray])

  const clear = () => {
    live.current.forEach((p) => dropUrl(p.url))
    commit([])
    setProblem('')
  }

  const hand = async (file: File): Promise<boolean> => {
    sending.current = true
    try {
      return (await onSubmit(file)) !== false
    } finally {
      sending.current = false
    }
  }

  /** Makes the small picture for a page; dropped when the page was removed meanwhile. */
  const thumbnail = async (page: Page) => {
    try {
      const url = makeUrl(await toPageJpeg(page.file, THUMB_SIDE, 0.7))
      if (!alive.current || !live.current.some((p) => p.key === page.key)) return dropUrl(url)
      commit(live.current.map((p) => (p.key === page.key ? { ...p, url } : p)))
    } catch {
      // No thumbnail: the page is still listed and sent.
    }
  }

  const addNow = async (chosen: File[]) => {
    adding.current += 1
    setProblem('')
    setWorking('Getting the picture ready...')
    try {
      const prepared: File[] = []
      const problems: string[] = []
      for (const f of chosen) {
        const p = await prepareUpload(f)
        if (!alive.current) return
        const message = p.error ?? validateUpload(p.file)
        if (message || !p.file) problems.push(message ?? 'A picture could not be added.')
        else prepared.push(p.file)
      }
      const pdfs = prepared.filter((f) => f.type === 'application/pdf')
      if (pdfs.length > 0) {
        if (prepared.length === 1 && live.current.length === 0 && problems.length === 0 && !sending.current && !joinSent.current) {
          setWorking('')
          if (await hand(prepared[0])) setSent([])
          return
        }
        joinSent.current = false
        problems.push(PDF_MIX)
        setProblem(problems.join(' '))
        return
      }
      if (joinSent.current && live.current.length === 0 && prepared.length > 0) {
        const again = sent.map((file) => ({ key: nextKey.current++, file, url: undefined }) as Page)
        commit(again)
        again.forEach((page) => void thumbnail(page))
      }
      joinSent.current = false
      const room = Math.max(0, MAX_PAGES - live.current.length)
      const taken = prepared.slice(0, room).map((file) => ({ key: nextKey.current++, file, url: undefined }) as Page)
      if (prepared.length > room) problems.push(`Up to ${MAX_PAGES} pictures can be added to one document.`)
      if (taken.length > 0) {
        commit([...live.current, ...taken])
        taken.forEach((page) => void thumbnail(page))
      }
      if (problems.length > 0) setProblem(problems.join(' '))
    } finally {
      adding.current -= 1
      if (alive.current && adding.current === 0) setWorking('')
    }
  }

  const add = (chosen: File[]) => {
    if (chosen.length === 0 || sending.current) return
    queue.current = queue.current.then(() => addNow(chosen)).catch(() => {})
  }

  const remove = (key: number) => {
    live.current.filter((p) => p.key === key).forEach((p) => dropUrl(p.url))
    commit(live.current.filter((p) => p.key !== key))
    setProblem('')
  }

  const finish = async () => {
    const current = live.current
    if (sending.current || adding.current > 0 || current.length === 0) return
    sending.current = true
    setProblem('')
    try {
      let file: File
      if (current.length === 1) {
        file = current[0].file
      } else {
        setWorking(`Combining ${current.length} pictures into one document...`)
        try {
          file = await picturesToPdf(current.map((p) => p.file))
        } catch (e) {
          if (alive.current) setProblem(e instanceof Error ? e.message : 'The pictures could not be combined.')
          return
        } finally {
          if (alive.current) setWorking('')
        }
      }
      if (!alive.current) return
      sending.current = false
      const ok = await hand(file)
      if (ok && alive.current) {
        setSent(current.map((p) => p.file))
        clear()
      }
    } finally {
      sending.current = false
    }
  }

  const name = (index: number) => (extra ? extraPageLabel(index) : pageLabel(index))
  const choose = (join: boolean) => {
    joinSent.current = join
    input.current?.click()
  }
  const off = disabled || working !== '' || cameraBusy
  const full = pages.length >= MAX_PAGES
  return (
    <div className="page-picker">
      {trigger && !tray && (
        <button ref={triggerButton} type="button" className={triggerClassName} disabled={off} onClick={() => choose(false)}>
          {trigger}
          {triggerFor && (
            <>
              {' '}
              <span className="visually-hidden">{triggerFor}</span>
            </>
          )}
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
          add(files)
        }}
      />
      {!tray && (
        <TakePhotoButton
          disabled={off}
          label={cameraLabel}
          onPreparing={setCameraBusy}
          onFile={(f) => {
            joinSent.current = false
            if (f) add([f])
          }}
        />
      )}
      {!tray && moreAfter && sent.length > 0 && sent.length < MAX_PAGES && (
        <button type="button" className="btn" disabled={off} onClick={() => choose(true)}>
          Add another page
        </button>
      )}
      {!tray && hint && <span className="hint page-picker-hint">{PAGES_HINT}</span>}
      {tray && (
        <div className="page-tray" role="group" aria-label="Pages of this document" tabIndex={-1} ref={trayRef}>
          <ol className="page-tray-list">
            {pages.map((p, i) => (
              <li key={p.key} className="page-thumb">
                {p.url ? <img src={p.url} alt={`${name(i)} picture`} decoding="async" /> : <span className="page-thumb-blank" aria-hidden="true" />}
                <span className="page-thumb-label">{name(i)}</span>
                <button type="button" className="btn btn-quiet" aria-label={`Remove ${name(i)}`} disabled={off} onClick={() => remove(p.key)}>
                  Remove
                </button>
              </li>
            ))}
          </ol>
          {extra ? (
            <p className="hint">Added after the pages already there. The document is then read again.</p>
          ) : (
          <p className="hint">
            {pages.length === 1 ? 'One picture is sent as it is. ' : `${pages.length} pictures are saved as one PDF document. `}
            Up to {MAX_PAGES} pictures; the first {READ_PAGES} pages are read for filling.
          </p>
          )}
          <div className="actions">
            <button type="button" className="btn btn-primary" disabled={off} onClick={() => void finish()}>
              {submitLabel}
            </button>
            <button type="button" className="btn" disabled={off || full} onClick={() => input.current?.click()}>
              Add another page
            </button>
            <TakePhotoButton disabled={off || full} label="Take photo of the next page" onPreparing={setCameraBusy} onFile={(f) => f && add([f])} />
            <button type="button" className="btn btn-quiet" disabled={working !== '' || cameraBusy} onClick={clear}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {/* Always in the page, so a screen reader announces the text put into it. */}
      <p role="status" className="hint page-status">
        {working}
      </p>
      {problem && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
    </div>
  )
}
