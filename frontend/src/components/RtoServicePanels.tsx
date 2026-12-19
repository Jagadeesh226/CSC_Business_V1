import { useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api } from '../lib/api'
import { Icon, type IconName } from './Icon'
import { Logo } from './Logo'
import { ServiceTile } from './ServiceTile'
import { Empty, ErrorNotice, Loading } from './Status'

type Tab = 'rto_vahan' | 'rto_sarthi' | 'vehicle_insurance'

// Colours: .rto-panel-rto_vahan / .rto-panel-rto_sarthi / .rto-panel-vehicle_insurance in pages.css, values in tokens.css.
const PANELS: Record<Tab, { title: string; subtitle: string; icon: IconName }> = {
  rto_vahan: { title: 'RTO Vahan', subtitle: 'Vehicle registration & transport services', icon: 'vehicle' },
  rto_sarthi: { title: 'RTO Sarthi', subtitle: 'Driving licence & learning services', icon: 'licence' },
  vehicle_insurance: { title: 'Vehicle Insurance', subtitle: 'New policies, renewals & claims', icon: 'insurance' },
}

/** The service panels at the top of the Vehicles page: RTO Vahan, RTO Sarthi and Vehicle Insurance. */
export function RtoServicePanels() {
  return (
    <div className="rto-panels" id="vehicle-services">
      <RtoPanel tab="rto_vahan" />
      <RtoPanel tab="rto_sarthi" />
      <RtoPanel tab="vehicle_insurance" />
    </div>
  )
}

function RtoPanel({ tab }: { tab: Tab }) {
  const { title, subtitle, icon } = PANELS[tab]
  const isAdmin = useMe().data?.role === 'admin'
  const services = useQuery({
    queryKey: ['services', tab, 'active', 'popular'],
    queryFn: () => api.get('/api/v1/services', { query: { tab, active: true, sort: 'popular' } }),
  })
  // For the header only: the tab's category logo and description, when the admin set them.
  const categories = useQuery({
    queryKey: ['service-categories', tab, 'active'],
    queryFn: () => api.get('/api/v1/service-categories', { query: { tab, active: true } }),
  })
  // A tab can hold several categories: take them in the admin's order (sort_order, then id),
  // and use the first one that has a description, and the first one that has a logo.
  const ordered = [...(categories.data ?? [])].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
  const described = ordered.find((c) => (c.description ?? '').trim() !== '')
  const withLogo = ordered.find((c) => c.logo_version !== null)
  const headingId = `${tab}-heading`
  return (
    <section className={`card rto-panel rto-panel-${tab}`} aria-labelledby={headingId}>
      <div className="rto-panel-head">
        {withLogo ? (
          <span className="rto-panel-icon rto-panel-icon-logo">
            <Logo kind="category" id={withLogo.id} version={withLogo.logo_version} name={withLogo.name} size="md" />
          </span>
        ) : (
          <span className="rto-panel-icon">
            <Icon name={icon} />
          </span>
        )}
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
