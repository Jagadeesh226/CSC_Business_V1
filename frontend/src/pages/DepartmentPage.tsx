import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { positiveId } from '../lib/admin'
import { formatMoney } from '../lib/format'
import { Icon } from '../components/Icon'
import { Logo } from '../components/Logo'
import { ServiceTile } from '../components/ServiceTile'
import { serviceStartPath, typesOf } from '../lib/serviceTypes'
import { accentClass } from '../lib/accent'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { NotFoundPage } from './NotFoundPage'

/** One department: its active services, most used first. A service starts a new job; one that comes in types shows those first. */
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
  if (departments.isError) return <ErrorNotice error={departments.error} onRetry={() => void departments.refetch()} />
  const dept = departments.data.find((d) => d.id === categoryId)
  if (!dept) return <NotFoundPage />

  return (
    <div className={accentClass(dept.id)}>
      <p>
        <Link to="/departments">Back to Departments</Link>
      </p>
      <div className="dept-head">
        <Logo kind="category" id={dept.id} version={dept.logo_version} name={dept.name} size="lg" />
        <h1>{dept.name}</h1>
        {dept.code === 'BILLS' && (
          <Link to="/electricity-bills" className="btn btn-primary dept-head-action">
            <Icon name="bolt" />
            Electricity bills
          </Link>
        )}
      </div>
      {services.isPending && <Loading label="Loading services..." />}
      {services.isError && <ErrorNotice error={services.error} onRetry={() => void services.refetch()} />}
      {services.data && services.data.length === 0 && <Empty>No services in this department yet.</Empty>}
      {services.data && services.data.length > 0 && (
        <ul className="dept-grid dept-grid-compact">
          {services.data.map((s) => (
            <li key={s.id}>
              <ServiceTile id={s.id} name={s.name} logoVersion={s.logo_version} subtitle={s.description} to={serviceStartPath(s)}>
                {s.fee_type === 'fixed' && s.default_service_fee && <span className="dept-count">{formatMoney(s.default_service_fee)}</span>}
                {typesOf(s).length > 0 && <span className="dept-count">{typesOf(s).length} types</span>}
              </ServiceTile>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
