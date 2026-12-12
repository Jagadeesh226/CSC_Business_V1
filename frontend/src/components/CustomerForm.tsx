import { useEffect, useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api, asDuplicateConflict } from '../lib/api'
import type { Customer, CustomerSummary } from '../lib/types'
import { customerSchema, type CustomerFormValues } from '../lib/customerSchema'
import { formatDate } from '../lib/format'
import { isRealDate, isGender, genderLabel } from '../lib/people'
import { todayInIndia } from '../lib/format'
import type { ReadFieldKey, ReadFields } from '../lib/documentRead'
import { Field } from './Field'
import { FillFromDocument } from './FillFromDocument'
import { DobField, GenderField } from './PersonFields'
import { ReadNote, type ReadValue } from './ReadNote'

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
    setValue,
    getValues,
    control,
    formState: { errors },
  } = useForm<CustomerFormValues>({
    resolver: zodResolver(customerSchema),
    defaultValues: { name: initialName, phone: initialPhone, email: '', address: '', notes: '', date_of_birth: '', gender: '' },
  })
  const [documentReadId, setDocumentReadId] = useState<number | null>(null)
  const [reads, setReads] = useState<Partial<Record<ReadFieldKey, ReadValue>>>({})
  // The uploaded card could not be attached (it expired or was already used).
  const [cardProblem, setCardProblem] = useState<{ values: CustomerFormValues; allowDuplicate: boolean } | null>(null)
  const watched = useWatch({ control })

  useEffect(() => {
    if (conflict) headingRef.current?.focus()
  }, [conflict])

  const create = useMutation({
    mutationFn: ({
      values: v,
      allowDuplicate,
      readId,
    }: {
      values: CustomerFormValues
      allowDuplicate: boolean
      readId: number | null
    }) =>
      api.post('/api/v1/customers', {
        body: {
          name: v.name,
          phone: orNull(v.phone),
          email: orNull(v.email),
          address: orNull(v.address),
          notes: orNull(v.notes),
          date_of_birth: orNull(v.date_of_birth),
          gender: isGender(v.gender) ? v.gender : null,
          document_read_id: readId,
          allow_duplicate: allowDuplicate,
        },
      }),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: ['customers'] })
      onDone(data.customer)
    },
    onError: (err, { values, allowDuplicate, readId }) => {
      const found = asDuplicateConflict(err)
      if (found) {
        setConflict({ values, duplicates: found.possible_duplicates })
        return
      }
      // Nothing was saved. The card upload is gone (expired) or was already used.
      if (readId !== null && err instanceof ApiError && (err.status === 404 || err.status === 409)) {
        setCardProblem({ values, allowDuplicate })
        return
      }
      if (err instanceof ApiError) {
        for (const [field, message] of Object.entries(err.fieldErrors)) {
          if (field in customerSchema.shape) setError(field as keyof CustomerFormValues, { message })
        }
      }
    },
  })

  /** Puts what the card says into empty fields. A field with something typed in it is never overwritten. */
  const applyRead = (fields: ReadFields) => {
    const next: Partial<Record<ReadFieldKey, ReadValue>> = {}
    const keys: ReadFieldKey[] = ['name', 'address', 'date_of_birth', 'gender']
    for (const key of keys) {
      const f = fields[key]
      if (!f || !f.value.trim()) continue
      const value = f.value.trim()
      if (key === 'gender' && !isGender(value)) continue
      if (key === 'date_of_birth' && !(isRealDate(value) && value <= todayInIndia())) continue
      const current = (getValues(key) ?? '').trim()
      const applied = current === ''
      if (applied) setValue(key, value, { shouldDirty: true, shouldValidate: true })
      next[key] = { value, confidence: f.confidence, applied }
    }
    setReads(next)
  }
  const note = (key: ReadFieldKey, label: string, current: string) => (
    <ReadNote
      read={reads[key]}
      current={current}
      label={label}
      display={key === 'gender' ? genderLabel(reads[key]?.value) : key === 'date_of_birth' ? formatDate(reads[key]?.value) : (reads[key]?.value ?? '')}
      onUse={() => {
        const read = reads[key]
        if (!read) return
        setValue(key, read.value, { shouldDirty: true, shouldValidate: true })
        setReads((prev) => ({ ...prev, [key]: { ...read, applied: true } }))
      }}
    />
  )

  const saveWithoutCard = () => {
    if (!cardProblem) return
    const next = cardProblem
    setDocumentReadId(null)
    setReads({})
    setCardProblem(null)
    create.mutate({ values: next.values, allowDuplicate: next.allowDuplicate, readId: null })
  }

  if (cardProblem) {
    return (
      <section role="alert" aria-labelledby="card-problem-heading" className="notice notice-warning">
        <h3 id="card-problem-heading">The uploaded card can no longer be attached</h3>
        <p>
          The card upload has expired or was already used for another customer. Nothing has been saved yet. You can save{' '}
          {cardProblem.values.name} without the card, or go back and upload it again.
        </p>
        {create.isError && !(create.error instanceof ApiError && (create.error.status === 404 || create.error.status === 409)) && (
          <p className="field-error">
            {create.error instanceof ApiError ? create.error.message : 'Something went wrong. Please try again.'}
          </p>
        )}
        <div className="actions">
          <button type="button" className="btn btn-primary" disabled={create.isPending} onClick={saveWithoutCard}>
            {create.isPending ? 'Saving...' : 'Save without the card'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={create.isPending}
            onClick={() => {
              setDocumentReadId(null)
              setCardProblem(null)
            }}
          >
            Go back and upload again
          </button>
        </div>
      </section>
    )
  }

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
                {d.name} · {d.phone ?? d.phone_masked ?? 'no mobile number'} · customer ID {d.id} · added {formatDate(d.created_at)}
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
            onClick={() => create.mutate({ values: conflict.values, allowDuplicate: true, readId: documentReadId })}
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
    <form onSubmit={(e) => void handleSubmit((v) => create.mutateAsync({ values: v, allowDuplicate: false, readId: documentReadId }).catch(() => undefined))(e)} noValidate aria-label="New customer">
      {create.isError && !asDuplicateConflict(create.error) && !(create.error instanceof ApiError && Object.keys(create.error.fieldErrors).length > 0) && (
        <div role="alert" className="notice notice-error">
          {create.error instanceof ApiError ? create.error.message : 'Something went wrong. Please try again.'}
        </div>
      )}
      <FillFromDocument
        onRead={(read) => {
          setDocumentReadId(read.id)
          applyRead(read.fields)
        }}
        onDiscard={() => {
          setDocumentReadId(null)
          setReads({})
        }}
      />
      <Field label="Mobile number" error={errors.phone?.message}>
        {(p) => <input {...p} type="tel" inputMode="tel" autoComplete="off" {...register('phone')} />}
      </Field>
      <Field label="Name" error={errors.name?.message}>
        {(p) => <input {...p} autoComplete="off" {...register('name')} />}
      </Field>
      {note('name', 'name', watched.name ?? '')}
      <DobField register={register} error={errors.date_of_birth?.message}>
        {note('date_of_birth', 'date of birth', watched.date_of_birth ?? '')}
      </DobField>
      <GenderField
        register={register}
        value={watched.gender ?? ''}
        onClear={() => setValue('gender', '', { shouldDirty: true })}
        error={errors.gender?.message}
      >
        {note('gender', 'gender', watched.gender ?? '')}
      </GenderField>
      <Field label="Email (optional)" error={errors.email?.message}>
        {(p) => <input {...p} type="email" autoComplete="off" {...register('email')} />}
      </Field>
      <Field label="Address (optional)" error={errors.address?.message}>
        {(p) => <textarea {...p} rows={2} {...register('address')} />}
      </Field>
      {note('address', 'address', watched.address ?? '')}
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
