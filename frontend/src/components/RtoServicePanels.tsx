import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api } from '../lib/api'
import { Logo } from './Logo'
import { Empty, ErrorNotice, Loading } from './Status'

type Tab = 'rto_vahan' | 'rto_sarthi'

/** The two service panels at the top of the Vehicles page: RTO Vahan and RTO Sarthi. */
export function RtoServicePanels() {
  return (
    <div className="rto-panels">
      <RtoPanel tab="rto_vahan" title="RTO Vahan" />
      <RtoPanel tab="rto_sarthi" title="RTO Sarthi" />
    </div>
  )
}

function RtoPanel({ tab, title }: { tab: Tab; title: string }) {
  const isAdmin = useMe().data?.role === 'admin'
  const services = useQuery({
    queryKey: ['services', tab, 'active', 'popular'],
    queryFn: () => api.get('/api/v1/services', { query: { tab, active: true, sort: 'popular' } }),
  })
  const headingId = `${tab}-heading`
  return (
    <section className="card rto-panel" aria-labelledby={headingId}>
      <h2 id={headingId}>{title}</h2>
      {services.isPending && <Loading label={`Loading ${title} services...`} />}
      {services.isError && <ErrorNotice error={services.error} onRetry={() => void services.refetch()} />}
      {services.data && services.data.length === 0 && (
        <Empty>{isAdmin ? `No services yet. Add services to the ${title} tab in Service catalogue.` : 'No services here yet.'}</Empty>
      )}
      {services.data && services.data.length > 0 && (
        <ul className="dept-grid rto-grid">
          {services.data.map((s) => (
            <li key={s.id}>
              <Link to={`/jobs/new?service_id=${s.id}`} className="dept-card">
                <Logo kind="service" id={s.id} version={s.logo_version} name={s.name} size="lg" />
                <span className="dept-name">{s.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
