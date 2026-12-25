import { formatDate } from '../lib/format'
import { monthLabel, payParts, rupees } from '../lib/performance'
import type { PayRead } from '../lib/types'
import { PayWords } from './PaySlip'

/** The months that were paid, the latest first, with the words that came with them. */
export function PayHistory({ title, pays }: { title: string; pays: PayRead[] }) {
  if (pays.length === 0) return null
  return (
    <section className="card section pay-history" aria-labelledby="pays-heading">
      <h2 id="pays-heading">{title}</h2>
      <ul>
        {pays.map((p) => (
          <li key={p.id}>
            <h3>{monthLabel(p.month)}</h3>
            <strong className="pay-amount">{rupees(p.total)}</strong>
            <p>
              {payParts(p)}. Paid on {formatDate(p.paid_at)}.
            </p>
            <PayWords paid={p} />
          </li>
        ))}
      </ul>
    </section>
  )
}
