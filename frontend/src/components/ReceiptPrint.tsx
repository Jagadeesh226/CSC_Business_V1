import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError, postBlob } from '../lib/api'

/**
 * Prints a receipt only when the button is pressed. The server counts every
 * print: the first is the original, later ones say DUPLICATE COPY. So nothing
 * here runs on load, on re-render or in the background.
 */
export function ReceiptPrint({
  receiptId,
  receiptNumber,
  printCount,
}: {
  receiptId: number
  receiptNumber: string
  /** How many times the server says it has been printed (0 means the next print is the original). */
  printCount: number
}) {
  const qc = useQueryClient()
  const [url, setUrl] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [count, setCount] = useState(0)
  const [lastWasDuplicate, setLastWasDuplicate] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const busy = useRef(false)
  const current = useRef<string | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)

  // Free the local address when it is replaced and when leaving the page.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      controller.current?.abort()
      if (current.current) URL.revokeObjectURL(current.current)
      current.current = null
    }
  }, [])

  // The next print is a duplicate if the server already counted one, or we printed one here.
  const willBeDuplicate = printCount > 0 || count > 0

  const print = async () => {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError('')
    const duplicate = willBeDuplicate
    const ctl = new AbortController()
    controller.current = ctl
    try {
      const blob = await postBlob('/api/v1/receipts/{receipt_id}/print', { params: { receipt_id: receiptId }, signal: ctl.signal })
      if (!mounted.current || ctl.signal.aborted) return
      const next = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
      if (current.current) URL.revokeObjectURL(current.current)
      current.current = next
      setUrl(next)
      setCount((c) => c + 1)
      setLastWasDuplicate(duplicate)
      // The print was counted by the server: refresh the receipt (print count).
      void qc.invalidateQueries({ queryKey: ['receipts'] })
    } catch (err) {
      if (!mounted.current || ctl.signal.aborted) return
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')
    } finally {
      busy.current = false
      if (mounted.current) setPending(false)
    }
  }

  const openPrintDialog = () => {
    try {
      frame.current?.contentWindow?.focus()
      frame.current?.contentWindow?.print()
    } catch {
      setError('The print dialog could not be opened. Use "Open in a new tab" and print from there.')
    }
  }

  return (
    <div>
      <div className="actions">
        <button type="button" className="btn btn-primary" onClick={() => void print()} disabled={pending}>
          {pending ? 'Preparing...' : willBeDuplicate ? 'Print another copy' : 'Print receipt'}
          <span className="visually-hidden"> {receiptNumber}</span>
        </button>
      </div>
      <p className="hint">
        {willBeDuplicate
          ? 'This receipt was printed before, so the next print will say DUPLICATE COPY. Every print is recorded.'
          : 'The first print is the original. Every later print says DUPLICATE COPY and is recorded.'}
      </p>
      {error && (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      )}
      {url && (
        <div>
          <p role="status">
            {lastWasDuplicate ? 'Duplicate copy ready to print (marked DUPLICATE COPY).' : 'Original receipt ready to print.'}
          </p>
          <iframe ref={frame} src={url} title={`Receipt ${receiptNumber} PDF`} className="receipt-frame" />
          <div className="actions">
            <button type="button" className="btn" onClick={openPrintDialog}>
              Open the print dialog
            </button>
            <a className="btn" href={url} target="_blank" rel="noopener noreferrer">
              Open in a new tab<span className="visually-hidden"> (receipt {receiptNumber})</span>
            </a>
          </div>
        </div>
      )}
    </div>
  )
}
