import { ROLE_OCR_FIELDS, UPLOAD_KINDS, VEHICLE_ROLE_LABEL, type UploadKind } from '../lib/vehicles'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { CODE_PATTERN, OCR_KEY_PATTERN, parseFee } from '../lib/admin'
import type { Category, DocumentType, OcrFieldDefinition, Requirement, Service, ServiceFeeType } from '../lib/types'
import { Dialog } from './Dialog'
import { LogoPicker } from './LogoPicker'
import { Field } from './Field'
import { ErrorNotice, Loading } from './Status'
import { SuggestBox } from './SuggestBox'
import { REQUIREMENT_NOTES } from '../lib/suggestions'
import { textToTypes, typesOf, typesProblem, typesToText } from '../lib/serviceTypes'

const MAX_SORT = 10_000

function Failure({ error, hide }: { error: unknown; hide?: boolean }) {
  if (error == null || hide) return null
  return (
    <div role="alert" className="notice notice-error">
      {error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'}
    </div>
  )
}

function sortProblem(text: string): string {
  const t = text.trim()
  if (!/^\d+$/.test(t) || Number(t) > MAX_SORT) return `Enter a whole number from 0 to ${MAX_SORT}.`
  return ''
}

/** Shared shell: a form in a dialog with Save and Cancel, errors from the server mapped back to fields. */
function FormDialog({
  title,
  wide,
  submitLabel,
  cancelLabel = 'Cancel',
  submitDisabled = false,
  pending,
  error,
  hideError,
  onSubmit,
  onClose,
  children,
}: {
  title: string
  wide?: boolean
  submitLabel: string
  cancelLabel?: string
  submitDisabled?: boolean
  pending: boolean
  error: unknown
  hideError?: boolean
  onSubmit: () => void
  onClose: () => void
  children: ReactNode
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!pending) onSubmit()
  }
  return (
    <Dialog title={title} onClose={() => !pending && onClose()}>
      <form onSubmit={submit} noValidate className={wide ? 'dialog-wide' : undefined}>
        {children}
        <Failure error={error} hide={hideError} />
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={pending || submitDisabled}>
            {pending ? 'Saving...' : submitLabel}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={pending}>
            {cancelLabel}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** Server answers that belong to one field (a taken code, a bad value) are shown at that field. */
function useFieldErrors() {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const fromServer = (err: unknown, conflictField: string | ((message: string) => string)) => {
    if (err instanceof ApiError && err.kind === 'validation' && Object.keys(err.fieldErrors).length > 0) setErrors(err.fieldErrors)
    else if (err instanceof ApiError && err.status === 409) setErrors({ [typeof conflictField === 'function' ? conflictField(err.message) : conflictField]: err.message })
    else setErrors({})
  }
  return { errors, setErrors, fromServer }
}

// ---------- categories ----------

export function CategoryDialog({ category, onClose, onSaved }: { category?: Category; onClose: () => void; onSaved: (c: Category) => void }) {
  const [name, setName] = useState(category?.name ?? '')
  const [code, setCode] = useState(category?.code ?? '')
  const [description, setDescription] = useState(category?.description ?? '')
  const [sort, setSort] = useState(String(category?.sort_order ?? 0))
  const [tab, setTab] = useState<Category['tab']>(category?.tab ?? 'departments')
  const { errors, setErrors, fromServer } = useFieldErrors()
  const save = useMutation({
    mutationFn: () => {
      if (!category) {
        return api.post('/api/v1/service-categories', {
          body: { name: name.trim(), code: code.trim(), description: description.trim() || null, sort_order: Number(sort), tab },
        })
      }
      return api.patch('/api/v1/service-categories/{category_id}', {
        params: { category_id: category.id },
        body: { name: name.trim(), description: description.trim() || null, sort_order: Number(sort), tab },
      })
    },
    onSuccess: onSaved,
    // "A category with this code already exists." belongs at Code, a taken name at Name.
    onError: (err) => fromServer(err, (m) => (!category && /code/i.test(m) ? 'code' : 'name')),
  })
  const submit = () => {
    const next: Record<string, string> = {}
    if (!name.trim()) next.name = 'Enter a name.'
    if (!category && !CODE_PATTERN.test(code.trim())) next.code = 'Use 2 to 50 letters, digits, dashes or underscores.'
    const s = sortProblem(sort)
    if (s) next.sort_order = s
    setErrors(next)
    if (Object.keys(next).length === 0) save.mutate()
  }
  return (
    <FormDialog
      title={category ? `Edit category ${category.name}` : 'Add a category'}
      submitLabel={category ? 'Save changes' : 'Add category'}
      pending={save.isPending}
      error={save.error}
      hideError={Object.keys(errors).length > 0}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field label="Name" error={errors.name}>
        {(p) => <input {...p} type="text" maxLength={150} autoComplete="off" value={name} data-autofocus onChange={(e) => setName(e.target.value)} />}
      </Field>
      {category ? (
        <p className="hint">Code: {category.code} (cannot be changed)</p>
      ) : (
        <Field label="Code" hint="Short and upper case, for example TRANSPORT. It cannot be changed later." error={errors.code}>
          {(p) => <input {...p} type="text" maxLength={50} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
      )}
      <Field label="Description (optional)" error={errors.description}>
        {(p) => <textarea {...p} rows={2} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />}
      </Field>
      <Field label="Sort order" hint="Lower numbers are listed first." error={errors.sort_order}>
        {(p) => <input {...p} type="text" inputMode="numeric" autoComplete="off" value={sort} onChange={(e) => setSort(e.target.value)} />}
      </Field>
      <Field label="Shown under" hint="Departments appear on the Departments tab." error={errors.tab}>
        {(p) => (
          <select {...p} value={tab} onChange={(e) => setTab(e.target.value as Category['tab'])}>
            <option value="departments">Departments</option>
            <option value="rto_vahan">RTO Vahan</option>
            <option value="rto_sarthi">RTO Sarthi</option>
            <option value="vehicle_insurance">Vehicles tab: Vehicle Insurance</option>
          </select>
        )}
      </Field>
      {category ? (
        <LogoPicker kind="category" id={category.id} name={category.name} version={category.logo_version} />
      ) : (
        <p className="hint">Add the category first, then edit it to add a picture.</p>
      )}
    </FormDialog>
  )
}

// ---------- services ----------

/** Six random upper-case letters or digits, for names that give no usable code. */
function randomCodePart(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => chars[b % chars.length]).join('')
}

/** A code made from the name: upper case, other characters become "_", at most 50 characters. Empty when the name gives fewer than 2 usable characters. */
function serviceCodeFromName(name: string): string {
  const code = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50)
    .replace(/^_+|_+$/g, '')
  return code.length < 2 ? '' : code
}

interface DocPick {
  required: boolean
  multiple: boolean
  note: string
}

export function ServiceDialog({
  service,
  categories,
  defaultCategoryId,
  onClose,
  onSaved,
}: {
  service?: Service
  categories: Category[]
  defaultCategoryId?: number
  onClose: () => void
  onSaved: (s: Service) => void
}) {
  const qc = useQueryClient()
  const [name, setName] = useState(service?.name ?? '')
  const [code, setCode] = useState(service?.code ?? '')
  const [codeEdited, setCodeEdited] = useState(false)
  const [categoryId, setCategoryId] = useState(String(service?.category.id ?? defaultCategoryId ?? ''))
  const [feeType, setFeeType] = useState<ServiceFeeType>(service?.fee_type ?? 'fixed')
  const [fee, setFee] = useState(service?.default_service_fee ?? '')
  const [requiresVehicle, setRequiresVehicle] = useState(service?.requires_vehicle ?? false)
  const [typesText, setTypesText] = useState(service ? typesToText(typesOf(service)) : '')
  const [description, setDescription] = useState(service?.description ?? '')
  const [sort, setSort] = useState(String(service?.sort_order ?? 0))
  const [picks, setPicks] = useState<Record<number, DocPick>>({})
  // Once the service exists it is never created again, even if a document fails.
  const [created, setCreated] = useState<Service | null>(null)
  const [added, setAdded] = useState<number[]>([])
  const [partial, setPartial] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [createError, setCreateError] = useState<unknown>(null)
  const busy = useRef(false)
  const { errors, setErrors, fromServer } = useFieldErrors()
  const fixed = feeType === 'fixed'
  const locked = created !== null
  const shownCode = service ? service.code : codeEdited ? code : serviceCodeFromName(name)

  const docTypes = useQuery({
    queryKey: ['document-types', 'admin'],
    queryFn: () => api.get('/api/v1/document-types'),
    enabled: !service,
  })
  const activeTypes = (docTypes.data ?? []).filter((t) => t.is_active)

  const conflictField = (m: string) => (/code/i.test(m) || !/name/i.test(m) ? 'code' : 'name')
  const save = useMutation({
    mutationFn: () => {
      const defaultFee = fixed ? parseFee(fee) : null
      return api.patch('/api/v1/services/{service_id}', {
        params: { service_id: service?.id ?? 0 },
        body: {
          category_id: Number(categoryId),
          name: name.trim(),
          description: description.trim() || null,
          fee_type: feeType,
          default_service_fee: defaultFee,
          requires_vehicle: requiresVehicle,
          sort_order: Number(sort),
          types: textToTypes(typesText),
        },
      })
    },
    onSuccess: onSaved,
    onError: (err) => fromServer(err, conflictField),
  })

  /** The active service with this name and category, if one exists. */
  const findSameService = async (): Promise<Service | 'switched-off' | null> => {
    try {
      const all = await api.get('/api/v1/services')
      const matches = all.filter((s) => s.category.id === Number(categoryId) && s.name.trim().toLowerCase() === name.trim().toLowerCase())
      const active = matches.find((s) => s.is_active)
      if (active) return active
      return matches.length > 0 ? 'switched-off' : null
    } catch {
      return null
    }
  }

  const createAndAddDocuments = async (finalCode: string) => {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setPartial(null)
    setCreateError(null)
    try {
      let svc = created
      if (!svc) {
        try {
          svc = await api.post('/api/v1/services', {
            body: {
              category_id: Number(categoryId),
              name: name.trim(),
              code: finalCode,
              description: description.trim() || null,
              fee_type: feeType,
              default_service_fee: fixed ? parseFee(fee) : null,
              requires_vehicle: requiresVehicle,
              sort_order: Number(sort),
              types: textToTypes(typesText),
            },
          })
        } catch (err) {
          // A 409 may mean an earlier try saved this very service and its answer was lost.
          // Reuse an active service with the same name and category rather than strand the documents.
          const same = err instanceof ApiError && err.status === 409 ? await findSameService() : null
          if (same === 'switched-off') {
            setErrors({ name: 'A service with this name exists but is switched off. Switch it on in the Service catalogue, or use another name.' })
            setCreateError(null)
            return
          }
          if (!same) {
            fromServer(err, conflictField)
            setCreateError(err)
            return
          }
          svc = same
        }
        setCreated(svc)
        // A saved service must show in the lists even if a document fails below.
        void qc.invalidateQueries({ queryKey: ['services'] })
      }
      const failures: string[] = []
      const done = new Set(added)
      const wanted = activeTypes.map((t, i) => ({ t, sortOrder: (i + 1) * 10 })).filter(({ t }) => picks[t.id] && !done.has(t.id))
      for (const { t, sortOrder } of wanted) {
        const pick = picks[t.id]
        try {
          await api.post('/api/v1/services/{service_id}/document-requirements', {
            params: { service_id: svc.id },
            body: {
              document_type_id: t.id,
              is_required: pick.required,
              allow_multiple: pick.multiple,
              description: pick.note.trim() || null,
              sort_order: sortOrder,
            },
          })
          done.add(t.id)
        } catch (err) {
          // "Already lists this document type" means an earlier try saved it and its answer was lost.
          if (err instanceof ApiError && err.status === 409 && /already lists/i.test(err.message)) done.add(t.id)
          else failures.push(`${t.name} (${err instanceof ApiError ? err.message : 'Something went wrong'})`)
        }
      }
      setAdded([...done])
      void qc.invalidateQueries({ queryKey: ['service'] })
      if (failures.length > 0) {
        setPartial(
          `${svc.name} was saved, but these documents were not added: ${failures.join(', ')}. Press Try again to add them, or Close and add them on the service page.`,
        )
        return
      }
      onSaved(svc)
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  const submit = () => {
    const next: Record<string, string> = {}
    if (!name.trim()) next.name = 'Enter a name.'
    let finalCode = shownCode.trim()
    if (!service && !finalCode && !created) {
      // A name with no Latin letters or digits gives no code: make one the admin can see.
      finalCode = `SERVICE_${randomCodePart()}`
      setCode(finalCode)
      setCodeEdited(true)
    }
    if (!service && !CODE_PATTERN.test(finalCode)) next.code = 'Use 2 to 50 letters, digits, dashes or underscores.'
    if (!categoryId) next.category_id = 'Choose a category.'
    const typeProblem = typesProblem(textToTypes(typesText), name)
    if (typeProblem) next.types = typeProblem
    if (fixed && parseFee(fee) === null) next.default_service_fee = 'A fixed service fee needs an amount, such as 250 or 250.50.'
    const s = sortProblem(sort)
    if (s) next.sort_order = s
    setErrors(next)
    if (Object.keys(next).length > 0) return
    if (service) save.mutate()
    else void createAndAddDocuments(finalCode)
  }

  const setPick = (id: number, change: Partial<DocPick>) => setPicks((cur) => ({ ...cur, [id]: { ...cur[id], ...change } }))
  const togglePick = (id: number, on: boolean) =>
    setPicks((cur) => {
      const rest = { ...cur }
      delete rest[id]
      return on ? { ...rest, [id]: { required: true, multiple: false, note: '' } } : rest
    })
  const isPending = save.isPending || pending
  const error = save.error ?? createError

  return (
    <FormDialog
      title={service ? `Edit service ${service.name}` : 'Add a service'}
      wide={!service}
      submitLabel={service ? 'Save changes' : partial ? 'Try again' : 'Add service'}
      cancelLabel={partial ? 'Close' : 'Cancel'}
      pending={isPending}
      submitDisabled={!service && !locked && (docTypes.isPending || docTypes.isError)}
      error={error}
      hideError={Object.keys(errors).length > 0}
      onSubmit={submit}
      onClose={onClose}
    >
      <fieldset className="plain-fieldset" disabled={locked}>
        <Field label="Name" error={errors.name}>
          {(p) => <input {...p} type="text" maxLength={200} autoComplete="off" value={name} data-autofocus onChange={(e) => setName(e.target.value)} />}
        </Field>
        {service ? (
          <p className="hint">Code: {service.code} (cannot be changed)</p>
        ) : (
          <Field label="Code (made from the name, you can change it)" hint="Short and upper case, for example RC-RENEWAL. It cannot be changed after saving." error={errors.code}>
            {(p) => (
              <input
                {...p}
                type="text"
                maxLength={50}
                autoComplete="off"
                value={shownCode}
                onChange={(e) => {
                  setCode(e.target.value)
                  setCodeEdited(true)
                }}
              />
            )}
          </Field>
        )}
        {!service && categories.length === 0 ? (
          <p className="hint">No categories yet. Add one on the Categories tab first.</p>
        ) : (
          <Field label="Category" error={errors.category_id}>
            {(p) => (
              <select {...p} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Choose a category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.is_active ? '' : ' (inactive)'}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <fieldset className="field apply-box">
          <legend>Service fee</legend>
          <label className="check">
            <input type="radio" name="service-fee-type" checked={fixed} onChange={() => setFeeType('fixed')} />
            Fixed amount
          </label>
          <label className="check">
            <input type="radio" name="service-fee-type" checked={!fixed} onChange={() => setFeeType('variable')} />
            Varies per job
          </label>
        </fieldset>
        {fixed && (
          <Field label="Amount (₹)" hint="Added to a new job for this service." error={errors.default_service_fee}>
            {(p) => <input {...p} type="text" inputMode="decimal" autoComplete="off" value={fee} onChange={(e) => setFee(e.target.value)} />}
          </Field>
        )}
        <div className="field">
          <label className="check">
            <input type="checkbox" checked={requiresVehicle} onChange={(e) => setRequiresVehicle(e.target.checked)} />
            Needs a vehicle on the job
          </label>
        </div>
        <Field label="Types (optional)" hint="One on each line. Employees choose one on a new job. A short note can follow a dash: Family - One family" error={errors.types}>
          {(p) => <textarea {...p} rows={4} value={typesText} onChange={(e) => setTypesText(e.target.value)} />}
        </Field>
        <Field label="Description (optional)" error={errors.description}>
          {(p) => <textarea {...p} rows={2} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <Field label="Sort order" hint="Lower numbers are listed first." error={errors.sort_order}>
          {(p) => <input {...p} type="text" inputMode="numeric" autoComplete="off" value={sort} onChange={(e) => setSort(e.target.value)} />}
        </Field>
        {service && <LogoPicker kind="service" id={service.id} name={service.name} version={service.logo_version} />}
      </fieldset>

      {!service && (
        <fieldset className="field apply-box">
          <legend>Documents needed</legend>
          {docTypes.isPending && <Loading label="Loading document types..." />}
          {docTypes.isError && <ErrorNotice error={docTypes.error} onRetry={() => void docTypes.refetch()} />}
          {docTypes.data && activeTypes.length === 0 && <p className="hint">No document types yet. Add one on the Document types tab.</p>}
          {activeTypes.map((t) => {
            const pick = picks[t.id]
            const isAdded = added.includes(t.id)
            return (
              <div key={t.id} className="apply-row">
                <label className="check">
                  <input type="checkbox" checked={Boolean(pick)} disabled={isAdded} onChange={(e) => togglePick(t.id, e.target.checked)} />
                  {t.name}
                  {isAdded && <span className="hint"> (added)</span>}
                </label>
                {pick && (
                  <div className="apply-detail">
                    <label className="check">
                      <input type="checkbox" checked={pick.required} disabled={isAdded} onChange={(e) => setPick(t.id, { required: e.target.checked })} />
                      Required<span className="visually-hidden">: {t.name}</span>
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={pick.multiple} disabled={isAdded} onChange={(e) => setPick(t.id, { multiple: e.target.checked })} />
                      More than one file<span className="visually-hidden">: {t.name}</span>
                    </label>
                    <div className="apply-note">
                      <label htmlFor={`pick-note-${t.id}`}>
                        Note<span className="visually-hidden"> for {t.name}</span> (optional)
                      </label>
                      <SuggestBox inputId={`pick-note-${t.id}`} options={isAdded ? [] : REQUIREMENT_NOTES} value={pick.note} onPick={(note) => setPick(t.id, { note })} maxLength={5000} whole>
                        <input
                          id={`pick-note-${t.id}`}
                          type="text"
                          maxLength={5000}
                          autoComplete="off"
                          value={pick.note}
                          disabled={isAdded}
                          onChange={(e) => setPick(t.id, { note: e.target.value })}
                        />
                      </SuggestBox>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </fieldset>
      )}
      {partial && (
        <div role="alert" className="notice notice-error">
          {partial}
        </div>
      )}
    </FormDialog>
  )
}

// ---------- document types ----------

interface FieldRow extends OcrFieldDefinition {
  row: number
}

export function DocumentTypeDialog({ docType, onClose, onSaved }: { docType?: DocumentType; onClose: () => void; onSaved: (t: DocumentType) => void }) {
  const id = useId()
  const [name, setName] = useState(docType?.name ?? '')
  const [code, setCode] = useState(docType?.code ?? '')
  const [description, setDescription] = useState(docType?.description ?? '')
  const [sensitivity, setSensitivity] = useState<DocumentType['sensitivity']>(docType?.sensitivity ?? 'normal')
  const [vehicleRole, setVehicleRole] = useState(docType?.vehicle_role ?? '')
  const [needsVerification, setNeedsVerification] = useState(docType?.needs_verification ?? true)
  const [sort, setSort] = useState(String(docType?.sort_order ?? 0))
  const [nextRow, setNextRow] = useState(docType?.ocr_fields.length ?? 0)
  const [fields, setFields] = useState<FieldRow[]>((docType?.ocr_fields ?? []).map((f, i) => ({ ...f, row: i })))
  const { errors, setErrors, fromServer } = useFieldErrors()

  // Types that OCR reads (fields or a vehicle role) always need checking.
  const readByOcr = fields.length > 0 || vehicleRole !== ''
  /** Choosing a vehicle role adds the OCR fields that role needs, when they are missing. */
  const chooseRole = (role: string) => {
    setVehicleRole(role)
    const wanted = ROLE_OCR_FIELDS[role as UploadKind]
    if (!wanted) return
    const have = new Set(fields.map((f) => f.key.trim()))
    const missing = wanted.filter(([key]) => !have.has(key))
    if (missing.length === 0) return
    setFields((prev) => [...prev, ...missing.map(([key, label], i) => ({ row: nextRow + i, key, label, sensitive: false }))])
    setNextRow(nextRow + missing.length)
  }
  const setField = (row: number, change: Partial<OcrFieldDefinition>) => setFields((prev) => prev.map((f) => (f.row === row ? { ...f, ...change } : f)))
  const body = () => ({
    name: name.trim(),
    description: description.trim() || null,
    sensitivity,
    needs_verification: readByOcr || needsVerification,
    vehicle_role: (vehicleRole || null) as DocumentType['vehicle_role'],
    sort_order: Number(sort),
    ocr_fields: fields.map((f) => ({ key: f.key.trim(), label: f.label.trim(), sensitive: f.sensitive })),
  })
  const save = useMutation({
    mutationFn: () => (docType ? api.patch('/api/v1/document-types/{type_id}', { params: { type_id: docType.id }, body: body() }) : api.post('/api/v1/document-types', { body: { ...body(), code: code.trim() } })),
    onSuccess: onSaved,
    onError: (err) => fromServer(err, 'code'),
  })
  const submit = () => {
    const next: Record<string, string> = {}
    if (!name.trim()) next.name = 'Enter a name.'
    if (!docType && !CODE_PATTERN.test(code.trim())) next.code = 'Use 2 to 50 letters, digits, dashes or underscores.'
    const s = sortProblem(sort)
    if (s) next.sort_order = s
    if (fields.length > 30) next.fields = 'Use at most 30 fields.'
    const keys = new Set<string>()
    for (const f of fields) {
      const key = f.key.trim()
      if (!OCR_KEY_PATTERN.test(key)) next[`key-${f.row}`] = 'Use lower-case letters, digits and underscores, starting with a letter.'
      else if (keys.has(key)) next[`key-${f.row}`] = 'Each key can be used once.'
      keys.add(key)
      if (!f.label.trim()) next[`label-${f.row}`] = 'Enter a label.'
    }
    if (vehicleRole !== '' && !keys.has('registration_number')) next.vehicle_role = 'A document type with a vehicle role needs a field with the key registration_number.'
    setErrors(next)
    if (Object.keys(next).length === 0) save.mutate()
  }
  return (
    <FormDialog
      title={docType ? `Edit document type ${docType.name}` : 'Add a document type'}
      wide
      submitLabel={docType ? 'Save changes' : 'Add document type'}
      pending={save.isPending}
      error={save.error}
      hideError={Object.keys(errors).length > 0}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field label="Name" error={errors.name}>
        {(p) => <input {...p} type="text" maxLength={150} autoComplete="off" value={name} data-autofocus onChange={(e) => setName(e.target.value)} />}
      </Field>
      {docType ? (
        <p className="hint">Code: {docType.code} (cannot be changed)</p>
      ) : (
        <Field label="Code" hint="Short and upper case, for example AADHAAR. It cannot be changed later." error={errors.code}>
          {(p) => <input {...p} type="text" maxLength={50} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
      )}
      <Field label="Description (optional)" error={errors.description}>
        {(p) => <textarea {...p} rows={2} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />}
      </Field>
      <Field label="Sensitivity" hint="Sensitive documents (Aadhaar, PAN) get stricter handling." error={errors.sensitivity}>
        {(p) => (
          <select {...p} value={sensitivity} onChange={(e) => setSensitivity(e.target.value as DocumentType['sensitivity'])}>
            <option value="normal">Normal</option>
            <option value="sensitive">Sensitive</option>
          </select>
        )}
      </Field>
      <div className="field">
        <label className="check">
          <input type="checkbox" checked={readByOcr || needsVerification} disabled={readByOcr} aria-describedby={`${id}-checking-hint`} onChange={(e) => setNeedsVerification(e.target.checked)} />
          Needs checking
        </label>
        <span id={`${id}-checking-hint`} className="hint">{readByOcr ? 'Types that OCR reads always need checking.' : `Untick for photos or signatures: they count as done once uploaded.${docType ? ' Changes apply to new jobs only.' : ''}`}</span>
      </div>
      <Field label="Vehicle role" hint="A registration certificate creates or fills the customer's vehicle from its OCR fields. Choosing a role adds the fields it needs. A vehicle status screenshot (PNG or JPEG), insurance, PUC, permit, fitness certificate or tax receipt updates the expiry dates." error={errors.vehicle_role}>
        {(p) => (
          <select {...p} value={vehicleRole} onChange={(e) => chooseRole(e.target.value)}>
            <option value="">None</option>
            {UPLOAD_KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {VEHICLE_ROLE_LABEL[k.kind]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Sort order" hint="Lower numbers are listed first." error={errors.sort_order}>
        {(p) => <input {...p} type="text" inputMode="numeric" autoComplete="off" value={sort} onChange={(e) => setSort(e.target.value)} />}
      </Field>

      <fieldset className="apply-box">
        <legend>Fields read from this document (OCR)</legend>
        {fields.length === 0 && <p className="hint">No fields yet.</p>}
        {fields.map((f, i) => (
          <div key={f.row} className="filters">
            <Field label={`Field ${i + 1} key`} error={errors[`key-${f.row}`]}>
              {(p) => <input {...p} type="text" maxLength={50} autoComplete="off" value={f.key} onChange={(e) => setField(f.row, { key: e.target.value })} />}
            </Field>
            <Field label={`Field ${i + 1} label`} error={errors[`label-${f.row}`]}>
              {(p) => <input {...p} type="text" maxLength={100} autoComplete="off" value={f.label} onChange={(e) => setField(f.row, { label: e.target.value })} />}
            </Field>
            <div className="field">
              <label className="check">
                <input type="checkbox" checked={f.sensitive} onChange={(e) => setField(f.row, { sensitive: e.target.checked })} />
                Hide the value (Aadhaar, PAN)
                <span className="visually-hidden">: field {i + 1}</span>
              </label>
            </div>
            <div className="field">
              <button type="button" className="btn" onClick={() => setFields((prev) => prev.filter((x) => x.row !== f.row))}>
                Remove field {i + 1}
              </button>
            </div>
          </div>
        ))}
        {errors.fields && (
          <span id={`${id}-fields-error`} className="field-error" role="alert">
            {errors.fields}
          </span>
        )}
        <button
          type="button"
          className="btn"
          disabled={fields.length >= 30}
          onClick={() => {
            setFields((prev) => [...prev, { row: nextRow, key: '', label: '', sensitive: false }])
            setNextRow(nextRow + 1)
          }}
        >
          Add field
        </button>
      </fieldset>
    </FormDialog>
  )
}

// ---------- document requirements ----------

export function RequirementDialog({
  serviceId,
  requirement,
  documentTypes,
  onClose,
  onSaved,
}: {
  serviceId: number
  requirement?: Requirement
  /** Types that can still be added (create only). */
  documentTypes: DocumentType[]
  onClose: () => void
  onSaved: (r: Requirement) => void
}) {
  const [typeId, setTypeId] = useState('')
  const [required, setRequired] = useState(requirement?.is_required ?? true)
  const [multiple, setMultiple] = useState(requirement?.allow_multiple ?? false)
  const [description, setDescription] = useState(requirement?.description ?? '')
  const [sort, setSort] = useState(String(requirement?.sort_order ?? 0))
  const { errors, setErrors, fromServer } = useFieldErrors()
  const save = useMutation({
    mutationFn: () => {
      const common = { is_required: required, allow_multiple: multiple, description: description.trim() || null, sort_order: Number(sort) }
      if (!requirement) {
        return api.post('/api/v1/services/{service_id}/document-requirements', {
          params: { service_id: serviceId },
          body: { document_type_id: Number(typeId), ...common },
        })
      }
      return api.patch('/api/v1/services/{service_id}/document-requirements/{requirement_id}', {
        params: { service_id: serviceId, requirement_id: requirement.id },
        body: common,
      })
    },
    onSuccess: onSaved,
    onError: (err) => fromServer(err, 'document_type_id'),
  })
  const submit = () => {
    const next: Record<string, string> = {}
    if (!requirement && !typeId) next.document_type_id = 'Choose a document type.'
    const s = sortProblem(sort)
    if (s) next.sort_order = s
    setErrors(next)
    if (Object.keys(next).length === 0) save.mutate()
  }
  return (
    <FormDialog
      title={requirement ? `Edit document: ${requirement.document_type.name}` : 'Add document'}
      submitLabel={requirement ? 'Save changes' : 'Add document'}
      pending={save.isPending}
      error={save.error}
      hideError={Object.keys(errors).length > 0}
      onSubmit={submit}
      onClose={onClose}
    >
      {!requirement && (
        <Field label="Document type" error={errors.document_type_id}>
          {(p) => (
            <select {...p} value={typeId} data-autofocus onChange={(e) => setTypeId(e.target.value)}>
              <option value="">Choose a document type</option>
              {documentTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <div className="field">
        <label className="check">
          <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} />
          Required (untick for optional)
        </label>
      </div>
      <div className="field">
        <label className="check">
          <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} />
          More than one file may be uploaded
        </label>
      </div>
      <Field label="Note (optional)" error={errors.description}>
        {(p) => (
          <SuggestBox inputId={p.id} options={REQUIREMENT_NOTES} value={description} onPick={setDescription} maxLength={5000}>
            <textarea {...p} rows={2} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </SuggestBox>
        )}
      </Field>
      <Field label="Sort order" hint="Lower numbers are listed first." error={errors.sort_order}>
        {(p) => <input {...p} type="text" inputMode="numeric" autoComplete="off" value={sort} onChange={(e) => setSort(e.target.value)} />}
      </Field>
    </FormDialog>
  )
}
