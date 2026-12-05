import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api } from '../lib/api'
import { formatMoney } from '../lib/format'
import type { Service } from '../lib/types'
import { AddServiceForm } from './AddServiceForm'
import { Field } from './Field'
import { ErrorNotice, Loading } from './Status'

/** Choose from the list grouped by category. Admins can also add a service here. */
export function ServicePicker({
  value,
  onChange,
  disabled,
  onAddingDirty,
}: {
  value: Service | null
  onChange: (service: Service | null) => void
  disabled?: boolean
  /** True while the add-a-service form holds something not yet saved. */
  onAddingDirty?: (dirty: boolean) => void
}) {
  const isAdmin = useMe().data?.role === 'admin'
  const [adding, setAdding] = useState(false)
  const [added, setAdded] = useState('')
  const addButton = useRef<HTMLButtonElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)
  const focusSelect = () => setTimeout(() => (selectRef.current ?? addButton.current)?.focus(), 0)
  const services = useQuery({
    queryKey: ['services', 'active'],
    queryFn: () => api.get('/api/v1/services', { query: { active: true } }),
    staleTime: 5 * 60 * 1000,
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
            ref={selectRef}
            value={value?.id ?? ''}
            disabled={disabled}
            onChange={(e) => {
              setAdded('')
              onChange(services.data.find((s) => s.id === Number(e.target.value)) ?? null)
            }}
          >
            <option value="">Choose a service</option>
            {grouped.map(([id, g]) => (
              <optgroup key={id} label={g.name}>
                {g.items
                  .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        )}
      </Field>
      {isAdmin && !adding && (
        <p>
          <button
            type="button"
            className="btn"
            ref={addButton}
            disabled={disabled}
            onClick={() => {
              setAdded('')
              setAdding(true)
            }}
          >
            Add a new service
          </button>
        </p>
      )}
      {isAdmin && adding && (
        <AddServiceForm
          onDirtyChange={onAddingDirty}
          onCancel={(created, missing) => {
            setAdding(false)
            if (created) {
              // Saved already (a document failed): keep it, select it, and say what is missing.
              setAdded(
                `Service ${created.name} was saved, but these documents were not added: ${missing.join(', ') || 'none'}. Add them on Admin, Services.`,
              )
              onChange(created)
              focusSelect()
            } else {
              setTimeout(() => addButton.current?.focus(), 0)
            }
          }}
          onSaved={(service, documents) => {
            setAdding(false)
            setAdded(`Service ${service.name} added with ${documents} ${documents === 1 ? 'document' : 'documents'}.`)
            onChange(service)
            focusSelect()
          }}
        />
      )}
      <p role="status" className="hint">
        {added}
      </p>
      {value && (
        <div className="notice" aria-live="polite">
          <p style={{ margin: 0 }}>
            <strong>{value.name}</strong>:{' '}
            {value.fee_type === 'fixed' && value.default_service_fee
              ? `service fee ${formatMoney(value.default_service_fee)}`
              : 'service fee decided per job'}
            {value.requires_vehicle ? '. Needs a vehicle.' : '.'}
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
