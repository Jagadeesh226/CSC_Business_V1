import { useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { positiveId } from '../lib/admin'
import { api } from '../lib/api'
import { useBillSearch, type ElectricityBill } from '../lib/electricity'
import { formatDateTime } from '../lib/format'
import { ElectricityBillCard } from '../components/ElectricityBillCard'
import { ErrorNotice, Loading } from '../components/Status'
import { NotFoundPage } from './NotFoundPage'

/** One electricity bill, opened from the list or from a notification. */
export function ElectricityBillPage() {
  const id = positiveId(useParams().id ?? null)
  return id === undefined ? <NotFoundPage /> : <Bill key={id} id={id} />
}

function Bill({ id }: { id: number }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const key = ['electricity-bills', 'one', id]
  const bill = useQuery({
    queryKey: key,
    queryFn: () => api.get('/api/v1/electricity-bills/{bill_id}', { params: { bill_id: id } }),
  })
  const keep = (b: ElectricityBill) => qc.setQueryData(key, b)
  // Next month the same number gives another bill: that one is opened.
  const { state, search } = useBillSearch((found) => (found.id === id ? keep(found) : void navigate(`/electricity-bills/${found.id}`)))

  if (bill.isPending) return <Loading label="Loading the bill..." />
  if (bill.isError) return <ErrorNotice error={bill.error} onRetry={() => void bill.refetch()} />
  const searching = state.phase === 'searching'
  return (
    <div>
      <section className="section card">
        <ElectricityBillCard bill={bill.data} heading="h1" onChanged={keep} onRemoved={() => void navigate('/electricity-bills', { replace: true })} />
      </section>
      <div className="actions bill-check">
        <button type="button" className="btn" disabled={searching} onClick={() => void search(bill.data.contract_account)}>
          {searching ? 'Searching...' : 'Check the site again'}
        </button>
        <span className="hint" role="status">
          {state.phase === 'slow'
            ? 'The electricity site is slow. Open this page again in a few minutes.'
            : `Details from ${formatDateTime(bill.data.checked_at)}, added by ${bill.data.created_by_name}.`}
        </span>
      </div>
      {state.phase === 'failed' && (
        <div role="alert" className="notice notice-error">
          {state.message}
        </div>
      )}
    </div>
  )
}
