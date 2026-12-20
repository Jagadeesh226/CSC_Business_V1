import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { components } from '../api/schema'
import { ApiError, api, apiUrl, getBlob } from '../lib/api'
import { formatDateTime, formatDate, formatMoney } from '../lib/format'
import { Dialog } from './Dialog'
import { Icon } from './Icon'
import { Loading } from './Status'
import { TableWrap } from './TableWrap'

type Check = components['schemas']['ChallanCheckRead']
type Item = components['schemas']['ChallanItemRead']

/** How often the server is asked how the check is going. */
export const CHALLAN_POLL_MS = 1500
/** After this long of "opening" or "reading" the dialog gives up waiting. */
export const CHALLAN_GIVE_UP_MS = 3 * 60 * 1000
const FINAL = ['done', 'no_records', 'failed', 'expired']
const NO_PICTURE = 'This picture is no longer kept (pictures are kept 7 days).'

const checkKey = (id: number | null) => ['challan-check', id] as const
const summaryKey = (vehicleId: number) => ['challan-summary', vehicleId] as const

/** The blue "View challan" button for one vehicle, and the dialog it opens. */
export function ChallanButton({ vehicleId, registration }: { vehicleId: number; registration: string }) {
  const [open, setOpen] = useState(false)
  const qc = useQueryClient()
  return (
    <>
      <button type="button" className="btn btn-primary challan-btn" aria-label={`View challan for ${registration}`} onClick={() => setOpen(true)}>
        <Icon name="receipts" />
        View challan
      </button>
      {open && (
        <ChallanDialog
          vehicleId={vehicleId}
          registration={registration}
          onClose={() => {
            setOpen(false)
            void qc.invalidateQueries({ queryKey: summaryKey(vehicleId) })
          }}
        />
      )}
    </>
  )
}

/** "Last checked 21-11-2026 14:30: ₹2,500.00 pending (2 challans)" for the vehicle page. */
export function ChallanSummaryLine({ vehicleId }: { vehicleId: number }) {
  const q = useQuery({
    queryKey: summaryKey(vehicleId),
    queryFn: () => api.get('/api/v1/vehicles/{vehicle_id}/challan-checks', { params: { vehicle_id: vehicleId }, query: { limit: 1 } }),
  })
  const last = q.data?.[0]
  if (!last) return null
  const when = last.checked_at ?? last.created_at
  let text: string
  if (last.status === 'no_records') text = `Last checked ${formatDate(when)}: no pending challans`
  else if (last.status === 'done') {
    const n = last.total_count ?? 0
    text = `Last checked ${formatDateTime(when)}: ${formatMoney(last.total_amount)} pending (${n} ${n === 1 ? 'challan' : 'challans'})`
  } else if (last.status === 'failed' || last.status === 'expired') text = 'Last check did not finish'
  else return null
  return <p className="hint challan-summary">{text}</p>
}

function startMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 429) {
    const wait = err.retryAfter ? ` Wait about ${err.retryAfter} seconds.` : ''
    return `Too many challan checks are open right now. Try again in a minute.${wait}`
  }
  if (err instanceof ApiError) return err.message
  return 'Something went wrong. Please try again.'
}

function ChallanDialog({ vehicleId, registration, onClose }: { vehicleId: number; registration: string; onClose: () => void }) {
  const qc = useQueryClient()
  const [checkId, setCheckId] = useState<number | null>(null)
  const [startError, setStartError] = useState<unknown>(null)
  const [stalled, setStalled] = useState(false)
  const [viewing, setViewing] = useState<{ item: Item; n: number } | null>(null)

  const start = useMutation({
    mutationFn: () => api.post('/api/v1/vehicles/{vehicle_id}/challan-checks', { params: { vehicle_id: vehicleId } }),
    onSuccess: (c) => {
      qc.setQueryData(checkKey(c.id), c)
      setCheckId(c.id)
    },
    onError: (e) => setStartError(e),
  })
  const startRef = useRef(start.mutate)
  useEffect(() => {
    startRef.current = start.mutate
  })
  // Opening the dialog starts (or resumes) the check; the server returns an open one if there is any.
  useEffect(() => {
    startRef.current()
  }, [])

  const query = useQuery({
    queryKey: checkKey(checkId),
    queryFn: () => api.get('/api/v1/challan-checks/{check_id}', { params: { check_id: checkId as number } }),
    enabled: checkId !== null,
    refetchInterval: (q) => (stalled || (q.state.data && FINAL.includes(q.state.data.status)) ? false : CHALLAN_POLL_MS),
  })
  const check = query.data
  const status = check?.status

  // Give up after a few minutes of "opening" or "reading".
  useEffect(() => {
    if (status !== 'starting' && status !== 'checking') return
    const t = setTimeout(() => setStalled(true), CHALLAN_GIVE_UP_MS)
    return () => clearTimeout(t)
  }, [status, checkId])

  useEffect(() => {
    if (status && FINAL.includes(status)) void qc.invalidateQueries({ queryKey: summaryKey(vehicleId) })
  }, [status, qc, vehicleId])

  const tryAgain = () => {
    setViewing(null)
    setStartError(null)
    setStalled(false)
    setCheckId(null)
    start.mutate()
  }

  let body
  if (startError) {
    body = (
      <>
        <p role="alert" className="notice notice-error">
          {startMessage(startError)}
        </p>
        <div className="actions">
          {!(startError instanceof ApiError && startError.status === 422) && (
            <button type="button" className="btn btn-primary" onClick={tryAgain}>
              Try again
            </button>
          )}
        </div>
      </>
    )
  } else if (stalled) {
    body = (
      <>
        <p role="alert" className="notice notice-error">
          The e-Challan site is taking too long to answer. Please try again in a little while.
        </p>
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={tryAgain}>
            Try again
          </button>
        </div>
      </>
    )
  } else if (!check) {
    body = query.isError ? (
      <p role="alert" className="notice notice-error">
        {query.error instanceof ApiError ? query.error.message : 'Something went wrong. Please try again.'}
      </p>
    ) : (
      <p className="challan-wait">
        <Loading label="Opening the e-Challan site…" visible />
      </p>
    )
  } else if (check.status === 'starting') {
    body = (
      <p className="challan-wait">
        <Loading label="Opening the e-Challan site…" visible />
      </p>
    )
  } else if (check.status === 'waiting_captcha') {
    body = <CaptchaStep key={check.captcha_version} check={check} registration={registration} />
  } else if (check.status === 'checking') {
    body = (
      <p className="challan-wait">
        <Loading label="Reading the challans… this can take up to a minute." visible />
      </p>
    )
  } else if (check.status === 'no_records') {
    body = (
      <div className="challan-ok">
        <p className="challan-big">No pending challans found</p>
        <p>
          {registration} has no pending challans. Checked {formatDateTime(check.checked_at)}.
        </p>
      </div>
    )
  } else if (check.status === 'done') {
    body = viewing ? (
      <PictureViewer checkId={check.id} item={viewing.item} start={viewing.n} onClose={() => setViewing(null)} />
    ) : (
      <Results check={check} onView={(item) => setViewing({ item, n: 1 })} />
    )
  } else {
    body = (
      <>
        <p role="alert" className="notice notice-error">
          {check.message || 'The check stopped.'}
        </p>
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={tryAgain}>
            Try again
          </button>
        </div>
      </>
    )
  }

  const announce = startError
    ? ''
    : stalled
      ? 'Still no answer from the site.'
      : status === 'waiting_captcha'
        ? 'Type the letters from the picture.'
        : status === 'checking'
          ? 'Reading the challans.'
          : status === 'done'
            ? 'The results are ready.'
            : status === 'no_records'
              ? 'Nothing is pending.'
              : status === 'failed' || status === 'expired'
                ? 'The check did not finish.'
                : 'Opening the e-Challan site.'

  return (
    <Dialog title={`Challans for ${registration}`} onClose={onClose} className="dialog-wide challan-dialog">
      <p className="visually-hidden" role="status" aria-live="polite">
        {announce}
      </p>
      {body}
      <div className="actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  )
}

function secondsLeft(expires: string | null, now: number): number | null {
  if (!expires) return null
  const t = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(expires) ? expires : `${expires}Z`).getTime()
  return Number.isNaN(t) ? null : Math.max(0, Math.round((t - now) / 1000))
}

function CaptchaStep({ check, registration }: { check: Check; registration: string }) {
  const qc = useQueryClient()
  const [text, setText] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const onDone = (c: Check) => {
    setError(null)
    qc.setQueryData(checkKey(c.id), c)
  }
  const answer = useMutation({
    mutationFn: (captcha: string) => api.post('/api/v1/challan-checks/{check_id}/answer', { params: { check_id: check.id }, body: { captcha } }),
    onSuccess: onDone,
    onError: setError,
  })
  const fresh = useMutation({
    mutationFn: () => api.post('/api/v1/challan-checks/{check_id}/new-captcha', { params: { check_id: check.id } }),
    onSuccess: onDone,
    onError: setError,
  })
  const busy = answer.isPending || fresh.isPending
  const left = secondsLeft(check.captcha_expires_at, now)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!busy && text.trim()) answer.mutate(text.trim())
  }
  return (
    <form onSubmit={submit} aria-label="CAPTCHA">
      <p>
        Vehicle <strong>{registration}</strong>
      </p>
      <img
        className="challan-captcha"
        src={apiUrl(`/api/v1/challan-checks/${check.id}/captcha?v=${check.captcha_version}`)}
        alt="CAPTCHA picture"
      />
      {check.message && (
        <p role="alert" className="challan-wrong">
          {check.message}
        </p>
      )}
      {error !== null && error !== undefined && (
        <p role="alert" className="challan-wrong">
          {error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'}
        </p>
      )}
      <div className="field">
        <label htmlFor="challan-captcha-input">Type the letters in the picture (capital and small letters matter)</label>
        <input
          id="challan-captcha-input"
          data-autofocus
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={6}
        />
      </div>
      <p className="hint">
        Try {Math.min(check.tries + 1, check.max_tries)} of {check.max_tries}
        {left !== null && ` · Time left: ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}
      </p>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>
          {answer.isPending ? 'Sending…' : 'Get details'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => fresh.mutate()}>
          New picture
        </button>
      </div>
    </form>
  )
}

function Results({ check, onView }: { check: Check; onView: (item: Item) => void }) {
  const n = check.total_count ?? check.items.length
  return (
    <div>
      <div className="challan-total" role="group" aria-label="Total to be paid">
        <p className="challan-big">{formatMoney(check.total_amount)} to be paid</p>
        <p>
          {n} pending {n === 1 ? 'challan' : 'challans'} · Checked {formatDateTime(check.checked_at)}
        </p>
      </div>
      <TableWrap>
        <table>
          <caption className="visually-hidden">Pending challans</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Amount</th>
              <th scope="col">Status</th>
              <th scope="col">Department</th>
              <th scope="col">Office</th>
              <th scope="col">Challan number</th>
              <th scope="col">Picture</th>
            </tr>
          </thead>
          <tbody>
            {check.items.map((it) => (
              <tr key={it.id}>
                <td>{formatDate(it.challan_date)}</td>
                <td>{formatMoney(it.amount)}</td>
                <td>{it.status ?? '-'}</td>
                <td>{it.department ?? '-'}</td>
                <td>{it.office ?? '-'}</td>
                <th scope="row">{it.challan_no}</th>
                <td>
                  {it.picture_count > 0 ? (
                    <button type="button" className="btn" aria-label={`View picture for challan ${it.challan_no}`} onClick={() => onView(it)}>
                      View picture
                    </button>
                  ) : (
                    '-'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </div>
  )
}

function PictureViewer({ checkId, item, start, onClose }: { checkId: number; item: Item; start: number; onClose: () => void }) {
  const [n, setN] = useState(start)
  // The result belongs to the picture number it was loaded for; any other number means "loading".
  const [loaded, setLoaded] = useState<{ n: number; src: string | null; error: string } | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => closeRef.current?.focus(), [])
  useEffect(() => {
    const ctl = new AbortController()
    let url: string | null = null
    getBlob(`/api/v1/challan-checks/${checkId}/items/${item.id}/pictures/${n}`, { signal: ctl.signal }).then(
      (blob) => {
        if (ctl.signal.aborted) return
        url = URL.createObjectURL(blob)
        setLoaded({ n, src: url, error: '' })
      },
      (e: unknown) => {
        if (ctl.signal.aborted) return
        const error = e instanceof ApiError && (e.status === 404 || e.status === 410) ? NO_PICTURE : e instanceof ApiError ? e.message : 'Could not load the picture.'
        setLoaded({ n, src: null, error })
      },
    )
    return () => {
      ctl.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [checkId, item.id, n])
  const current = loaded?.n === n ? loaded : null
  const src = current?.src ?? null
  const error = current?.error ?? ''
  return (
    <section aria-label={`Pictures for challan ${item.challan_no}`}>
      <p>
        Challan <strong>{item.challan_no}</strong> · Picture {n} of {item.picture_count}
      </p>
      <div className="challan-picture" aria-busy={!src && !error}>
        {error ? (
          <p role="alert" className="notice notice-error">
            {error}
          </p>
        ) : src ? (
          <img src={src} alt={`Challan ${item.challan_no}, picture ${n} of ${item.picture_count}`} />
        ) : (
          <Loading label="Loading the picture…" />
        )}
      </div>
      <div className="actions">
        <button type="button" className="btn" disabled={n <= 1} onClick={() => setN(n - 1)}>
          Previous
        </button>
        <button type="button" className="btn" disabled={n >= item.picture_count} onClick={() => setN(n + 1)}>
          Next
        </button>
        <button ref={closeRef} type="button" className="btn btn-primary" onClick={onClose}>
          Close picture
        </button>
      </div>
    </section>
  )
}
