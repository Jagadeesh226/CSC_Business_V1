import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { positiveId } from '../lib/admin'
import { formatMoney } from '../lib/format'
import { Logo } from '../components/Logo'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { NotFoundPage } from './NotFoundPage'

/** One department: its active services, most used first. A service starts a new job. */
export function DepartmentPage() {
  const { id } = useParams()
  const categoryId = positiveId(id ?? null)
  const departments = useQuery({
    queryKey: ['service-categories', 'departments', 'popular'],
    queryFn: () => api.get('/api/v1/service-categories', { query: { tab: 'departments', active: true, sort: 'popular' } }),
    enabled: categoryId !== undefined,
  })
  const services = useQuery({
    queryKey: ['services', 'department', categoryId, 'popular'],
    queryFn: () => api.get('/api/v1/services', { query: { category_id: categoryId, active: true, sort: 'popular' } }),
    enabled: categoryId !== undefined,
  })

  if (categoryId === undefined) return <NotFoundPage />
  if (departments.isPending) return <Loading label="Loading department..." />
  if (departments.isError) {
    if (departments.error instanceof ApiError && departments.error.status === 404) return <NotFoundPage />
    return <ErrorNotice error={departments.error} onRetry={() => void departments.refetch()} />
  }
  const dept = departments.data.find((d) => d.id === categoryId)
  if (!dept) return <NotFoundPage />

  return (
    <div>
      <p>
        <Link to="/departments">Back to Departments</Link>
      </p>
      <div className="dept-head">
        <Logo kind="category" id={dept.id} version={dept.logo_version} name={dept.name} size="lg" />
        <h1>{dept.name}</h1>
      </div>
      <p className="hint">Choose a service to start a new job.</p>
      {services.isPending && <Loading label="Loading services..." />}
      {services.isError && <ErrorNotice error={services.error} onRetry={() => void services.refetch()} />}
      {services.data && services.data.length === 0 && <Empty>No services in this department yet.</Empty>}
      {services.data && services.data.length > 0 && (
        <ul className="dept-grid">
          {services.data.map((s) => (
            <li key={s.id}>
              <Link to={`/jobs/new?service_id=${s.id}`} className="dept-card">
                <Logo kind="service" id={s.id} version={s.logo_version} name={s.name} size="lg" />
                <span className="dept-name">{s.name}</span>
                {s.fee_type === 'fixed' && s.default_service_fee && <span className="dept-meta">{formatMoney(s.default_service_fee)}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
