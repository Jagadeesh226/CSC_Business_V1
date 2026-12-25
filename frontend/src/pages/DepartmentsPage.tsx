import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Icon } from '../components/Icon'
import { api } from '../lib/api'
import { ServiceTile } from '../components/ServiceTile'
import { accentClass } from '../lib/accent'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { matchDepartment, searchWords } from '../lib/departmentSearch'
import { newJobPath, serviceStartPath } from '../lib/serviceTypes'
import type { Service } from '../lib/types'

const VEHICLE_TABS = ['rto_vahan', 'rto_sarthi', 'vehicle_insurance'] as const
const VEHICLE_TILE = { name: 'Vehicle Insurance & RTO', description: 'RTO Vahan, RTO Sarthi and vehicle insurance vehicle rto vahan sarthi' }

/**
 * Active departments (not the vehicle tabs), most used first, each a large link,
 * then one fixed tile that opens the Vehicles tab (RTO Vahan, RTO Sarthi, Vehicle Insurance).
 * The search box filters the tiles by department name, description and service names; the
 * vehicle services are fetched only once something is typed.
 */
export function DepartmentsPage() {
  const departments = useQuery({
    queryKey: ['service-categories', 'departments', 'popular'],
    queryFn: () => api.get('/api/v1/service-categories', { query: { tab: 'departments', active: true, sort: 'popular' } }),
  })
  const services = useQuery({
    queryKey: ['services', 'departments', 'active'],
    queryFn: () => api.get('/api/v1/services', { query: { tab: 'departments', active: true } }),
  })

  const [term, setTerm] = useState('')
  const words = searchWords(term)
  const searching = words.length > 0
  const vehicleServices = useQuery({
    queryKey: ['services', 'vehicle-tabs', 'active'],
    queryFn: async () => (await Promise.all(VEHICLE_TABS.map((tab) => api.get('/api/v1/services', { query: { tab, active: true } })))).flat(),
    enabled: searching,
  })

  const byCategory = new Map<number, NonNullable<typeof services.data>>()
  for (const sv of services.data ?? []) byCategory.set(sv.category.id, [...(byCategory.get(sv.category.id) ?? []), sv])
  const shown = (departments.data ?? []).flatMap((d) => {
    const match = matchDepartment(words, d, byCategory.get(d.id) ?? [])
    return match ? [{ d, match }] : []
  })
  const vehicleMatch = matchDepartment(words, VEHICLE_TILE, vehicleServices.data ?? [])
  const nothing = searching && departments.isSuccess && services.isSuccess && shown.length === 0 && !vehicleMatch && !vehicleServices.isPending
  const matches = shown.length + (vehicleMatch ? 1 : 0)
  const clear = () => setTerm('')

  const counts = new Map<number, number>()
  for (const s of services.data ?? []) counts.set(s.category.id, (counts.get(s.category.id) ?? 0) + 1)

  return (
    <div>
      <div className="page-head">
        <h1>Departments</h1>
      </div>
      <div className="search-box">
        <label htmlFor="department-search" className="visually-hidden">
          Search departments or services
        </label>
        <input
          id="department-search"
          type="search"
          value={term}
          placeholder="Search departments or services"
          autoComplete="off"
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && term) {
              e.preventDefault()
              clear()
            }
          }}
        />
        {term && (
          <button type="button" className="btn btn-quiet" onClick={clear}>
            Clear search
          </button>
        )}
      </div>
      {departments.isPending && <Loading label="Loading departments..." />}
      {departments.isError && <ErrorNotice error={departments.error} onRetry={() => void departments.refetch()} />}
      {services.isError && <ErrorNotice error={services.error} onRetry={() => void services.refetch()} />}
      {departments.data && departments.data.length === 0 && !searching && <Empty>No departments yet.</Empty>}
      {/* Always present, so the number of results is announced as the person types. */}
      <p role="status" className="visually-hidden">
        {searching && !nothing && departments.isSuccess && services.isSuccess ? `${matches} ${matches === 1 ? 'match' : 'matches'}` : ''}
      </p>
      {searching && vehicleServices.isError && <ErrorNotice error={vehicleServices.error} onRetry={() => void vehicleServices.refetch()} />}
      {nothing && (
        <div>
          <Empty>No department or service matches &ldquo;{term.trim()}&rdquo;.</Empty>
          <button type="button" className="btn" onClick={clear}>
            Clear search
          </button>
        </div>
      )}
      <ul className="dept-grid dept-grid-compact">
        {shown.map(({ d, match }) => {
          const n = counts.get(d.id)
          return (
            <li key={d.id}>
              <ServiceTile kind="category" id={d.id} name={d.name} logoVersion={d.logo_version} subtitle={d.description} to={`/departments/${d.id}`} accentClass={accentClass(d.id)}>
                <span className="dept-count">{n === undefined ? (services.isSuccess ? '0 services' : '') : n === 1 ? '1 service' : `${n} services`}</span>
              </ServiceTile>
              <MatchedServices label={d.name} services={match.services} path={serviceStartPath} />
            </li>
          )
        })}
        {/* Not a category: a shortcut to the Vehicles tab, whose panels hold these services. Always last. */}
        {(!searching || vehicleMatch) && (
        <li>
          <Link to="/vehicles" className="dept-card tile-compact accent-3 dept-card-vehicles">
            <span className="logo logo-md tile-icon" aria-hidden="true">
              <Icon name="insurance" />
            </span>
            <span className="dept-name">Vehicle Insurance &amp; RTO</span>
            <span className="dept-meta">RTO Vahan, RTO Sarthi and vehicle insurance</span>
          </Link>
          {vehicleMatch && <MatchedServices label={VEHICLE_TILE.name} services={vehicleMatch.services} path={(sv) => newJobPath(sv.id)} />}
        </li>
        )}
      </ul>
    </div>
  )
}

/** The services that matched the search (at most 3), each starting a job like the department page's tiles do. */
function MatchedServices({ label, services, path }: { label: string; services: Service[]; path: (service: Service) => string }) {
  if (services.length === 0) return null
  const more = services.length - 3
  return (
    <ul className="dept-matches" aria-label={`Matching services in ${label}`}>
      {services.slice(0, 3).map((sv) => (
        <li key={sv.id}>
          <Link to={path(sv)}>{sv.name}</Link>
        </li>
      ))}
      {more > 0 && <li className="hint">and {more} more</li>}
    </ul>
  )
}
