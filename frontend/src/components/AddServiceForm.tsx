import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { parseFee } from '../lib/admin'
import type { Service } from '../lib/types'
import { Field } from './Field'
import { ErrorNotice, Loading } from './Status'

const MAX_CODE_TRIES = 5

/** A code made from the name: upper case, other characters become "_", 2 to 50 characters. */
function serviceCodeFromName(name: string): string {
  const code = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50)
    .replace(/^_+|_+$/g, '')
  return code.length < 2 ? 'SERVICE' : code
}

function withSuffix(code: string, attempt: number): string {
  if (attempt <= 1) return code
  const suffix = `_${attempt}`
  return code.slice(0, 50 - suffix.length) + suffix
}

function messageOf(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'
}

/** Admin only: add a service (with its documents) without leaving New job. */
export function AddServiceForm({
  onSaved,
  onCancel,
}: {
  onSaved: (service: Service, documents: number) => void | Promise<void>
  onCancel: () => void
}) {
  const qc = useQueryClient()
  const categories = useQuery({
    queryKey: ['service-categories', 'active'],
    queryFn: () => api.get('/api/v1/service-categories', { query: { active: true } }),
  })
  const docTypes = useQuery({
    queryKey: ['document-types', 'active'],
    queryFn: () => api.get('/api/v1/document-types', { query: { active: true } }),
  })
  const [name, setName] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [fixed, setFixed] = useState(false)
  const [amount, setAmount] = useState('')
  const [ticked, setTicked] = useState<number[]>([])
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [nameTaken, setNameTaken] = useState<string | null>(null)
  const [partial, setPartial] = useState<string | null>(null)
  // Once the service exists it is never created again, even if a document fails.
  const [createdService, setCreatedService] = useState<Service | null>(null)
  const first = useRef<HTMLInputElement>(null)
  const busy = useRef(false)
  useEffect(() => first.current?.focus(), [])

  const trimmed = name.trim()
  const errors = {
    name: trimmed ? (trimmed.length > 200 ? 'Use 200 characters or fewer.' : undefined) : 'Enter the service name.',
    category: categoryId ? undefined : 'Choose a category.',
    amount: fixed && parseFee(amount) === null ? 'Enter the fee as an amount, such as 250 or 250.50.' : undefined,
  }

  const createService = async (): Promise<Service | null> => {
    const base = serviceCodeFromName(trimmed)
    for (let attempt = 1; attempt <= MAX_CODE_TRIES; attempt++) {
      try {
        return await api.post('/api/v1/services', {
          body: {
            category_id: Number(categoryId),
            name: trimmed,
            code: withSuffix(base, attempt),
            fee_type: fixed ? 'fixed' : 'variable',
            ...(fixed ? { default_service_fee: parseFee(amount) } : {}),
            requires_vehicle: false,
            sort_order: 0,
          },
        })
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409) throw err
        if (!/code/i.test(err.message)) {
          setNameTaken(err.message)
          return null
        }
        if (attempt === MAX_CODE_TRIES) throw err
      }
    }
    return null
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (busy.current || errors.name || errors.category || errors.amount) return
    busy.current = true
    setSaving(true)
    setServerError(null)
    setNameTaken(null)
    setPartial(null)
    try {
      let service = createdService
      if (!service) {
        service = await createService()
        if (!service) return
        setCreatedService(service)
      }
      // Ticked types in list order; each gets a sort order of 10, 20, ...
      const wanted = (docTypes.data ?? []).filter((t) => ticked.includes(t.id))
      let have = new Set<number>()
      if (createdService) {
        const existing = await api.get('/api/v1/services/{service_id}/document-requirements', {
          params: { service_id: service.id },
        })
        have = new Set(existing.map((r) => r.document_type.id))
      }
      const failures: string[] = []
      for (const [i, t] of wanted.entries()) {
        if (have.has(t.id)) continue
        try {
          await api.post('/api/v1/services/{service_id}/document-requirements', {
            params: { service_id: service.id },
            body: { document_type_id: t.id, allow_multiple: false, is_required: true, sort_order: (i + 1) * 10 },
          })
        } catch (err) {
          failures.push(`${t.name} (${messageOf(err)})`)
        }
      }
      if (failures.length > 0) {
        setPartial(`The service was saved but some documents were not added: ${failures.join(', ')}. Press Save service to try again.`)
        return
      }
      await qc.invalidateQueries({ queryKey: ['services'] })
      await onSaved(service, wanted.length)
    } catch (err) {
      setServerError(messageOf(err))
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const locked = createdService !== null
  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label="Add a new service" className="card section">
      <h3>Add a new service</h3>
      <Field label="Service name" error={(touched ? errors.name : undefined) ?? nameTaken ?? undefined}>
        {(p) => (
          <input {...p} ref={first} type="text" maxLength={200} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} disabled={locked} />
        )}
      </Field>
      {categories.isPending && <Loading label="Loading categories..." />}
      {categories.isError && <ErrorNotice error={categories.error} onRetry={() => void categories.refetch()} />}
      {categories.data && (
        <Field label="Category" error={touched ? errors.category : undefined}>
          {(p) => (
            <select {...p} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} disabled={locked}>
              <option value="">Choose a category</option>
              {categories.data.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <fieldset className="field" disabled={locked}>
        <legend>Fee</legend>
        <label>
          <input type="radio" name="service-fee-type" checked={!fixed} onChange={() => setFixed(false)} /> Varies (add the fee on the job)
        </label>
        <label>
          <input type="radio" name="service-fee-type" checked={fixed} onChange={() => setFixed(true)} /> Fixed amount
        </label>
      </fieldset>
      {fixed && (
        <Field label="Fixed amount (₹)" error={touched ? errors.amount : undefined}>
          {(p) => <input {...p} type="text" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={locked} />}
        </Field>
      )}
      <fieldset className="field">
        <legend>Documents needed</legend>
        {docTypes.isPending && <Loading label="Loading document types..." />}
        {docTypes.isError && <ErrorNotice error={docTypes.error} onRetry={() => void docTypes.refetch()} />}
        {docTypes.data && docTypes.data.length === 0 && <p className="hint">No document types are set up yet.</p>}
        {docTypes.data?.map((t) => (
          <label key={t.id} style={{ display: 'block' }}>
            <input
              type="checkbox"
              checked={ticked.includes(t.id)}
              onChange={(e) => setTicked((cur) => (e.target.checked ? [...cur, t.id] : cur.filter((id) => id !== t.id)))}
            />{' '}
            {t.name}
          </label>
        ))}
      </fieldset>
      {serverError && (
        <div role="alert" className="notice notice-error">
          {serverError}
        </div>
      )}
      {partial && (
        <div role="alert" className="notice notice-error">
          {partial}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={saving || categories.isPending || docTypes.isPending}>
          {saving ? 'Saving...' : 'Save service'}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  )
}
