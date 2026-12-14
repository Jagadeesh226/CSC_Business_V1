import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { VerifiedTick } from '../components/Toast'
import { documentStatusLabel, reviewKindLabel, reviewPath } from '../lib/documents'
import { formatDate, formatRelative } from '../lib/format'
import { ClickableRow } from '../components/ClickableRow'
import { Pagination } from '../components/Pagination'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { StatusBadge } from '../components/StatusBadge'
import { Tabs } from '../components/Tabs'
import { TableWrap } from '../components/TableWrap'

const PAGE_SIZE = 20
const READING_KIND: Record<string, string> = { registration_certificate: 'Registration certificate', vehicle_status_screenshot: 'Status screenshot' }
const READING_STATUS: Record<string, string> = {
  needs_check: 'Needs checking',
  conflict: "Belongs to another customer's vehicle",
  mismatch: 'Wrong vehicle or vehicle not added',
}

function positiveInt(value: string | null): number | undefined {
  const n = Number(value)
  return value && Number.isInteger(n) && n > 0 ? n : undefined
}

export function DocumentsPage() {
  const [params, setParams] = useSearchParams()
  const review = positiveInt(params.get('review'))
  const page = positiveInt(params.get('page')) ?? 1
  const customerId = positiveInt(params.get('customer_id'))
  const jobId = positiveInt(params.get('job_id'))
  const readings = params.get('view') === 'readings'

  const queue = useQuery({
    queryKey: ['review-queue', { page, customerId, jobId, readings }],
    queryFn: () =>
      api.get('/api/v1/review-queue', {
        query: { page, page_size: PAGE_SIZE, customer_id: customerId, job_id: jobId, ...(readings ? { vehicle_readings: true } : {}) },
      }),
    placeholderData: keepPreviousData,
    enabled: review === undefined,
  })

  // Older links (from the checklist and customer pages) use ?review=ID.
  if (review !== undefined) return <Navigate to={reviewPath(review)} replace />

  const setPage = (next: number) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev)
        if (next > 1) p.set('page', String(next))
        else p.delete('page')
        return p
      },
      { replace: true },
    )

  return (
    <div>
      <h1>Documents to review</h1>
      <Tabs
        label="Review lists"
        active={readings ? 'readings' : 'documents'}
        onSelect={(key) =>
          setParams(
            (prev) => {
              const p = new URLSearchParams(prev)
              p.delete('page')
              if (key === 'readings') p.set('view', 'readings')
              else p.delete('view')
              return p
            },
            { replace: true },
          )
        }
        tabs={[
          { key: 'documents', label: 'Documents' },
          { key: 'readings', label: 'Vehicle readings' },
        ]}
      />
      {(customerId || jobId) && (
        <p className="hint">
          Showing only {customerId ? `customer ${customerId}` : `job ${jobId}`}. <Link to="/documents">Show all</Link>
        </p>
      )}
      {queue.isPending && <Loading label="Loading documents to review..." />}
      {queue.isError && <ErrorNotice error={queue.error} onRetry={() => void queue.refetch()} />}
      {queue.data && queue.data.items.length === 0 && <Empty>{readings ? 'No vehicle readings to check' : 'Nothing to review'}</Empty>}
      {queue.data && queue.data.items.length > 0 && (
        <>
          <TableWrap>
            <table>
              <caption className="visually-hidden">{readings ? 'Vehicle readings waiting for a person' : 'Documents waiting for review'}</caption>
              <thead>
                <tr>
                  <th scope="col">Document</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Jobs</th>
                  <th scope="col">Review</th>
                  <th scope="col">Waiting since</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {queue.data.items.map((d) => (
                  <ClickableRow key={d.document_id} to={reviewPath(d.document_id)}>
                    <td>
                      <Link to={reviewPath(d.document_id)}>
                        {d.document_type?.name ?? 'Document'}
                        <span className="visually-hidden"> {d.filename}, open for review</span>
                      </Link>
                      <div className="hint">{d.filename}</div>
                    </td>
                    <td>
                      <Link to={`/customers/${d.customer.id}`}>{d.customer.name}</Link>
                    </td>
                    <td>
                      {d.jobs.length === 0
                        ? '-'
                        : d.jobs.map((j, i) => (
                            <span key={j.id}>
                              {i > 0 && ', '}
                              <Link to={`/jobs/${j.id}`}>{j.job_number}</Link>
                            </span>
                          ))}
                    </td>
                    <td>
                      <StatusBadge tone={d.review_kind === 'ocr_failed' ? 'danger' : 'warning'}>{reviewKindLabel(d.review_kind)}</StatusBadge>
                      {d.review_kind === 'vehicle_reading' && (
                        <div className="hint">
                          {READING_KIND[d.reading_kind ?? ''] ?? ''}
                          {d.reading_status ? `: ${READING_STATUS[d.reading_status] ?? d.reading_status}` : ''}
                        </div>
                      )}
                      {d.flagged_fields != null && d.flagged_fields > 0 && (
                        <div className="hint">
                          {d.flagged_fields} {d.flagged_fields === 1 ? 'field needs' : 'fields need'} a look
                        </div>
                      )}
                    </td>
                    <td>
                      {formatRelative(d.waiting_since)}
                      <div className="hint">{formatDate(d.waiting_since)}</div>
                    </td>
                    <td>
                      {d.status === 'verified' && <VerifiedTick />}
                      {documentStatusLabel(d.status)}
                    </td>
                  </ClickableRow>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <Pagination
            page={queue.data.page}
            totalPages={queue.data.total_pages}
            total={queue.data.total}
            onPage={setPage}
            label="Review queue pages"
          />
        </>
      )}
    </div>
  )
}
