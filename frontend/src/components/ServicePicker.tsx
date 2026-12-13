import { useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api } from '../lib/api'
import { formatMoney } from '../lib/format'
import type { Service } from '../lib/types'
import { Logo } from './Logo'
import { Field } from './Field'
import { ErrorNotice, Loading } from './Status'

/** Choose from the list grouped by category. Admins get a link to the Service catalogue. */
export function ServicePicker({
  value,
  onChange,
  disabled,
}: {
  value: Service | null
  onChange: (service: Service | null) => void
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

  const order = new Map((categories.data ?? []).map((c, i) => [c.id, i]))
  const groups = new Map<number, { name: string; items: Service[] }>()
  for (const s of services.data) {
    const g = groups.get(s.category.id) ?? { name: s.category.name, items: [] }
    g.items.push(s)
    groups.set(s.category.id, g)
  }
  const grouped = [...groups.entries()].sort((a, b) => (order.get(a[0]) ?? 999) - (order.get(b[0]) ?? 999))

  return (
    <div>
      <Field label="Service">
        {(p) => (
          <select
            {...p}
            value={value?.id ?? ''}
            disabled={disabled}
            onChange={(e) => {
              onChange(services.data.find((s) => s.id === Number(e.target.value)) ?? null)
            }}
          >
            <option value="">Choose a service</option>
            {grouped.map(([id, g]) => (
              <optgroup key={id} label={g.name}>
                {/* The server sends the most used services first. */}
                {g.items.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </Field>
      {isAdmin && (
        <p className="hint">
          Service not listed?{' '}
          <a href="/services" target="_blank" rel="noopener">
            Add it in the Service catalogue.<span className="visually-hidden"> (opens in a new tab)</span>
          </a>
        </p>
      )}
      {value && (
        <div className="notice" aria-live="polite">
          <p style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Logo kind="service" id={value.id} version={value.logo_version} name={value.name} size="sm" />
            <span>
            <strong>{value.name}</strong>:{' '}
            {value.fee_type === 'fixed' && value.default_service_fee
              ? `service fee ${formatMoney(value.default_service_fee)}`
              : 'service fee decided per job'}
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
