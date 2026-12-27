import { useId } from 'react'
import { Link } from 'react-router-dom'
import type { ServiceTypeOption } from '../lib/types'
import { formatMoney } from '../lib/format'
import { MAX_PEOPLE, feeForPeople, newJobPath, peopleNumber } from '../lib/serviceTypes'
import { Field } from './Field'
import { Icon } from './Icon'
import { TypeLogo } from './TypeLogo'

function LogoAndName({ type }: { type: ServiceTypeOption }) {
  return (
    <>
      <TypeLogo name={type.name} />
      <span className="type-words">
        <span className="type-name">{type.name}</span>
        {type.note && <span className="type-note">{type.note}</span>}
      </span>
    </>
  )
}

/** The types of a service as links, each starting a job of that type. */
export function TypeLinks({ serviceId, types }: { serviceId: number; types: ServiceTypeOption[] }) {
  return (
    <ul className="type-list">
      {types.map((t) => (
        <li key={t.name}>
          <Link className="type-card" to={newJobPath(serviceId, t.name)}>
            <LogoAndName type={t} />
            <Icon name="chevron-right" />
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** The types of a service to choose one from, on New Job; also the choices inside a type, which have no picture. */
export function TypeRadios({
  legend = 'Select the type',
  types,
  pictures = true,
  value,
  onChange,
  disabled,
  error,
}: {
  legend?: string
  types: ServiceTypeOption[]
  pictures?: boolean
  value: string | null
  onChange: (name: string) => void
  disabled?: boolean
  error?: string
}) {
  const id = useId()
  return (
    <fieldset className="field type-field" disabled={disabled} aria-describedby={error ? `${id}-error` : undefined}>
      <legend>{legend}</legend>
      <div className="type-list">
        {types.map((t) => (
          <label key={t.name} className="type-card">
            <input type="radio" name={id} value={t.name} checked={value === t.name} onChange={() => onChange(t.name)} />
            {pictures ? <LogoAndName type={t} /> : <span className="type-name">{t.name}</span>}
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

/** How many people the job is for: typed, or with the two buttons. Shows the fee for that many. */
export function PeopleCount({
  value,
  onChange,
  each,
  disabled,
  error,
}: {
  value: string
  onChange: (text: string) => void
  /** The fee for one person; null when it is decided per job. */
  each: string | null
  disabled?: boolean
  error?: string
}) {
  const people = peopleNumber(value)
  const step = (by: number) => onChange(String(Math.min(MAX_PEOPLE, Math.max(1, (Number(value) || 0) + by))))
  return (
    <Field label="Number of people" error={error}>
      {(p) => (
        <div className="people-count">
          <button type="button" className="btn" aria-label="One person less" disabled={disabled} onClick={() => step(-1)}>
            <span aria-hidden="true">−</span>
          </button>
          <input {...p} type="text" inputMode="numeric" autoComplete="off" maxLength={3} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} />
          <button type="button" className="btn" aria-label="One person more" disabled={disabled} onClick={() => step(1)}>
            <span aria-hidden="true">+</span>
          </button>
          {each && (
            <span className="people-sum">
              {people === null ? `${formatMoney(each)} for each person` : `${people} × ${formatMoney(each)} = `}
              {people !== null && <strong>{formatMoney(feeForPeople(each, people))}</strong>}
            </span>
          )}
        </div>
      )}
    </Field>
  )
}
