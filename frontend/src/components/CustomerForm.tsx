import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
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
import { SuggestBox } from './SuggestBox'
import { CUSTOMER_NOTES } from '../lib/suggestions'
import { FillFromDocument } from './FillFromDocument'
import { DobField, GenderField } from './PersonFields'
import { ReadNote, type ReadValue } from './ReadNote'

/** Which form field each value read from a document goes to. */
const FORM_FIELD = { name: 'name', mobile: 'phone', email: 'email', address: 'address', date_of_birth: 'date_of_birth', gender: 'gender' } as const satisfies Record<ReadFieldKey, keyof CustomerFormValues>
const lastTenDigits = (v: string) => {
  const d = v.replace(/\D/g, '')
  return d.length > 10 ? d.slice(-10) : d
}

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
  // What the document is saved as: the type the server recognised, until the person chooses another.
  const [recognised, setRecognised] = useState<number | null>(null)
  const [saveAs, setSaveAs] = useState<number | null>(null)
  const keepDocument = (id: number | null, typeId: number | null = null) => {
    setDocumentReadId(id)
    setRecognised(typeId)
    setSaveAs(typeId)
  }
  const docTypes = useQuery({
    queryKey: ['document-types', 'active'],
    queryFn: () => api.get('/api/v1/document-types', { query: { active: true } }),
    enabled: documentReadId !== null,
  })
  const [reads, setReads] = useState<Partial<Record<ReadFieldKey, ReadValue>>>({})
  // The uploaded card could not be attached (it expired or was already used).
  const [cardProblem, setCardProblem] = useState<{ values: CustomerFormValues; kind: 'expired' | 'used' } | null>(null)
  // A card is being sent or read right now.
  const [cardBusy, setCardBusy] = useState(false)
  // "Use this customer" was chosen while a card was uploaded: ask first, the card cannot go with it.
  const [useExistingWarn, setUseExistingWarn] = useState<CustomerSummary | null>(null)
  const watched = useWatch({ control })
  const namedOther = docTypes.data !== undefined && (docTypes.data.find((t) => t.id === saveAs)?.code ?? 'OTHER_DOCUMENT') === 'OTHER_DOCUMENT'
  // Screenshots belong to a vehicle, not to a new customer.
  const savedAsTypes = (docTypes.data ?? []).filter((t) => t.vehicle_role !== 'vehicle_status_screenshot')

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
          ...(readId !== null && saveAs !== null && saveAs !== recognised ? { document_type_id: saveAs } : {}),
          allow_duplicate: allowDuplicate,
        },
      }),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: ['customers'] })
      void qc.invalidateQueries({ queryKey: ['birthdays'] })
      onDone(data.customer)
    },
    onError: (err, { values, readId }) => {
      const found = asDuplicateConflict(err)
      if (found) {
        setConflict({ values, duplicates: found.possible_duplicates })
        return
      }
      // 404: the card upload expired, nothing was saved. 409: it was already used, which most likely
      // means an earlier click on this same form did save the customer.
      if (readId !== null && err instanceof ApiError && (err.status === 404 || err.status === 409)) {
        setCardProblem({ values, kind: err.status === 404 ? 'expired' : 'used' })
        return
      }
      if (err instanceof ApiError) {
        for (const [field, message] of Object.entries(err.fieldErrors)) {
          if (field in customerSchema.shape) setError(field as keyof CustomerFormValues, { message })
        }
      }
    },
  })

  /** Puts what the document says into empty fields. A field with something typed in it is never overwritten. */
  const applyRead = (fields: ReadFields) => {
    const next: Partial<Record<ReadFieldKey, ReadValue>> = {}
    const keys: ReadFieldKey[] = ['name', 'mobile', 'address', 'email', 'date_of_birth', 'gender']
    for (const key of keys) {
      const f = fields[key]
      if (!f || !f.value.trim()) continue
      const value = f.value.trim()
      if (key === 'gender' && !isGender(value)) continue
      if (key === 'date_of_birth' && !(isRealDate(value) && value <= todayInIndia())) continue
      if (key === 'mobile' && !/^\d{10}$/.test(value)) continue
      const target = FORM_FIELD[key]
      const current = (getValues(target) ?? '').trim()
      const applied = current === ''
      if (applied) setValue(target, value, { shouldDirty: true, shouldValidate: true })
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
        setValue(FORM_FIELD[key], read.value, { shouldDirty: true, shouldValidate: true })
        setReads((prev) => ({ ...prev, [key]: { ...read, applied: true } }))
      }}
    />
  )

  const saveWithoutCard = () => {
    if (!cardProblem) return
    const next = cardProblem
    keepDocument(null)
    setReads({})
    setCardProblem(null)
    // Always asks the duplicate question again.
    create.mutate({ values: next.values, allowDuplicate: false, readId: null })
  }

  if (cardProblem) {
    const goBack = () => {
      keepDocument(null)
      setReads({})
      setCardProblem(null)
    }
    if (cardProblem.kind === 'used') {
      return (
        <section role="alert" aria-labelledby="card-problem-heading" className="notice notice-warning">
          <h3 id="card-problem-heading">This document was already saved with a customer</h3>
          <p>
            The customer was probably already saved by the click a moment ago, and only the answer was lost. Please look for{' '}
            {cardProblem.values.name} before saving again, so there is no second copy.
          </p>
          <FindSaved values={cardProblem.values} onUse={onUseExisting} />
          <div className="actions">
            <button type="button" className="btn" onClick={goBack}>
              Go back and edit
            </button>
          </div>
        </section>
      )
    }
    return (
      <section role="alert" aria-labelledby="card-problem-heading" className="notice notice-warning">
        <h3 id="card-problem-heading">The uploaded document can no longer be attached</h3>
        <p>
          The document upload has expired. Nothing has been saved yet. You can save {cardProblem.values.name} without the document, or go back
          and upload it again.
        </p>
        <div className="actions">
          <button type="button" className="btn btn-primary" disabled={create.isPending} onClick={saveWithoutCard}>
            {create.isPending ? 'Saving...' : 'Save without the document'}
          </button>
          <button type="button" className="btn" disabled={create.isPending} onClick={goBack}>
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
              <button type="button" className="btn" disabled={create.isPending} onClick={() => (documentReadId !== null ? setUseExistingWarn(d) : onUseExisting(d))}>
                Use this customer<span className="visually-hidden">: {d.name}</span>
              </button>
            </li>
          ))}
        </ul>
        {useExistingWarn && (
          <div role="alert" className="notice">
            <p style={{ margin: 0 }}>
              The document you uploaded is not attached to {useExistingWarn.name}. Upload it again on that customer&apos;s page.
            </p>
            <div className="actions" style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => onUseExisting(useExistingWarn)}>
                Use this customer anyway
              </button>
              <button type="button" className="btn" onClick={() => setUseExistingWarn(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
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
        onStart={() => {
          // The previous card (if any) is no longer the one on screen.
          keepDocument(null)
          setReads({})
        }}
        onBusyChange={setCardBusy}
        onRead={(read) => {
          keepDocument(read.id, read.typeId)
          applyRead(read.fields)
        }}
        onUnread={(id, typeId) => keepDocument(id, typeId)}
        onDiscard={() => {
          keepDocument(null)
          setReads({})
        }}
      />
      {documentReadId !== null && (
        <Field label="Save this document as" hint={namedOther ? 'Choose what it is, so that jobs that need it get it by themselves. "Other document" is only kept with the customer.' : 'Jobs that need this document will then get it by themselves (not one-time papers such as bills).'}>
          {(p) => (
            <select {...p} value={saveAs ?? ''} onChange={(e) => setSaveAs(e.target.value ? Number(e.target.value) : recognised)}>
              {!savedAsTypes.some((t) => t.id === saveAs) && <option value={saveAs ?? ''}>{docTypes.isPending ? 'Loading...' : 'Choose the document'}</option>}
              {savedAsTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <Field label="Mobile number" error={errors.phone?.message}>
        {(p) => <input {...p} type="tel" inputMode="tel" autoComplete="off" {...register('phone')} />}
      </Field>
      {note('mobile', 'mobile number', lastTenDigits(watched.phone ?? ''))}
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
      {note('email', 'email', watched.email ?? '')}
      <Field label="Address (optional)" error={errors.address?.message}>
        {(p) => <textarea {...p} rows={2} {...register('address')} />}
      </Field>
      {note('address', 'address', watched.address ?? '')}
      <Field label="Notes (optional)" error={errors.notes?.message}>
        {(p) => (
          <SuggestBox inputId={p.id} options={CUSTOMER_NOTES} value={watched.notes ?? ''} onPick={(next) => setValue('notes', next, { shouldDirty: true, shouldValidate: true })} maxLength={5000}>
            <textarea {...p} rows={2} {...register('notes')} />
          </SuggestBox>
        )}
      </Field>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={create.isPending || cardBusy} aria-describedby={cardBusy ? 'wait-card' : undefined}>
          {create.isPending ? 'Saving...' : 'Save customer'}
        </button>
        {cardBusy && (
          <span id="wait-card" className="hint">
            Wait for the document to finish reading.
          </span>
        )}
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  )
}

/** After "already used": look for the customer that was probably saved a moment ago. */
function FindSaved({ values, onUse }: { values: CustomerFormValues; onUse: (c: CustomerSummary) => void }) {
  const [asked, setAsked] = useState(false)
  const digits = values.phone.replace(/\D/g, '')
  const term = digits.length >= 4 ? values.phone.trim() : values.name.trim()
  const found = useQuery({
    queryKey: ['customers', { search: term, page: 1, findSaved: true }],
    queryFn: () => api.get('/api/v1/customers', { query: { search: term, page_size: 5 } }),
    enabled: asked,
  })
  return (
    <div>
      {!asked && (
        <button type="button" className="btn btn-primary" onClick={() => setAsked(true)}>
          Find the customer
        </button>
      )}
      {asked && found.isPending && <p role="status">Looking...</p>}
      {found.isError && <p className="field-error">The search failed. Please try again.</p>}
      {found.data && found.data.items.length === 0 && <p>No customer found for {term}.</p>}
      {found.data && found.data.items.length > 0 && (
        <ul className="plain-list" aria-label="Customers found">
          {found.data.items.map((d) => (
            <li key={d.id} className="row-between">
              <span>
                {d.name} · {d.phone ?? d.phone_masked ?? 'no mobile number'} · customer ID {d.id}
              </span>
              <button type="button" className="btn" onClick={() => onUse(d)}>
                Use this customer<span className="visually-hidden">: {d.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
