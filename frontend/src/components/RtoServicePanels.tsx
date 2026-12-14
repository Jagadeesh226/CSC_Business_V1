import type { CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api } from '../lib/api'
import { Icon, type IconName } from './Icon'
import { ServiceTile } from './ServiceTile'
import { Empty, ErrorNotice, Loading } from './Status'

type Tab = 'rto_vahan' | 'rto_sarthi'

const PANELS: Record<Tab, { title: string; subtitle: string; icon: IconName; accent: string }> = {
  rto_vahan: { title: 'RTO Vahan', subtitle: 'Vehicle registration & transport services', icon: 'vehicle', accent: '#0f766e' },
  rto_sarthi: { title: 'RTO Sarthi', subtitle: 'Driving licence & learning services', icon: 'licence', accent: '#c2410c' },
}

/** The two service panels at the top of the Vehicles page: RTO Vahan and RTO Sarthi. */
export function RtoServicePanels() {
  return (
    <div className="rto-panels">
      <RtoPanel tab="rto_vahan" />
      <RtoPanel tab="rto_sarthi" />
    </div>
  )
}

function RtoPanel({ tab }: { tab: Tab }) {
  const { title, subtitle, icon, accent } = PANELS[tab]
  const isAdmin = useMe().data?.role === 'admin'
  const services = useQuery({
    queryKey: ['services', tab, 'active', 'popular'],
    queryFn: () => api.get('/api/v1/services', { query: { tab, active: true, sort: 'popular' } }),
  })
  // Only for the subtitle: the admin's description of the tab's category, when there is one.
  const categories = useQuery({
    queryKey: ['service-categories', tab, 'active'],
    queryFn: () => api.get('/api/v1/service-categories', { query: { tab, active: true } }),
  })
  const described = categories.data?.find((c) => (c.description ?? '').trim() !== '')
  const headingId = `${tab}-heading`
  return (
    <section className={`card rto-panel rto-panel-${tab}`} aria-labelledby={headingId} style={{ '--accent': accent } as CSSProperties}>
      <div className="rto-panel-head">
        <span className="rto-panel-icon">
          <Icon name={icon} />
        </span>
        <div>
          <h2 id={headingId}>{title}</h2>
          <p className="rto-panel-sub">{described?.description?.trim() || subtitle}</p>
        </div>
      </div>
      <div className="rto-panel-body">
        {services.isPending && <Loading label={`Loading ${title} services...`} />}
        {services.isError && <ErrorNotice error={services.error} onRetry={() => void services.refetch()} />}
        {services.data && services.data.length === 0 && (
          <Empty>{isAdmin ? `No services yet. Add services to the ${title} tab in Service catalogue.` : 'No services here yet.'}</Empty>
        )}
        {services.data && services.data.length > 0 && (
          <ul className="dept-grid rto-grid">
            {services.data.map((s) => (
              <li key={s.id}>
                <ServiceTile id={s.id} name={s.name} logoVersion={s.logo_version} subtitle={s.description} to={`/jobs/new?service_id=${s.id}`} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
