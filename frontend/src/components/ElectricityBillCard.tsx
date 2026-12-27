import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { copyText } from '../lib/clipboard'
import { PAYMENT_SITE_URL, detailText, dueText, type ElectricityBill } from '../lib/electricity'
import { formatDateTime, formatMoney } from '../lib/format'
import { errorText } from '../lib/vehicles'
import { ConfirmDialog } from './ConfirmDialog'
import { StatusBadge } from './StatusBadge'

/** One bill: who it is for, what is due and when, and everything the electricity site shows about it. */
export function ElectricityBillCard({
  bill,
  heading: Heading = 'h2',
  onChanged,
  onRemoved,
}: {
  bill: ElectricityBill
  heading?: 'h1' | 'h2' | 'h3'
  onChanged: (bill: ElectricityBill) => void
  onRemoved: () => void
}) {
  const qc = useQueryClient()
  const [removing, setRemoving] = useState(false)
  const [copied, setCopied] = useState<boolean | null>(null)
  const params = { bill_id: bill.id }
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['electricity-bills'] })
    void qc.invalidateQueries({ queryKey: ['notifications'] })
  }
  const pay = useMutation({
    mutationFn: (paid: boolean) => api.patch('/api/v1/electricity-bills/{bill_id}', { params, body: { paid } }),
    onSuccess: (updated) => {
      onChanged(updated)
      refresh()
    },
  })
  const remove = useMutation({
    mutationFn: () => api.delete('/api/v1/electricity-bills/{bill_id}', { params }),
    onSuccess: () => {
      setRemoving(false)
      onRemoved()
      refresh()
    },
  })
  const due = dueText(bill)
  const paid = bill.paid_at !== null

  return (
    <article className="bill-card" aria-label={`Bill of ${bill.name ?? bill.contract_account}`}>
      <div className="bill-card-head">
        <div>
          <Heading className="bill-card-name">{bill.name ?? 'No name shown'}</Heading>
          <StatusBadge tone={due.tone}>{due.text}</StatusBadge>
        </div>
        <strong className="bill-card-amount">{formatMoney(bill.amount)}</strong>
      </div>
      <dl className="facts">
        {bill.details
          .filter((d) => d.key !== 'name')
          .map((d) => (
            <div key={d.key}>
              <dt>{d.label}</dt>
              <dd>{detailText(d)}</dd>
            </div>
          ))}
        {bill.paid_at && (
          <div>
            <dt>Marked as paid</dt>
            <dd>
              {formatDateTime(bill.paid_at)}
              {bill.paid_by_name && ` by ${bill.paid_by_name}`}
            </dd>
          </div>
        )}
      </dl>
      <div className="actions">
        <button type="button" className={paid ? 'btn' : 'btn btn-primary'} disabled={pay.isPending} onClick={() => pay.mutate(!paid)}>
          {pay.isPending ? 'Saving...' : paid ? 'Not paid yet' : 'Mark as paid'}
        </button>
        {!paid && (
          <a className="btn" href={PAYMENT_SITE_URL} target="_blank" rel="noopener noreferrer" onClick={() => void copyText(bill.contract_account).then(setCopied)}>
            Open the payment site
          </a>
        )}
        {bill.can_remove && (
          <button type="button" className="btn btn-quiet" onClick={() => setRemoving(true)}>
            Remove
          </button>
        )}
      </div>
      <p role="status" className="hint page-status">
        {copied !== null && (copied ? `${bill.contract_account} copied. Paste it on the site.` : `Could not copy. Type ${bill.contract_account} on the site.`)}
      </p>
      {pay.isError && (
        <div role="alert" className="notice notice-error">
          {errorText(pay.error)}
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title="Remove this bill?"
          confirmLabel="Remove"
          pendingLabel="Removing..."
          danger
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate()}
          onClose={() => setRemoving(false)}
        >
          The bill of {bill.name ?? bill.contract_account} leaves the list, and nobody is reminded of it.
        </ConfirmDialog>
      )}
    </article>
  )
}
