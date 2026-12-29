import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { components } from '../api/schema'
import { ApiError, api, apiUrl, getBlob } from '../lib/api'
import { copyText } from '../lib/clipboard'
import { formatDateTime, formatDate, formatMoney, timestampMs } from '../lib/format'
import { Dialog } from './Dialog'
import { Icon } from './Icon'
import { Loading } from './Status'
import { TableWrap } from './TableWrap'

type Check = components['schemas']['ChallanCheckRead']
type Item = components['schemas']['ChallanItemRead']
type Payment = components['schemas']['ChallanPaymentRead']

/** How often the server is asked how the check is going. */
export const CHALLAN_POLL_MS = 1500
/** The server ends a check that never starts at 3 minutes; the dialog waits a little longer to show its message. */
export const CHALLAN_START_GIVE_UP_MS = 3.5 * 60 * 1000
/** After this long of reading, say "still reading" and poll more slowly. */
export const CHALLAN_SLOW_AFTER_MS = 60 * 1000
export const CHALLAN_SLOW_POLL_MS = 3000
/** The server's limit for one check is about 8 minutes. */
export const CHALLAN_READ_GIVE_UP_MS = 9 * 60 * 1000
/** The server ends a payment after 4 minutes of waiting and 4 of steps. */
export const CHALLAN_PAY_GIVE_UP_MS = 8.5 * 60 * 1000
const PAY_UNKNOWN =
  'We could not find out whether the payment page is ready. The site may have recorded a payment as started. Check the challans again before trying again.'
const FINAL = ['done', 'no_records', 'failed', 'expired']
/** The site's own "Pay Challan" page, where a person pays. */
export const CHALLAN_SITE_URL = 'https://echallan.parivahan.nic.in/challan/challan-services'
/** Goa's payment page, for typing the e-Challan number and amount by hand. */
export const GOA_PAYMENT_URL = 'https://echallanpg.goa.gov.in/HaveEchallan'
const NO_PICTURE = 'This picture is no longer kept (pictures are kept 7 days).'

const checkKey = (id: number | null) => ['challan-check', id] as const
const paymentKey = (checkId: number, itemId: number) => ['challan-payment', checkId, itemId] as const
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
    queryFn: () => api.get('/api/v1/vehicles/{vehicle_id}/challan-checks', { params: { vehicle_id: vehicleId }, query: { limit: 5 } }),
  })
  // A check that is still open must not hide the last finished one.
  const last = q.data?.find((c) => FINAL.includes(c.status))
  if (!last) return null
  const when = last.checked_at ?? last.created_at
  let text: string
  if (last.status === 'no_records') text = `Last checked ${formatDateTime(when)}: no pending challans`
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
  // "<check>:<status>" the give-up timers fired for; a new check or status makes them stale by itself.
  const [stalledFor, setStalledFor] = useState('')
  const [slowFor, setSlowFor] = useState('')
  // Which row button to go back to, as its data-back value.
  const returnFocus = useRef<string | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const [viewing, setViewing] = useState<{ item: Item; show: 'pictures' | 'payment' } | null>(null)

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

  const stateKey = (id: number | null, st: string | undefined) => `${id}:${st}`
  const query = useQuery({
    queryKey: checkKey(checkId),
    queryFn: () => api.get('/api/v1/challan-checks/{check_id}', { params: { check_id: checkId as number } }),
    enabled: checkId !== null,
    refetchInterval: (q) => {
      const st = q.state.data?.status
      if ((st && FINAL.includes(st)) || stalledFor === stateKey(checkId, st)) return false
      return slowFor === stateKey(checkId, st) ? CHALLAN_SLOW_POLL_MS : CHALLAN_POLL_MS
    },
  })
  const check = query.data
  const status = check?.status
  const stalled = stalledFor === stateKey(checkId, status)
  const slow = slowFor === stateKey(checkId, status)

  // Give up: on "starting" a little after the server does; on "checking" after the server's own limit.
  useEffect(() => {
    if (status !== 'starting' && status !== 'checking') return
    const key = stateKey(checkId, status)
    const t = setTimeout(() => setStalledFor(key), status === 'starting' ? CHALLAN_START_GIVE_UP_MS : CHALLAN_READ_GIVE_UP_MS)
    const slowTimer = status === 'checking' ? setTimeout(() => setSlowFor(key), CHALLAN_SLOW_AFTER_MS) : undefined
    return () => {
      clearTimeout(t)
      clearTimeout(slowTimer)
    }
  }, [status, checkId])

  useEffect(() => {
    if (status && FINAL.includes(status)) void qc.invalidateQueries({ queryKey: summaryKey(vehicleId) })
  }, [status, qc, vehicleId])

  // Focus must never fall to the page behind: Escape and Tab only work from inside the dialog.
  useEffect(() => {
    const box = closeRef.current?.closest('[role="dialog"]')
    if (!box || box.contains(document.activeElement)) return
    const back = !viewing && returnFocus.current !== null ? box.querySelector<HTMLElement>(`[data-back="${returnFocus.current}"]`) : null
    ;(back ?? closeRef.current)?.focus()
  })

  const tryAgain = () => {
    setViewing(null)
    setStartError(null)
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
  } else if (query.isError && !(check && FINAL.includes(check.status))) {
    body = (
      <>
        <p role="alert" className="notice notice-error">
          {query.error instanceof ApiError ? query.error.message : 'Something went wrong. Please try again.'}
        </p>
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={tryAgain}>
            Try again
          </button>
        </div>
      </>
    )
  } else if (!check) {
    body = (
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
        <Loading label={slow ? 'Still reading the challans… please keep this open.' : 'Reading the challans… this can take up to a minute.'} visible />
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
    body = !viewing ? (
      <Results
        check={check}
        onView={(item, show) => {
          returnFocus.current = `${show}-${item.id}`
          setViewing({ item, show })
        }}
      />
    ) : viewing.show === 'pictures' ? (
      <PictureViewer checkId={check.id} item={viewing.item} start={1} onClose={() => setViewing(null)} />
    ) : (
      <PaymentView checkId={check.id} registration={registration} item={viewing.item} checkedAt={check.checked_at} onCheckAgain={tryAgain} onClose={() => setViewing(null)} />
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

  // Only states that have no visible status or alert of their own are announced here.
  const announce =
    startError || stalled
      ? ''
      : status === 'waiting_captcha'
        ? 'Type the letters from the picture.'
        : status === 'done'
          ? 'The results are ready.'
          : status === 'no_records'
            ? 'Nothing is pending.'
            : ''

  const running =
    !startError && !stalled && (!check || !FINAL.includes(check.status))
      ? 'The challans are still being looked up. Closing stops it.'
      : viewing?.show === 'payment'
        ? 'The payment steps are open here. Closing stops them.'
        : undefined

  return (
    <Dialog title={`Challans for ${registration}`} onClose={onClose} running={running} className="dialog-wide challan-dialog">
      <p className="visually-hidden" role="status" aria-live="polite">
        {announce}
      </p>
      {body}
      <div className="actions">
        <button ref={closeRef} type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  )
}

function secondsLeft(expires: string | null, now: number): number | null {
  const t = timestampMs(expires)
  return t === null ? null : Math.max(0, Math.round((t - now) / 1000))
}

function CaptchaStep({ check, registration }: { check: Check; registration: string }) {
  const qc = useQueryClient()
  const [text, setText] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [now, setNow] = useState(() => Date.now())
  // After "New picture" (or a 409) the old picture is stale until the version changes; the key then remounts this step.
  const [loadingNew, setLoadingNew] = useState(false)
  const [broken, setBroken] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => inputRef.current?.focus(), [])
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  const key = checkKey(check.id)
  // Stop a poll that is already on its way: its older answer must not overwrite this one.
  const onDone = (c: Check) => {
    setError(null)
    qc.setQueryData(key, c)
  }
  const answer = useMutation({
    mutationFn: (captcha: string) => api.post('/api/v1/challan-checks/{check_id}/answer', { params: { check_id: check.id }, body: { captcha } }),
    onMutate: () => qc.cancelQueries({ queryKey: key }),
    onSuccess: onDone,
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) setLoadingNew(true)
      else setError(e)
    },
  })
  const fresh = useMutation({
    mutationFn: () => api.post('/api/v1/challan-checks/{check_id}/new-captcha', { params: { check_id: check.id } }),
    onMutate: () => qc.cancelQueries({ queryKey: key }),
    onSuccess: (c) => {
      onDone(c)
      setLoadingNew(true)
    },
    onError: setError,
  })
  const left = secondsLeft(check.captcha_expires_at, now)
  const expired = left === 0
  const busy = answer.isPending || fresh.isPending || loadingNew
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!busy && !expired && text.trim()) answer.mutate(text.trim())
  }
  return (
    <form onSubmit={submit} aria-label="CAPTCHA">
      <p>
        Vehicle <strong>{registration}</strong>
      </p>
      {loadingNew ? (
        <p className="challan-wait">
          <Loading label="Loading a new picture…" visible />
        </p>
      ) : broken ? (
        <p role="alert" className="challan-wrong">
          The picture is not available. Press "New picture".
        </p>
      ) : (
        <img
          className="challan-captcha"
          src={apiUrl(`/api/v1/challan-checks/${check.id}/captcha?v=${check.captcha_version}`)}
          alt="CAPTCHA picture"
          onError={() => setBroken(true)}
        />
      )}
      {loadingNew && error === null && (
        <p className="hint">A new picture is loading; type the new letters.</p>
      )}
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
      {expired && <p className="challan-wrong">The picture has expired. Waiting for the site…</p>}
      <div className="field">
        <label htmlFor="challan-captcha-input">Type the letters in the picture (capital and small letters matter)</label>
        <input
          ref={inputRef}
          id="challan-captcha-input"
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={6}
          disabled={loadingNew}
        />
      </div>
      <p className="hint">
        Try {Math.min(check.tries + 1, check.max_tries)} of {check.max_tries}
        {left !== null && ` · Time left: ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}
      </p>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy || expired || !text.trim()}>
          {answer.isPending ? 'Sending…' : 'Get details'}
        </button>
        <button type="button" className="btn" disabled={answer.isPending || fresh.isPending || loadingNew} onClick={() => fresh.mutate()}>
          New picture
        </button>
      </div>
    </form>
  )
}

function Results({ check, onView }: { check: Check; onView: (item: Item, show: 'pictures' | 'payment') => void }) {
  const n = check.total_count ?? check.items.length
  return (
    <div>
      <div className="challan-total" role="group" aria-label="Total to be paid">
        <p className="challan-big">{check.total_amount ? `${formatMoney(check.total_amount)} to be paid` : 'Amount not shown'}</p>
        <p>
          {n} pending {n === 1 ? 'challan' : 'challans'} · Checked {formatDateTime(check.checked_at)}
        </p>
      </div>
      <TableWrap>
        <table>
          <caption className="visually-hidden">Pending challans</caption>
          <thead>
            <tr>
              <th scope="col">Challan number</th>
              <th scope="col">Date</th>
              <th scope="col">Amount</th>
              <th scope="col">Status</th>
              <th scope="col">Department</th>
              <th scope="col">Office</th>
              <th scope="col">Picture</th>
              <th scope="col">Payment</th>
            </tr>
          </thead>
          <tbody>
            {check.items.map((it) => (
              <tr key={it.id}>
                <th scope="row">{it.challan_no}</th>
                <td className="date">{formatDate(it.challan_date)}</td>
                <td>{formatMoney(it.amount)}</td>
                <td>{it.status ?? '-'}</td>
                <td>{it.department ?? '-'}</td>
                <td>{it.office ?? '-'}</td>
                <td>
                  {it.picture_count > 0 ? (
                    <button type="button" className="btn" data-back={`pictures-${it.id}`} aria-label={`View picture for challan ${it.challan_no}`} onClick={() => onView(it, 'pictures')}>
                      View picture
                    </button>
                  ) : (
                    '-'
                  )}
                </td>
                <td>
                  <button type="button" className="btn btn-primary" data-back={`payment-${it.id}`} aria-label={`Pay challan ${it.challan_no}`} onClick={() => onView(it, 'payment')}>
                    Pay Challan
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </div>
  )
}

/** Only the Goa payment site is ever opened from an address the server sends. */
function goaLink(url: string | null): string | null {
  try {
    const u = new URL(url ?? '')
    return u.origin === new URL(GOA_PAYMENT_URL).origin ? u.href : null
  } catch {
    return null
  }
}

const refused = (e: unknown) => e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429

/** The link to the e-Challan site, which also copies the vehicle number, beside the other buttons. */
function SiteActions({ registration, second = false, children }: { registration: string; second?: boolean; children: ReactNode }) {
  // The site takes the number without spaces or dashes.
  const vehicleNo = registration.replace(/[^a-z0-9]/gi, '').toUpperCase()
  const [copied, setCopied] = useState<boolean | null>(null)
  const link = (
    <a
      className={second ? 'btn' : 'btn btn-primary'}
      href={CHALLAN_SITE_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => void copyText(vehicleNo).then(setCopied)}
    >
      Open the e-Challan site
    </a>
  )
  return (
    <>
      <p className="hint" role="status">
        {copied === null
          ? 'Opening the site also copies the vehicle number, ready to paste.'
          : copied
            ? `${vehicleNo} copied. Paste it on the site.`
            : `Could not copy. Type ${vehicleNo} on the site.`}
      </p>
      <div className="actions">
        {!second && link}
        {children}
        {second && link}
      </div>
    </>
  )
}

/** Takes the employee to Goa's payment page: the system does the steps before it, the employee pays there. */
function PreparePayment({ checkId, registration, item, onCheckAgain }: { checkId: number; registration: string; item: Item; onCheckAgain: () => void }) {
  const qc = useQueryClient()
  const key = paymentKey(checkId, item.id)
  const params = { check_id: checkId, item_id: item.id }
  const start = useMutation({
    mutationFn: () => api.post('/api/v1/challan-checks/{check_id}/items/{item_id}/payment', { params }),
    onSuccess: (p: Payment) => qc.setQueryData(key, p),
  })
  const [gaveUp, setGaveUp] = useState(false)
  // Asked only after a start. A 4xx will not get better; anything else may be a short outage.
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get('/api/v1/challan-checks/{check_id}/items/{item_id}/payment', { params }),
    enabled: (query) => query.state.data !== undefined,
    refetchInterval: (query) => (query.state.data?.status === 'starting' && !gaveUp && !refused(query.state.error) ? CHALLAN_POLL_MS : false),
  })
  const payment = q.data
  const linkRef = useRef<HTMLAnchorElement>(null)
  const ready = payment?.status === 'ready'
  const preparing = payment?.status === 'starting'
  useEffect(() => {
    if (!preparing) return
    const t = setTimeout(() => setGaveUp(true), CHALLAN_PAY_GIVE_UP_MS)
    return () => clearTimeout(t)
  }, [preparing])
  useEffect(() => {
    if (ready) linkRef.current?.focus()
  }, [ready])

  const error = start.error ? (start.error instanceof ApiError ? start.error.message : 'Something went wrong. Please try again.') : null
  const unknown = preparing && (gaveUp || refused(q.error))
  // No clear answer from the server: asking again is safe, it never starts the same payment twice.
  const retry = error !== null && !refused(start.error)
  if (error || unknown || payment?.status === 'failed') {
    return (
      <>
        <p role="alert" className="notice notice-error">
          {error ?? (unknown ? PAY_UNKNOWN : payment?.message) ?? 'The payment page could not be prepared. Check the challans again.'}
        </p>
        <p>You can also continue on the e-Challan site. Look at this challan there first: if it shows Verify, do not pay again.</p>
        <SiteActions registration={registration} second>
          {retry && (
            <button type="button" className="btn btn-primary" onClick={() => start.mutate()}>
              Try again
            </button>
          )}
          <button type="button" className={retry ? 'btn' : 'btn btn-primary'} onClick={onCheckAgain}>
            Check the challans again
          </button>
        </SiteActions>
      </>
    )
  }
  if (payment && ready) {
    const link = goaLink(payment.payment_url)
    return (
      <>
        <div className="challan-status" role="status">
          <h3>The payment page is ready</h3>
          <dl className="challan-pay">
            <dt>e-Challan No.</dt>
            <dd>{payment.echallan_no}</dd>
            <dt>Total Amount</dt>
            <dd>{formatMoney(payment.amount)}</dd>
          </dl>
        </div>
        <p>Type the letters there, press Submit, choose the bank and pay.</p>
        <div className="actions">
          <a ref={linkRef} className="btn btn-primary" href={link ?? GOA_PAYMENT_URL} target="_blank" rel="noopener noreferrer">
            Open the payment page
          </a>
        </div>
        {link ? (
          <p className="hint">
            If it does not open, use{' '}
            <a href={GOA_PAYMENT_URL} target="_blank" rel="noopener noreferrer">
              the empty payment page
            </a>{' '}
            and type the number and amount above.
          </p>
        ) : (
          <p className="hint">Type the number and amount above on that page.</p>
        )}
      </>
    )
  }
  if (payment || start.isPending) {
    return (
      <p className="challan-wait">
        <Loading label="Preparing the payment page… this can take up to 2 minutes." visible />
      </p>
    )
  }
  return (
    <>
      <div className="challan-status">
        <h3>Challan Status</h3>
        <p>This challan can be paid online.</p>
      </div>
      <p>
        By continuing you accept the payment site's terms: <strong>there is no automatic refund after paying.</strong> Nothing is paid until you pay on the next page.
      </p>
      <div className="actions">
        <button type="button" className="btn btn-primary" onClick={() => start.mutate()}>
          Accept and continue
        </button>
      </div>
    </>
  )
}

/** What the e-Challan site shows for paying this challan. Paying itself is done by a person on the site. */
function PaymentView({ checkId, registration, item, checkedAt, onCheckAgain, onClose }: { checkId: number; registration: string; item: Item; checkedAt: string | null; onCheckAgain: () => void; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => closeRef.current?.focus(), [])
  const kind = item.payment_kind
  const text =
    kind === 'payable'
      ? 'This challan can be paid online. Open the e-Challan site, search the vehicle again, tick this challan and pay there.'
      : kind === 'verify'
        ? 'An online payment was started for this challan and is not confirmed yet. Do not pay again: open the e-Challan site and press Verify for this challan.'
        : kind === 'status'
          ? (item.payment_text ?? 'The site has a message for this challan, but it could not be read. Check the challans again, or open the site and press Status.')
          : 'The e-Challan site showed nothing here when it was checked. Check the challans again, or open the site.'
  const fromSite = kind === 'status' && !!item.payment_text
  const showSite = !fromSite && !item.can_prepare_payment
  const back = (
    <button ref={closeRef} type="button" className="btn" onClick={onClose}>
      Back to the challans
    </button>
  )
  return (
    <section aria-label={`Payment for challan ${item.challan_no}`}>
      <p>
        Challan <strong>{item.challan_no}</strong> · {formatMoney(item.amount)}
      </p>
      {item.can_prepare_payment ? (
        <PreparePayment checkId={checkId} registration={registration} item={item} onCheckAgain={onCheckAgain} />
      ) : (
        <div className="challan-status">
          <h3>Challan Status</h3>
          <p>{text}</p>
        </div>
      )}
      {checkedAt && (
        <p className="hint">
          {fromSite ? 'As shown on the e-Challan site on' : 'Checked'} {formatDateTime(checkedAt)}.
        </p>
      )}
      {showSite ? <SiteActions registration={registration}>{back}</SiteActions> : <div className="actions">{back}</div>}
    </section>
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
