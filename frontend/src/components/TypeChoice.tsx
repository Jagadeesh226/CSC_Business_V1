import { useId } from 'react'
import { Link } from 'react-router-dom'
import type { ServiceTypeOption } from '../lib/types'
import { newJobPath } from '../lib/serviceTypes'
import { Icon } from './Icon'

function Words({ type }: { type: ServiceTypeOption }) {
  return (
    <span className="type-words">
      <span className="type-name">{type.name}</span>
      {type.note && <span className="type-note">{type.note}</span>}
    </span>
  )
}

/** The types of a service as links, each starting a job of that type. */
export function TypeLinks({ serviceId, types }: { serviceId: number; types: ServiceTypeOption[] }) {
  return (
    <ul className="type-list">
      {types.map((t) => (
        <li key={t.name}>
          <Link className="type-card" to={newJobPath(serviceId, t.name)}>
            <Words type={t} />
            <Icon name="chevron-right" />
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** The types of a service to choose one from, on New Job. */
export function TypeRadios({
  types,
  value,
  onChange,
  disabled,
  error,
}: {
  types: ServiceTypeOption[]
  value: string | null
  onChange: (name: string) => void
  disabled?: boolean
  error?: string
}) {
  const id = useId()
  return (
    <fieldset className="field type-field" disabled={disabled} aria-describedby={error ? `${id}-error` : undefined}>
      <legend>Select the type</legend>
      <div className="type-list">
        {types.map((t) => (
          <label key={t.name} className="type-card">
            <input type="radio" name={id} value={t.name} checked={value === t.name} onChange={() => onChange(t.name)} />
            <Words type={t} />
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </fieldset>
  )
}
