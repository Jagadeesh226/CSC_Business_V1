import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatDateTime, statusLabel } from '../lib/format'
import { Empty, ErrorNotice, Loading } from './Status'
import { TableWrap } from './TableWrap'

export function StatusHistory({ jobId }: { jobId: number }) {
  const history = useQuery({
    queryKey: ['job', jobId, 'status-history'],
    queryFn: () => api.get('/api/v1/jobs/{job_id}/status-history', { params: { job_id: jobId } }),
  })
  if (history.isPending) return <Loading label="Loading history..." />
  if (history.isError) return <ErrorNotice error={history.error} onRetry={() => void history.refetch()} />
  if (history.data.length === 0) return <Empty>No status changes yet.</Empty>
  return (
    <TableWrap>
      <table>
        <caption className="visually-hidden">Status history</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Change</th>
            <th scope="col">By</th>
            <th scope="col">Reason</th>
          </tr>
        </thead>
        <tbody>
          {history.data.map((h) => (
            <tr key={h.id}>
              <td className="date">{formatDateTime(h.changed_at)}</td>
              <td>
                {h.old_status ? `${statusLabel(h.old_status)} to ${statusLabel(h.new_status)}` : statusLabel(h.new_status)}
              </td>
              <td>{h.changed_by?.name ?? '-'}</td>
              <td>{h.reason ?? '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}
