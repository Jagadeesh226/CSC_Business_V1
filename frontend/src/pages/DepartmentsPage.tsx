import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { ServiceTile } from '../components/ServiceTile'
import { accentClass } from '../lib/accent'
import { Empty, ErrorNotice, Loading } from '../components/Status'

/** Active departments (not the vehicle tabs), most used first, each a large link. */
export function DepartmentsPage() {
  const departments = useQuery({
    queryKey: ['service-categories', 'departments', 'popular'],
    queryFn: () => api.get('/api/v1/service-categories', { query: { tab: 'departments', active: true, sort: 'popular' } }),
  })
  const services = useQuery({
    queryKey: ['services', 'departments', 'active'],
    queryFn: () => api.get('/api/v1/services', { query: { tab: 'departments', active: true } }),
  })

  const counts = new Map<number, number>()
  for (const s of services.data ?? []) counts.set(s.category.id, (counts.get(s.category.id) ?? 0) + 1)

  return (
    <div>
      <div className="page-head">
        <h1>Departments</h1>
      </div>
      <p className="hint">Choose a department, then the service, to start a new job.</p>
      {departments.isPending && <Loading label="Loading departments..." />}
      {departments.isError && <ErrorNotice error={departments.error} onRetry={() => void departments.refetch()} />}
      {services.isError && <ErrorNotice error={services.error} onRetry={() => void services.refetch()} />}
      {departments.data && departments.data.length === 0 && <Empty>No departments yet.</Empty>}
      {departments.data && departments.data.length > 0 && (
        <ul className="dept-grid dept-grid-compact">
          {departments.data.map((d) => {
            const n = counts.get(d.id)
            return (
              <li key={d.id}>
                <ServiceTile kind="category" id={d.id} name={d.name} logoVersion={d.logo_version} subtitle={d.description} to={`/departments/${d.id}`} accentClass={accentClass(d.id)}>
                  <span className="dept-count">{n === undefined ? (services.isSuccess ? '0 services' : '') : n === 1 ? '1 service' : `${n} services`}</span>
                </ServiceTile>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
