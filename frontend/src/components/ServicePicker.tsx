import { useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api } from '../lib/api'
import { formatMoney } from '../lib/format'
import type { Service } from '../lib/types'
import { Logo } from './Logo'
import { ServiceCombobox } from './ServiceCombobox'
import { feeForPeople, fullServiceName, optionsOf, peopleNumber, typesOf } from '../lib/serviceTypes'
import { ErrorNotice, Loading } from './Status'
import { PeopleCount, TypeRadios } from './TypeChoice'

/**
 * Search or browse the services (grouped by department) and pick one. A service that comes in
 * types then asks for the type, and is called by it; a type can also ask for one of its choices and
 * for the number of people its fee is for. Admins get a link to the Service catalogue.
 */
export function ServicePicker({
  value,
  onChange,
  type,
  onTypeChange,
  typeError,
  option,
  onOptionChange,
  optionError,
  people,
  onPeopleChange,
  peopleError,
  disabled,
}: {
  value: Service | null
  onChange: (service: Service | null) => void
  /** The chosen type, for a service that comes in types. */
  type: string | null
  onTypeChange: (type: string) => void
  typeError?: string
  /** The choice inside the type, for a type that has some. */
  option: string | null
  onOptionChange: (option: string) => void
  optionError?: string
  /** How many people, as typed, for a type whose fee is for each person. */
  people: string
  onPeopleChange: (people: string) => void
  peopleError?: string
  disabled?: boolean
}) {
  const isAdmin = useMe().data?.role === 'admin'
  const services = useQuery({
    queryKey: ['services', 'active', 'popular'],
    queryFn: () => api.get('/api/v1/services', { query: { active: true, sort: 'popular' } }),
    // A service added in another tab (the catalogue link) appears when this tab is shown again.
    staleTime: 0,
    refetchOnWindowFocus: true,
  })
  const categories = useQuery({
    queryKey: ['service-categories', 'active'],
    queryFn: () => api.get('/api/v1/service-categories', { query: { active: true } }),
    staleTime: 5 * 60 * 1000,
  })
  const requirements = useQuery({
    queryKey: ['service', value?.id, 'requirements'],
    queryFn: () =>
      api.get('/api/v1/services/{service_id}/document-requirements', {
        params: { service_id: value?.id ?? 0 },
        query: { active: true },
      }),
    enabled: value !== null,
  })

  if (services.isPending) return <Loading label="Loading services..." />
  if (services.isError) return <ErrorNotice error={services.error} onRetry={() => void services.refetch()} />

  const types = value ? typesOf(value) : []
  const chosen = types.find((t) => t.name === type)
  const options = optionsOf(chosen)
  // The box and the summary call the service by its type once one is chosen.
  const shown = value && { ...value, name: fullServiceName(value, type, option) }
  const each = value?.fee_type === 'fixed' ? value.default_service_fee : null
  const count = chosen?.per_person ? peopleNumber(people) : null
  const order = new Map((categories.data ?? []).map((c, i) => [c.id, i]))

  return (
    <div>
      <ServiceCombobox services={services.data} categoryOrder={order} value={shown} onChange={onChange} disabled={disabled} />
      {types.length > 0 && <TypeRadios types={types} value={type} onChange={onTypeChange} disabled={disabled} error={typeError} />}
      {chosen && options.length > 0 && (
        <TypeRadios
          key={chosen.name}
          legend={`What is it for? (${chosen.name})`}
          types={options.map((name) => ({ name }))}
          pictures={false}
          value={option}
          onChange={onOptionChange}
          disabled={disabled}
          error={optionError}
        />
      )}
      {chosen?.per_person && <PeopleCount value={people} onChange={onPeopleChange} each={each} disabled={disabled} error={peopleError} />}
      {isAdmin && (
        <p className="hint">
          Service not listed?{' '}
          <a href="/services" target="_blank" rel="noopener">
            Add it in the Service catalogue.<span className="visually-hidden"> (opens in a new tab)</span>
          </a>
        </p>
      )}
      {value && shown && (
        <div className="notice" aria-live="polite">
          <p style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Logo kind="service" id={value.id} version={value.logo_version} name={value.name} size="sm" />
            <span>
            <strong>{shown.name}</strong>:{' '}
            {!each
              ? 'service fee decided per job'
              : count === null
                ? `service fee ${formatMoney(each)}${chosen?.per_person ? ' for each person' : ''}`
                : `service fee ${formatMoney(feeForPeople(each, count))} for ${count === 1 ? '1 person' : `${count} people`}`}
            {value.requires_vehicle ? '. Needs a vehicle.' : '.'}
            </span>
          </p>
          {value.description && <p style={{ margin: '4px 0 0' }}>{value.description}</p>}
          {requirements.data && (
            <p style={{ margin: '4px 0 0' }}>
              {requirements.data.length === 0
                ? 'No documents needed.'
                : `Documents: ${requirements.data
                    .map((r) => r.document_type.name + (r.is_required ? '' : ' (optional)'))
                    .join(', ')}.`}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
