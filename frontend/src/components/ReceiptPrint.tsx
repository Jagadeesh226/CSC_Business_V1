import { useEffect, useRef, useState } from 'react'
import { ApiError, postBlob } from '../lib/api'

/**
 * Prints a receipt only when the button is pressed. The server counts every
 * print: the first is the original, later ones say DUPLICATE COPY. So nothing
 * here runs on load, on re-render or in the background.
 */
export function ReceiptPrint({ receiptId, receiptNumber }: { receiptId: number; receiptNumber: string }) {
  const [url, setUrl] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [count, setCount] = useState(0)
  const busy = useRef(false)
  const current = useRef<string | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)

  // Free the local address when it is replaced and when leaving the page.
  useEffect(
    () => () => {
      if (current.current) URL.revokeObjectURL(current.current)
    },
    [],
  )

  const print = async () => {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError('')
    try {
      const blob = await postBlob('/api/v1/receipts/{receipt_id}/print', { params: { receipt_id: receiptId } })
      const next = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
      if (current.current) URL.revokeObjectURL(current.current)
      current.current = next
      setUrl(next)
      setCount((c) => c + 1)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')
    } finally {
      busy.current = false
      setPending(false)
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
          {pending ? 'Preparing...' : count === 0 ? 'Print receipt' : 'Print another copy'}
          <span className="visually-hidden"> {receiptNumber}</span>
        </button>
      </div>
      <p className="hint">The first print is the original. Every later print says DUPLICATE COPY and is recorded.</p>
      {error && (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      )}
      {url && (
        <div>
          <p role="status">
            {count === 1 ? 'Receipt ready to print.' : `Copy ${count} ready to print (marked as a duplicate).`}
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
