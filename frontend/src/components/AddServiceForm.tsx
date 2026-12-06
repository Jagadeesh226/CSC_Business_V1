import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { parseFee } from '../lib/admin'
import type { Service } from '../lib/types'
import { Field } from './Field'
import { ErrorNotice, Loading } from './Status'

const MAX_CODE_TRIES = 5
const SWITCHED_OFF = 'A service with this name exists but is switched off. Ask an admin to switch it on in Admin → Services.'
const UNIQUE_FAILED = 'Could not save this service. Try a slightly different name.'

/** Six random upper-case letters or digits, for names that give no usable code. */
function randomPart(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => chars[b % chars.length]).join('')
}

/** A code made from the name: upper case, other characters become "_", 2 to 50 characters. */
function serviceCodeFromName(name: string): string {
  const code = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50)
    .replace(/^_+|_+$/g, '')
  return code.length < 2 ? `SERVICE_${randomPart()}` : code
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
  onDirtyChange,
}: {
  onSaved: (service: Service, documents: number) => void | Promise<void>
  /** `created` is the service if it was already saved; `missing` names the documents not added. */
  onCancel: (created: Service | null, missing: string[]) => void
  onDirtyChange?: (dirty: boolean) => void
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
  const [needsVehicle, setNeedsVehicle] = useState(false)
  const [nameTaken, setNameTaken] = useState<string | null>(null)
  const [ticked, setTicked] = useState<number[]>([])
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [partial, setPartial] = useState<string | null>(null)
  // Once the service exists it is never created again, even if a document fails.
  const [createdService, setCreatedService] = useState<Service | null>(null)
  // Document types already saved on the service: shown ticked and locked.
  const [added, setAdded] = useState<number[]>([])
  const first = useRef<HTMLInputElement>(null)
  const busy = useRef(false)
  useEffect(() => first.current?.focus(), [])

  const dirty = name.trim() !== '' || ticked.length > 0
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const trimmed = name.trim()
  const errors = {
    name: trimmed ? (trimmed.length > 200 ? 'Use 200 characters or fewer.' : undefined) : 'Enter the service name.',
    category: categoryId ? undefined : 'Choose a category.',
    amount: fixed && parseFee(amount) === null ? 'Enter the fee as an amount, such as 250 or 250.50.' : undefined,
  }

  /** Returns the service and whether it was just created; null when no unique code could be found. */
  const createService = async (): Promise<{ service: Service; fresh: boolean } | 'name-taken' | null> => {
    const base = serviceCodeFromName(trimmed)
    for (let attempt = 1; attempt <= MAX_CODE_TRIES; attempt++) {
      try {
        const service = await api.post('/api/v1/services', {
          body: {
            category_id: Number(categoryId),
            name: trimmed,
            code: withSuffix(base, attempt),
            fee_type: fixed ? 'fixed' : 'variable',
            ...(fixed ? { default_service_fee: parseFee(amount) } : {}),
            requires_vehicle: needsVehicle,
            sort_order: 0,
          },
        })
        return { service, fresh: true }
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409) throw err
        // A taken name is refused outright: nothing to retry.
        if (/name/i.test(err.message) && !/code/i.test(err.message)) {
          const all = await api.get('/api/v1/services')
          const sameName = all.filter((s) => s.name.trim().toLowerCase() === trimmed.toLowerCase())
          const switchedOff = sameName.length > 0 && sameName.every((s) => !s.is_active)
          setNameTaken(switchedOff ? SWITCHED_OFF : 'A service with this name already exists. Pick it from the list instead.')
          return 'name-taken'
        }
        // A taken code may be this very service, saved by an earlier try whose answer was lost
        // (or before the form was closed). Reuse it rather than make a second one.
        const all = await api.get('/api/v1/services')
        const matches = all.filter((s) => s.category.id === Number(categoryId) && s.name.trim().toLowerCase() === trimmed.toLowerCase())
        const same = matches.find((s) => s.is_active)
        if (same) return { service: same, fresh: false }
        // Only a switched-off service has this name: never add documents to it or make a twin.
        if (matches.length > 0) {
          setNameTaken(SWITCHED_OFF)
          return 'name-taken'
        }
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
    setPartial(null)
    setNameTaken(null)
    try {
      let service = createdService
      let fresh = false
      if (!service) {
        const made = await createService()
        if (made === 'name-taken') return
        if (!made) {
          setServerError(UNIQUE_FAILED)
          return
        }
        service = made.service
        fresh = made.fresh
        setCreatedService(service)
        // A saved service must show in the Service list even if a document fails below.
        await qc.invalidateQueries({ queryKey: ['services'] })
      }
      // What the service already requires (nothing, for one just created here).
      const existing =
        fresh
          ? []
          : await api.get('/api/v1/services/{service_id}/document-requirements', { params: { service_id: service.id } })
      const have = new Set(existing.map((r) => r.document_type.id))
      let nextSort = Math.max(0, ...existing.map((r) => r.sort_order ?? 0))
      const wanted = (docTypes.data ?? []).filter((t) => ticked.includes(t.id) && !have.has(t.id))
      const failures: string[] = []
      for (const t of wanted) {
        try {
          nextSort += 10
          await api.post('/api/v1/services/{service_id}/document-requirements', {
            params: { service_id: service.id },
            body: { document_type_id: t.id, allow_multiple: false, is_required: true, sort_order: nextSort },
          })
          have.add(t.id)
        } catch (err) {
          nextSort -= 10
          failures.push(`${t.name} (${messageOf(err)})`)
        }
      }
      setAdded([...have])
      if (failures.length > 0) {
        setPartial(`The service was saved but some documents were not added: ${failures.join(', ')}. Press Save service to try again.`)
        return
      }
      await qc.invalidateQueries({ queryKey: ['services'] })
      await onSaved(service, have.size)
    } catch (err) {
      setServerError(messageOf(err))
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const locked = createdService !== null
  const loadingOrFailed = categories.isPending || categories.isError || docTypes.isPending || docTypes.isError
  const cancel = () => {
    const missing = (docTypes.data ?? []).filter((t) => ticked.includes(t.id) && !added.includes(t.id)).map((t) => t.name)
    onCancel(createdService, missing)
  }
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
      <label style={{ display: 'block' }}>
        <input type="checkbox" checked={needsVehicle} disabled={locked} onChange={(e) => setNeedsVehicle(e.target.checked)} /> Needs a vehicle
      </label>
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
        {docTypes.data?.map((t) => {
          const isAdded = added.includes(t.id)
          return (
            <label key={t.id} style={{ display: 'block' }}>
              <input
                type="checkbox"
                checked={isAdded || ticked.includes(t.id)}
                disabled={isAdded}
                onChange={(e) => setTicked((cur) => (e.target.checked ? [...cur, t.id] : cur.filter((id) => id !== t.id)))}
              />{' '}
              {t.name}
              {isAdded && <span className="hint"> (already added)</span>}
            </label>
          )
        })}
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
        <button type="submit" className="btn btn-primary" disabled={saving || loadingOrFailed}>
          {saving ? 'Saving...' : 'Save service'}
        </button>
        <button type="button" className="btn" onClick={cancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  )
}
