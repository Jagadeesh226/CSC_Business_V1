import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { useOnce } from '../lib/hooks'
import { newIdempotencyKey } from '../lib/ids'
import { REFERENCE_RULES, normaliseReference, referenceError, upiTyped } from '../lib/paymentReference'
import { clearPending, loadPending, savePending, type PendingPayment } from '../lib/pendingPayment'
import { PAYMENT_METHODS, formatDateTime, formatMoney, paymentMethodLabel, paymentStateLabel } from '../lib/format'
import type { Job, NewPaymentMethod, Payment, PaymentRecorded } from '../lib/types'
import { ClickableRow } from './ClickableRow'
import { Field } from './Field'
import { ReasonDialog } from './ReasonDialog'
import { SuggestBox } from './SuggestBox'
import { VOID_REASONS, paymentNoteSuggestions } from '../lib/suggestions'
import { ReceiptPrint } from './ReceiptPrint'
import { Empty, ErrorNotice, Loading } from './Status'
import { TableWrap } from './TableWrap'

const AMOUNT = /^\d{1,9}(\.\d{1,2})?$/
const paise = (v: string) => Math.round(Number(v) * 100)
const message = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')

function validate(v: { amount: string; method: NewPaymentMethod; reference: string }, balance: string) {
  const errors: { amount?: string; reference?: string } = {}
  const amount = v.amount.trim()
  if (!AMOUNT.test(amount) || Number(amount) <= 0) {
    errors.amount = 'Enter an amount in rupees greater than zero, for example 500 or 500.50.'
  } else if (paise(amount) > paise(balance)) {
    errors.amount = `The amount is more than the balance due (${formatMoney(balance)}).`
  }
  const refProblem = referenceError(v.method, v.reference)
  if (refProblem) errors.reference = refProblem
  return errors
}

/** Payments of one job: summary, list, and the forms to record and void. */
export function PaymentsPanel({ job, isAdmin, canRecord }: { job: Job; isAdmin: boolean; canRecord: boolean }) {
  const qc = useQueryClient()
  const payments = useQuery({
    queryKey: ['job', job.id, 'payments'],
    queryFn: async () => {
      const data = await api.get('/api/v1/jobs/{job_id}/payments', { params: { job_id: job.id } })
      // api.get gives undefined for an empty or unreadable reply; a query must never return that.
      if (data === undefined) throw new ApiError('http', 200, 'The payments could not be read. Please try again.')
      return data
    },
  })
  const [recorded, setRecorded] = useState<PaymentRecorded | null>(null)
  const [voiding, setVoiding] = useState<Payment | null>(null)
  const notice = useRef<HTMLDivElement>(null)
  // The key of a payment attempt whose outcome we may not know. It lives here, not in
  // the form, so a refetch that remounts the form can never lose it.
  // A payment left unconfirmed before a reload or navigation is restored from this tab's sessionStorage.
  const [pending] = useState<PendingPayment | null>(() => loadPending(job.id))
  const attemptKey = useRef<string | null>(pending?.key ?? null)
  const attempt = {
    // The key of the payment being attempted: made once, reused until its outcome is known.
    get: () => (attemptKey.current ??= newIdempotencyKey()),
    // Stored from the moment of sending, until the outcome is known.
    begin: (values: Omit<PendingPayment, 'key' | 'savedAt'>) => {
      const key = (attemptKey.current ??= newIdempotencyKey())
      savePending(job.id, { key, ...values })
      return key
    },
    clear: () => {
      attemptKey.current = null
      clearPending(job.id)
    },
  }
  const [voidedNotice, setVoidedNotice] = useState('')
  const voidedRef = useRef<HTMLDivElement>(null)
  const [outcomeNotice, setOutcomeNotice] = useState(pending ? UNKNOWN_NOTICE : '')
  const [focusAmount, setFocusAmount] = useState(false)

  // Something was left unconfirmed: look at the real list before anything is resent.
  useEffect(() => {
    if (pending) void qc.invalidateQueries({ queryKey: ['job', job.id] })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The Void button is gone once its payment is voided, so focus moves to the confirmation.
  useEffect(() => {
    if (voidedNotice) voidedRef.current?.focus()
  }, [voidedNotice])

  useEffect(() => {
    if (recorded) notice.current?.focus()
  }, [recorded])

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['job', job.id] })
    void qc.invalidateQueries({ queryKey: ['jobs'] })
    void qc.invalidateQueries({ queryKey: ['receipts'] })
  }

  const voidMutation = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) =>
      api.post('/api/v1/payments/{payment_id}/void', { params: { payment_id: id }, body: { reason } }),
    onSuccess: (result) => {
      setVoiding(null)
      setVoidedNotice(
        `Payment of ${formatMoney(result.amount)} voided.${result.receipt ? ` Receipt ${result.receipt.receipt_number} is now cancelled.` : ''}`,
      )
      refresh()
    },
  })

  const summary = payments.data?.summary ?? job.payment_summary
  const cancelled = job.status === 'cancelled'
  const balance = summary?.balance ?? '0'
  const due = Number(balance) > 0
  const toGiveBack = cancelled && Number(summary?.paid ?? '0') > 0
  const showForm = canRecord && !cancelled && due && !recorded

  return (
    <div>
      {summary ? (
        <dl className="facts">
          <div>
            <dt>Fees total</dt>
            <dd>{formatMoney(summary.fees_total)}</dd>
          </div>
          <div>
            <dt>Paid</dt>
            <dd>{formatMoney(summary.paid)}</dd>
          </div>
          <div>
            <dt>Balance</dt>
            <dd>{formatMoney(summary.balance)}</dd>
          </div>
          <div>
            <dt>Payment status</dt>
            <dd>{paymentStateLabel(summary.state)}</dd>
          </div>
        </dl>
      ) : (
        <Empty>No payment information.</Empty>
      )}

      {toGiveBack && (
        <div className="notice notice-warning">
          This job was cancelled, but {formatMoney(summary?.paid)} was received.{' '}
          {isAdmin ? 'Give it back, then void the payment.' : 'An admin gives it back and voids the payment.'}
        </div>
      )}

      {recorded && (
        <div ref={notice} tabIndex={-1} className="notice">
          <p role="status" style={{ marginTop: 0 }}>
            {recorded.replayed
              ? `This payment was already recorded earlier, so nothing new was added. Receipt ${recorded.receipt?.receipt_number ?? ''}.`
              : `Payment of ${formatMoney(recorded.amount)} recorded. Receipt ${recorded.receipt?.receipt_number ?? ''}.`}
          </p>
          {recorded.status === 'voided' && <p>This payment has since been voided.</p>}
          {recorded.receipt && (
            <>
              <ReceiptPrint receiptId={recorded.receipt.id} receiptNumber={recorded.receipt.receipt_number} printCount={0} />
              <p>
                <Link to={`/receipts/${recorded.receipt.id}`}>Open receipt {recorded.receipt.receipt_number}</Link>
              </p>
            </>
          )}
          {canRecord && !cancelled && due && (
            <button type="button" className="btn" onClick={() => {
                setRecorded(null)
                setFocusAmount(true)
              }}>
              Record another payment
            </button>
          )}
        </div>
      )}

      {voidedNotice && (
        <div ref={voidedRef} tabIndex={-1} role="status" className="notice">
          {voidedNotice}
        </div>
      )}

      {outcomeNotice && (
        <div role="alert" className="notice notice-warning">
          {outcomeNotice}
        </div>
      )}

      {payments.isPending && <Loading label="Loading payments..." />}
      {payments.isError && <ErrorNotice error={payments.error} onRetry={() => void payments.refetch()} />}
      {payments.data && payments.data.items.length === 0 && <Empty>No payments recorded yet.</Empty>}
      {payments.data && payments.data.items.length > 0 && (
        <TableWrap>
          <table>
            <caption className="visually-hidden">Payments</caption>
            <thead>
              <tr>
                <th scope="col">Receipt</th>
                <th scope="col">Service</th>
                <th scope="col" className="num">
                  Amount
                </th>
                <th scope="col" className="num">
                  Balance
                </th>
                <th scope="col">Type</th>
                <th scope="col">Status</th>
                {isAdmin && <th scope="col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {payments.data.items.map((p) => (
                <ClickableRow key={p.id} to={p.receipt ? `/receipts/${p.receipt.id}` : undefined}>
                  <td>
                    {p.receipt ? <Link to={`/receipts/${p.receipt.id}`}>{p.receipt.receipt_number}</Link> : '-'}
                    <span className="hint date"> {formatDateTime(p.received_at)}</span>
                  </td>
                  <td>{job.service?.name ?? '-'}</td>
                  <td className="num">{formatMoney(p.amount)}</td>
                  <td className="num">{formatMoney(p.balance_after)}</td>
                  <td>{paymentMethodLabel(p.method)}</td>
                  <td>
                    {p.status === 'voided' ? (
                      <>
                        <span className="status-cancelled">Voided</span>
                        {p.void_reason && <span className="hint"> Reason: {p.void_reason}</span>}
                      </>
                    ) : (
                      'Received'
                    )}
                  </td>
                  {isAdmin && (
                    <td>
                      {p.status === 'received' ? (
                        <button type="button" className="btn btn-danger" onClick={() => {
                            voidMutation.reset()
                            setVoidedNotice('')
                            setVoiding(p)
                          }}>
                          Void<span className="visually-hidden"> payment of {formatMoney(p.amount)}</span>
                        </button>
                      ) : (
                        '-'
                      )}
                    </td>
                  )}
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}

      {cancelled && !toGiveBack && <p className="hint">This job is cancelled, so payments cannot be recorded.</p>}
      {!cancelled && !due && summary && summary.state !== 'no_fees' && !recorded && (
        <p className="hint">Nothing is due on this job.</p>
      )}
      {!cancelled && summary?.state === 'no_fees' && <p className="hint">Add fees before recording a payment.</p>}

      {showForm && (
        <RecordPaymentForm
          jobId={job.id}
          balance={balance}
          attempt={attempt}
          restored={pending}
          focusOnMount={focusAmount}
          onOutcome={(text) => {
            setOutcomeNotice(text)
            if (text) refresh()
          }}
          onRecorded={(r) => {
            setOutcomeNotice('')
            setFocusAmount(false)
            setRecorded(r)
            refresh()
          }}
        />
      )}

      {voiding && (
        <ReasonDialog
          title="Void this payment"
          intro={
            <p style={{ margin: 0 }}>
              This cancels the payment of {formatMoney(voiding.amount)} and its receipt
              {voiding.receipt ? ` ${voiding.receipt.receipt_number}` : ''}. The receipt number is kept and shown as
              cancelled.
            </p>
          }
          reasonLabel="Reason for voiding"
          suggestions={VOID_REASONS}
          submitLabel="Void payment"
          pendingLabel="Voiding..."
          danger
          pending={voidMutation.isPending}
          error={voidMutation.error}
          onSubmit={(reason) => voidMutation.mutate({ id: voiding.id, reason })}
          onClose={() => setVoiding(null)}
        />
      )}
    </div>
  )
}

const UNKNOWN_NOTICE =
  "We couldn't confirm this payment. Check the payments list below before trying again; trying again is safe and won't record it twice."
const DUPLICATE_NOTICE = 'This payment was already recorded. Check the payments list below.'

/** The UPI transaction ID is on another payment: nothing was recorded, and the person decides. */
const referenceUsed = (err: unknown): boolean =>
  err instanceof ApiError && err.status === 409 && (err.body as { reference_used?: unknown } | null)?.reference_used === true

/** The server may or may not have recorded the payment (no answer, or a server fault). */
function outcomeUnknown(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true
  return err.kind === 'network' || err.status >= 500
}

function RecordPaymentForm({
  jobId,
  balance,
  attempt,
  restored,
  focusOnMount,
  onOutcome,
  onRecorded,
}: {
  jobId: number
  balance: string
  attempt: { begin: (v: Omit<PendingPayment, 'key' | 'savedAt'>) => string; clear: () => void }
  restored: PendingPayment | null
  focusOnMount: boolean
  onOutcome: (notice: string) => void
  onRecorded: (r: PaymentRecorded) => void
}) {
  const once = useOnce()
  // null = the person has not typed an amount, so it follows the balance.
  const [typedAmount, setTypedAmount] = useState<string | null>(restored?.amount ?? null)
  const amount = typedAmount ?? (Number(balance) > 0 ? Number(balance).toFixed(2) : '')
  // An attempt kept from before with a type that is no longer offered is retried as cash: its key makes the server say if it was recorded.
  const [method, setMethod] = useState<NewPaymentMethod>(PAYMENT_METHODS.find((m) => m === restored?.method) ?? 'cash')
  const [reference, setReference] = useState(restored?.reference ?? '')
  const [pasteProblem, setPasteProblem] = useState<string>()
  const [notes, setNotes] = useState(restored?.notes ?? '')
  const [touched, setTouched] = useState(false)
  const amountInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (focusOnMount) amountInput.current?.focus()
  }, [focusOnMount])

  const mutation = useMutation({
    mutationFn: (v: { key: string; amount: string; method: NewPaymentMethod; reference: string; notes: string; allowUsed: boolean }) =>
      api.post('/api/v1/jobs/{job_id}/payments', {
        params: { job_id: jobId },
        headers: { 'Idempotency-Key': v.key },
        body: {
          amount: v.amount,
          method: v.method,
          reference_number: v.reference || null,
          notes: v.notes || null,
          allow_used_reference: v.allowUsed,
        },
      }),
    onSuccess: (result) => {
      attempt.clear()
      setTypedAmount(null)
      setReference('')
      setNotes('')
      setTouched(false)
      onRecorded(result)
    },
    onError: (err) => {
      if (outcomeUnknown(err)) {
        // Keep the key: the next submit is a retry of the same payment, even if details were edited.
        onOutcome(UNKNOWN_NOTICE)
      } else if (referenceUsed(err)) {
        attempt.clear()
        onOutcome('')
      } else if (err instanceof ApiError && err.status === 409) {
        // The server already holds a payment under this key, so it was recorded.
        attempt.clear()
        onOutcome(DUPLICATE_NOTICE)
      } else {
        // Refused, nothing recorded: a corrected payment is a new one.
        attempt.clear()
        onOutcome('')
      }
    },
  })

  const errors = validate({ amount, method, reference }, balance)
  const refRule = REFERENCE_RULES[method as keyof typeof REFERENCE_RULES]
  const record = (allowUsed: boolean) => {
    setTouched(true)
    setPasteProblem(undefined)
    if (errors.amount || errors.reference) return
    const values = {
      amount: Number(amount.trim()).toFixed(2),
      method,
      reference: method === 'cash' ? '' : normaliseReference(reference),
      notes: notes.trim(),
    }
    const key = attempt.begin(values)
    void once(() => mutation.mutateAsync({ key, ...values, allowUsed }))
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    record(false)
  }
  // Until the ID is changed.
  const usedAlready = referenceUsed(mutation.error) && normaliseReference(reference) === mutation.variables?.reference

  // The server's reference rule arrives as a whole-form 422: show it at the reference field.
  const refusal = mutation.error instanceof ApiError && mutation.error.kind === 'validation' ? mutation.error : null
  const refRefusal = refusal
    ? (refusal.fieldErrors.reference_number ??
      (Object.values(REFERENCE_RULES).some((r) => r?.error === refusal.message) ? refusal.message : undefined))
    : undefined
  const showError = !refRefusal && mutation.isError && !outcomeUnknown(mutation.error) && !(mutation.error instanceof ApiError && mutation.error.status === 409)

  return (
    <form onSubmit={submit} noValidate aria-label="Record a payment" className="section">
      <h3>Record payment</h3>
      <p className="hint">Balance due: {formatMoney(balance)}</p>
      <Field label="Amount received (INR)" error={touched ? errors.amount : undefined}>
        {(p) => (
          <input
            {...p}
            ref={amountInput}
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setTypedAmount(e.target.value)}
            autoComplete="off"
          />
        )}
      </Field>
      <Field label="Method">
        {(p) => (
          <select
            {...p}
            value={method}
            onChange={(e) => {
              setMethod(e.target.value as NewPaymentMethod)
              // A card code is never a UPI ID, nor the other way round.
              setReference('')
              setPasteProblem(undefined)
            }}
          >
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {paymentMethodLabel(m)}
              </option>
            ))}
          </select>
        )}
      </Field>
      {refRule && (
        <Field label={refRule.label} hint={refRule.hint} error={pasteProblem ?? (touched || reference !== '' ? (errors.reference ?? refRefusal) : undefined)}>
          {(p) =>
            method === 'upi' ? (
              <input
                {...p}
                type="text"
                inputMode="numeric"
                value={reference}
                onChange={(e) => {
                  const { value, problem } = upiTyped(e, reference)
                  setReference(value)
                  setPasteProblem(problem)
                }}
                autoComplete="off"
              />
            ) : (
              <input {...p} type="text" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} autoComplete="off" />
            )
          }
        </Field>
      )}
      <Field label="Notes (optional)">
        {(p) => (
          <SuggestBox inputId={p.id} options={paymentNoteSuggestions(method, Number(amount) > 0 ? Number(amount) < Number(balance) : null)} value={notes} onPick={setNotes} maxLength={1000}>
            <textarea {...p} rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </SuggestBox>
        )}
      </Field>
      {showError && (
        <div role="alert" className="notice notice-error">
          {message(mutation.error)}
        </div>
      )}
      {usedAlready && (
        <div role="alert" className="notice notice-warning">
          <p style={{ marginTop: 0 }}>{message(mutation.error)} Check the ID.</p>
          <button type="button" className="btn" onClick={() => record(true)}>
            It is right, record it
          </button>
        </div>
      )}
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={mutation.isPending}>
          {mutation.isPending ? 'Recording...' : 'Record payment'}
        </button>
      </div>
    </form>
  )
}
