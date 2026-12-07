import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { CODE_PATTERN, OCR_KEY_PATTERN, parseFee } from '../lib/admin'
import type { Category, DocumentType, OcrFieldDefinition, Requirement, Service, ServiceFeeType } from '../lib/types'
import { Dialog } from './Dialog'
import { Field } from './Field'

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
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? 'Saving...' : submitLabel}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={pending}>
            Cancel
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
  const { errors, setErrors, fromServer } = useFieldErrors()
  const save = useMutation({
    mutationFn: () => {
      if (!category) {
        return api.post('/api/v1/service-categories', {
          body: { name: name.trim(), code: code.trim(), description: description.trim() || null, sort_order: Number(sort) },
        })
      }
      return api.patch('/api/v1/service-categories/{category_id}', {
        params: { category_id: category.id },
        body: { name: name.trim(), description: description.trim() || null, sort_order: Number(sort) },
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
    </FormDialog>
  )
}

// ---------- services ----------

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
  const [name, setName] = useState(service?.name ?? '')
  const [code, setCode] = useState(service?.code ?? '')
  const [categoryId, setCategoryId] = useState(String(service?.category.id ?? defaultCategoryId ?? ''))
  const [feeType, setFeeType] = useState<ServiceFeeType>(service?.fee_type ?? 'fixed')
  const [fee, setFee] = useState(service?.default_service_fee ?? '')
  const [requiresVehicle, setRequiresVehicle] = useState(service?.requires_vehicle ?? false)
  const [description, setDescription] = useState(service?.description ?? '')
  const [sort, setSort] = useState(String(service?.sort_order ?? 0))
  const { errors, setErrors, fromServer } = useFieldErrors()
  const fixed = feeType === 'fixed'

  const save = useMutation({
    mutationFn: () => {
      const defaultFee = fixed ? parseFee(fee) : null
      if (!service) {
        return api.post('/api/v1/services', {
          body: {
            category_id: Number(categoryId),
            name: name.trim(),
            code: code.trim(),
            description: description.trim() || null,
            fee_type: feeType,
            default_service_fee: defaultFee,
            requires_vehicle: requiresVehicle,
            sort_order: Number(sort),
          },
        })
      }
      return api.patch('/api/v1/services/{service_id}', {
        params: { service_id: service.id },
        body: {
          category_id: Number(categoryId),
          name: name.trim(),
          description: description.trim() || null,
          fee_type: feeType,
          default_service_fee: defaultFee,
          requires_vehicle: requiresVehicle,
          sort_order: Number(sort),
        },
      })
    },
    onSuccess: onSaved,
    onError: (err) => fromServer(err, 'code'),
  })
  const submit = () => {
    const next: Record<string, string> = {}
    if (!name.trim()) next.name = 'Enter a name.'
    if (!service && !CODE_PATTERN.test(code.trim())) next.code = 'Use 2 to 50 letters, digits, dashes or underscores.'
    if (!categoryId) next.category_id = 'Choose a category.'
    if (fixed && parseFee(fee) === null) next.default_service_fee = 'A fixed-fee service needs a default fee, such as 250 or 250.50.'
    const s = sortProblem(sort)
    if (s) next.sort_order = s
    setErrors(next)
    if (Object.keys(next).length === 0) save.mutate()
  }
  return (
    <FormDialog
      title={service ? `Edit service ${service.name}` : 'Add a service'}
      submitLabel={service ? 'Save changes' : 'Add service'}
      pending={save.isPending}
      error={save.error}
      hideError={Object.keys(errors).length > 0}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field label="Name" error={errors.name}>
        {(p) => <input {...p} type="text" maxLength={200} autoComplete="off" value={name} data-autofocus onChange={(e) => setName(e.target.value)} />}
      </Field>
      {service ? (
        <p className="hint">Code: {service.code} (cannot be changed)</p>
      ) : (
        <Field label="Code" hint="Short and upper case, for example RC-RENEWAL. It cannot be changed later." error={errors.code}>
          {(p) => <input {...p} type="text" maxLength={50} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
      )}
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
      <Field label="Fee type">
        {(p) => (
          <select {...p} value={feeType} onChange={(e) => setFeeType(e.target.value as ServiceFeeType)}>
            <option value="fixed">Fixed fee (added to every job automatically)</option>
            <option value="variable">Variable (the fee is entered on each job)</option>
          </select>
        )}
      </Field>
      {fixed && (
        <Field label="Default fee (₹)" hint="Added to a new job for this service." error={errors.default_service_fee}>
          {(p) => <input {...p} type="text" inputMode="decimal" autoComplete="off" value={fee} onChange={(e) => setFee(e.target.value)} />}
        </Field>
      )}
      <div className="field">
        <label className="check">
          <input type="checkbox" checked={requiresVehicle} onChange={(e) => setRequiresVehicle(e.target.checked)} />
          Needs a vehicle on the job
        </label>
      </div>
      <Field label="Description (optional)" error={errors.description}>
        {(p) => <textarea {...p} rows={2} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />}
      </Field>
      <Field label="Sort order" hint="Lower numbers are listed first." error={errors.sort_order}>
        {(p) => <input {...p} type="text" inputMode="numeric" autoComplete="off" value={sort} onChange={(e) => setSort(e.target.value)} />}
      </Field>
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
  const setField = (row: number, change: Partial<OcrFieldDefinition>) => setFields((prev) => prev.map((f) => (f.row === row ? { ...f, ...change } : f)))
  const body = () => ({
    name: name.trim(),
    description: description.trim() || null,
    sensitivity,
    needs_verification: readByOcr || needsVerification,
    vehicle_role: (vehicleRole || null) as 'registration_certificate' | null,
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
    if (vehicleRole && !keys.has('registration_number')) next.vehicle_role = 'A registration certificate needs a field with the key registration_number.'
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
      <Field label="Vehicle role" hint="A registration certificate creates or fills the customer's vehicle from its OCR fields." error={errors.vehicle_role}>
        {(p) => (
          <select {...p} value={vehicleRole} onChange={(e) => setVehicleRole(e.target.value as '' | 'registration_certificate')}>
            <option value="">None</option>
            <option value="registration_certificate">Registration certificate</option>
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
      title={requirement ? `Edit requirement: ${requirement.document_type.name}` : 'Add a required document'}
      submitLabel={requirement ? 'Save changes' : 'Add requirement'}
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
        {(p) => <textarea {...p} rows={2} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />}
      </Field>
      <Field label="Sort order" hint="Lower numbers are listed first." error={errors.sort_order}>
        {(p) => <input {...p} type="text" inputMode="numeric" autoComplete="off" value={sort} onChange={(e) => setSort(e.target.value)} />}
      </Field>
    </FormDialog>
  )
}
