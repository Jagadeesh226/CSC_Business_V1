import type { ReactNode } from 'react'
import type { UseFormRegister } from 'react-hook-form'
import { todayInIndia } from '../lib/format'
import type { CustomerFormValues } from '../lib/customerSchema'
import { GENDERS } from '../lib/people'
import { Field } from './Field'

/** Date of birth: a date box that does not accept a day in the future. */
export function DobField({ register, error, children }: { register: UseFormRegister<CustomerFormValues>; error?: string; children?: ReactNode }) {
  return (
    <>
      <Field label="Date of birth (optional)" error={error}>
        {(p) => <input {...p} type="date" max={todayInIndia()} {...register('date_of_birth')} />}
      </Field>
      {children}
    </>
  )
}

/** Gender: three big buttons to tap. */
export function GenderField({
  register,
  value,
  onClear,
  error,
  children,
}: {
  register: UseFormRegister<CustomerFormValues>
  value: string
  onClear: () => void
  error?: string
  children?: ReactNode
}) {
  return (
    <>
      <fieldset className="field plain-fieldset">
        <legend>Gender (optional)</legend>
        <div className="radio-group">
          {GENDERS.map((g) => (
            <label key={g.value} className="radio-big">
              <input type="radio" value={g.value} {...register('gender')} />
              {g.label}
            </label>
          ))}
          {value && (
            <button type="button" className="btn btn-quiet" onClick={onClear}>
              Clear gender
            </button>
          )}
        </div>
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
      </fieldset>
      {children}
    </>
  )
}
