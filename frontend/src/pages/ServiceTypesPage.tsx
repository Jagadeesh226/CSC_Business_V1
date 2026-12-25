import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { positiveId } from '../lib/admin'
import { typesOf } from '../lib/serviceTypes'
import { Logo } from '../components/Logo'
import { ErrorNotice, Loading } from '../components/Status'
import { TypeLinks } from '../components/TypeChoice'
import { NotFoundPage } from './NotFoundPage'

/** A department's service that comes in types: choose one, and New Job opens with it. */
export function ServiceTypesPage() {
  const params = useParams()
  const categoryId = positiveId(params.id ?? null)
  const serviceId = positiveId(params.serviceId ?? null)
  // The same question New Job asks, so it opens with the answer.
  const service = useQuery({
    queryKey: ['service', serviceId],
    queryFn: () => api.get('/api/v1/services/{service_id}', { params: { service_id: serviceId ?? 0 } }),
    enabled: serviceId !== undefined,
    retry: false,
  })

  if (categoryId === undefined || serviceId === undefined) return <NotFoundPage />
  if (service.isPending) return <Loading label="Loading service..." />
  if (service.error instanceof ApiError && service.error.status === 404) return <NotFoundPage />
  if (service.isError) return <ErrorNotice error={service.error} onRetry={() => void service.refetch()} />
  const s = service.data
  const types = typesOf(s)
  if (s.category.id !== categoryId || !s.is_active || types.length === 0) return <NotFoundPage />

  return (
    <div>
      <p>
        <Link to={`/departments/${categoryId}`}>Back to {s.category.name}</Link>
      </p>
      <div className="dept-head">
        <Logo kind="service" id={s.id} version={s.logo_version} name={s.name} />
        <h1>{s.name}</h1>
      </div>
      <h2>Select the type</h2>
      <TypeLinks serviceId={s.id} types={types} />
    </div>
  )
}
