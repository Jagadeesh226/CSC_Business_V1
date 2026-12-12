import { useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api, asDuplicateConflict } from '../lib/api'
import type { Customer, CustomerSummary } from '../lib/types'
import { customerSchema, type CustomerFormValues } from '../lib/customerSchema'
import { formatDate } from '../lib/format'
import { Field } from './Field'

const orNull = (v: string): string | null => (v.trim() === '' ? null : v.trim())

/**
 * New customer. The server checks for a customer with the same name or phone
 * before creating anything. If one may exist it answers 409 and creates
 * nothing; the person then picks the existing customer or confirms this is a
 * different person and the same details are sent again with allow_duplicate.
 */
export function CustomerForm({
  initialPhone = '',
  initialName = '',
  onDone,
  onUseExisting,
  onCancel,
}: {
  initialPhone?: string
  initialName?: string
  /** The new customer is the one to use. */
  onDone: (customer: Customer) => void
  /** An existing customer is the one to use instead. */
  onUseExisting: (customer: CustomerSummary) => void
  onCancel?: () => void
}) {
  const qc = useQueryClient()
  const [conflict, setConflict] = useState<{ values: CustomerFormValues; duplicates: CustomerSummary[] } | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<CustomerFormValues>({
    resolver: zodResolver(customerSchema),
    defaultValues: { name: initialName, phone: initialPhone, email: '', address: '', notes: '' },
  })

  useEffect(() => {
    if (conflict) headingRef.current?.focus()
  }, [conflict])

  const create = useMutation({
    mutationFn: ({ values: v, allowDuplicate }: { values: CustomerFormValues; allowDuplicate: boolean }) =>
      api.post('/api/v1/customers', {
        body: {
          name: v.name,
          phone: orNull(v.phone),
          email: orNull(v.email),
          address: orNull(v.address),
          notes: orNull(v.notes),
          allow_duplicate: allowDuplicate,
        },
      }),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: ['customers'] })
      onDone(data.customer)
    },
    onError: (err, { values }) => {
      const found = asDuplicateConflict(err)
      if (found) {
        setConflict({ values, duplicates: found.possible_duplicates })
        return
      }
      if (err instanceof ApiError) {
        for (const [field, message] of Object.entries(err.fieldErrors)) {
          if (field in customerSchema.shape) setError(field as keyof CustomerFormValues, { message })
        }
      }
    },
  })

  if (conflict) {
    return (
      <section role="alert" aria-labelledby="dup-heading" className="notice notice-warning">
        <h3 id="dup-heading" ref={headingRef} tabIndex={-1}>
          This customer may already exist
        </h3>
        <p>Nothing has been saved yet. These customers look similar to {conflict.values.name}.</p>
        {create.isError && !asDuplicateConflict(create.error) && (
          <p className="field-error">
            {create.error instanceof ApiError ? create.error.message : 'Something went wrong. Please try again.'}
          </p>
        )}
        <ul className="plain-list">
          {conflict.duplicates.map((d) => (
            <li key={d.id} className="row-between">
              <span>
                {d.name} · {d.phone_masked ?? 'no mobile number'} · customer ID {d.id} · added {formatDate(d.created_at)}
              </span>
              <button type="button" className="btn" disabled={create.isPending} onClick={() => onUseExisting(d)}>
                Use this customer<span className="visually-hidden">: {d.name}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={create.isPending}
            onClick={() => create.mutate({ values: conflict.values, allowDuplicate: true })}
          >
            {create.isPending ? 'Saving...' : "It's a different person \u2014 create anyway"}
          </button>
          <button type="button" className="btn" disabled={create.isPending} onClick={() => setConflict(null)}>
            Go back and edit
          </button>
        </div>
      </section>
    )
  }

  return (
    <form onSubmit={(e) => void handleSubmit((v) => create.mutateAsync({ values: v, allowDuplicate: false }).catch(() => undefined))(e)} noValidate aria-label="New customer">
      {create.isError && !asDuplicateConflict(create.error) && !(create.error instanceof ApiError && Object.keys(create.error.fieldErrors).length > 0) && (
        <div role="alert" className="notice notice-error">
          {create.error instanceof ApiError ? create.error.message : 'Something went wrong. Please try again.'}
        </div>
      )}
      <Field label="Mobile number" error={errors.phone?.message}>
        {(p) => <input {...p} type="tel" inputMode="tel" autoComplete="off" {...register('phone')} />}
      </Field>
      <Field label="Name" error={errors.name?.message}>
        {(p) => <input {...p} autoComplete="off" {...register('name')} />}
      </Field>
      <Field label="Email (optional)" error={errors.email?.message}>
        {(p) => <input {...p} type="email" autoComplete="off" {...register('email')} />}
      </Field>
      <Field label="Address (optional)" error={errors.address?.message}>
        {(p) => <textarea {...p} rows={2} {...register('address')} />}
      </Field>
      <Field label="Notes (optional)" error={errors.notes?.message}>
        {(p) => <textarea {...p} rows={2} {...register('notes')} />}
      </Field>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={create.isPending}>
          {create.isPending ? 'Saving...' : 'Save customer'}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  )
}
