import { documentNumberWarning } from '../lib/vehicles'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { ApiError, api } from '../lib/api'
import { positiveId } from '../lib/admin'
import { dateProblem } from '../lib/dates'
import { draftIs, forgetDraft, keptDraft } from '../lib/jobDraft'
import { formatDate, statusLabel } from '../lib/format'
import type { Job, Service } from '../lib/types'
import { AssigneesPanel } from '../components/AssigneesPanel'
import { ChecklistPanel } from '../components/ChecklistPanel'
import { CustomerPicker, type PickedCustomer } from '../components/CustomerPicker'
import { DateInput } from '../components/DateInput'
import { Field } from '../components/Field'
import { FeesPanel } from '../components/FeesPanel'
import { hasReceivedPayment, isCancelled, isClosed } from '../lib/jobs'
import { ServicePicker } from '../components/ServicePicker'
import { MAX_PEOPLE, fullServiceName, optionsOf, peopleNumber, typesOf } from '../lib/serviceTypes'
import { SuggestBox } from '../components/SuggestBox'
import { jobNoteSuggestions } from '../lib/suggestions'
import { VehicleFormDialog } from '../components/VehicleFormDialog'
import { ErrorNotice, Loading } from '../components/Status'
import { useOnce } from '../lib/hooks'
import { UnsavedWarning } from '../components/UnsavedWarning'

export function NewJobPage() {
  // "Create another job" starts a fresh wizard.
  const [run, setRun] = useState(0)
  const [params, setParams] = useSearchParams()
  // The job made here is in the address, so coming back from a document's review
  // (or reloading) shows it again instead of an empty form.
  const createdId = positiveId(params.get('job')) ?? null
  const [shownId, setShownId] = useState(createdId)
  if (createdId !== shownId) {
    setShownId(createdId)
    // "New Job" chosen in the menu while a created job is shown: a fresh form.
    if (createdId === null) setRun((n) => n + 1)
  }
  const another = () => {
    // The next customer usually needs a different service, so the chosen one is not kept.
    const next = new URLSearchParams(params)
    for (const name of ['job', 'service_id', 'service_type']) next.delete(name)
    if (String(next) !== String(params)) setParams(next, { replace: true })
    if (createdId === null) setRun((n) => n + 1)
  }
  const onCreated = (id: number) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.set('job', String(id))
        return next
      },
      { replace: true },
    )
  return <Wizard key={run} createdId={createdId} onCreated={onCreated} onAnother={another} />
}

function Wizard({
  createdId,
  onCreated,
  onAnother,
}: {
  createdId: number | null
  onCreated: (jobId: number) => void
  onAnother: () => void
}) {
  const me = useMe()
  const isAdmin = me.data?.role === 'admin'
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const urlCustomerId = Number(params.get('customer_id')) || 0

  const urlServiceId = positiveId(params.get('service_id')) ?? 0
  // The session ended while this person was typing: they go on where they were.
  const [draft] = useState(() => (createdId === null ? keptDraft(me.data?.id) : null))
  useEffect(forgetDraft, [])
  const [pickedService, setPickedService] = useState<Service | null | undefined>(draft?.service)
  const [pickedType, setPickedType] = useState<string | null | undefined>(draft?.type)
  const [pickedOption, setPickedOption] = useState<string | null>(draft?.option ?? null)
  const [peopleText, setPeopleText] = useState(draft?.people ?? '')
  const [mobile, setMobile] = useState(draft?.mobile ?? '')
  const [picked, setPicked] = useState<PickedCustomer | null | undefined>(draft?.customer)
  const [titleText, setTitleText] = useState<string | null>(draft?.title ?? null) // null: follow the service name
  const [dueDate, setDueDate] = useState(draft?.dueDate ?? '')
  const [description, setDescription] = useState(draft?.description ?? '')
  const [vehicleId, setVehicleId] = useState(draft?.vehicleId ?? '')
  const [uploading, setUploading] = useState(false)
  const [feeDraft, setFeeDraft] = useState(false)
  const [touched, setTouched] = useState(false)
  const [confirmAnother, setConfirmAnother] = useState(false)
  const [addingVehicle, setAddingVehicle] = useState(false)
  const [vehicleWarning, setVehicleWarning] = useState('')
  const once = useOnce()
  const createdHeading = useRef<HTMLHeadingElement>(null)

  // A customer chosen in the URL is filled in without asking again.
  const fromUrl = useQuery({
    queryKey: ['customer', urlCustomerId],
    queryFn: () => api.get('/api/v1/customers/{customer_id}', { params: { customer_id: urlCustomerId } }),
    enabled: urlCustomerId > 0,
  })
  // A service chosen in the URL (from a department page) is preselected; the employee can still change it.
  const serviceFromUrl = useQuery({
    queryKey: ['service', urlServiceId],
    queryFn: () => api.get('/api/v1/services/{service_id}', { params: { service_id: urlServiceId } }),
    enabled: urlServiceId > 0,
    retry: false,
  })
  const urlService = serviceFromUrl.data?.is_active ? serviceFromUrl.data : null
  const service = pickedService !== undefined ? pickedService : urlService
  // The type of a service that comes in types (from its page under Departments, or chosen here).
  const types = service ? typesOf(service) : []
  const urlType = params.get('service_type')
  const wantedType = pickedType !== undefined ? pickedType : urlType
  const type = types.find((t) => t.name === wantedType) ?? null
  const serviceType = type?.name ?? null
  // What the type itself asks: one of its choices, and how many people its fee is for.
  const options = optionsOf(type)
  const serviceOption = pickedOption !== null && options.includes(pickedOption) ? pickedOption : null
  const people = type?.per_person ? peopleNumber(peopleText) : null
  const urlCustomer: PickedCustomer | null = fromUrl.data
    ? { id: fromUrl.data.id, name: fromUrl.data.name, phone: fromUrl.data.phone }
    : null
  const customer = picked !== undefined ? picked : urlCustomer
  // A vehicle belongs to one customer and one kind of service: start again when either changes.
  const chooseService = (next: Service | null) => {
    // Choosing the same service again keeps its type.
    if (next?.id !== service?.id) {
      setPickedType(null)
      setPickedOption(null)
      setPeopleText('')
    }
    setPickedService(next)
    setVehicleId('')
    setVehicleWarning('')
  }
  const chooseCustomer = (next: PickedCustomer | null) => {
    setPicked(next)
    setVehicleId('')
    setVehicleWarning('')
  }

  const title = titleText ?? (service ? fullServiceName(service, serviceType, serviceOption) : '')

  const vehicles = useQuery({
    queryKey: ['vehicles', { customer_id: customer?.id }],
    queryFn: () => api.get('/api/v1/vehicles', { query: { customer_id: customer?.id, page_size: 100 } }),
    enabled: service?.requires_vehicle === true && customer !== null,
  })

  const job = useQuery({
    queryKey: ['job', createdId],
    queryFn: () => api.get('/api/v1/jobs/{job_id}', { params: { job_id: createdId ?? 0 } }),
    enabled: createdId !== null,
    staleTime: 10_000,
  })

  const create = useMutation({
    mutationFn: () =>
      api.post('/api/v1/jobs', {
        body: {
          customer_id: customer?.id ?? 0,
          service_id: service?.id ?? 0,
          ...(serviceType ? { service_type: serviceType } : {}),
          ...(serviceOption ? { service_option: serviceOption } : {}),
          ...(people !== null ? { people_count: people } : {}),
          title: title.trim(),
          due_date: dueDate || null,
          description: description.trim() || null,
          vehicle_id: service?.requires_vehicle && vehicleId ? Number(vehicleId) : null,
        },
      }),
    onSuccess: (data: Job) => {
      qc.setQueryData(['job', data.id], data)
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      onCreated(data.id)
      setTimeout(() => createdHeading.current?.focus(), 0)
    },
  })

  const errors = {
    service: service ? undefined : 'Choose a service.',
    type: types.length > 0 && !serviceType ? 'Choose the type.' : undefined,
    option: options.length > 0 && !serviceOption ? 'Choose what it is for.' : undefined,
    people: type?.per_person && people === null ? `Enter how many people, from 1 to ${MAX_PEOPLE}.` : undefined,
    customer: customer ? undefined : 'Choose or create a customer.',
    title: title.trim() ? (title.trim().length > 200 ? 'Use 200 characters or fewer.' : undefined) : 'Enter a job title.',
    dueDate: dateProblem(dueDate),
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (Object.values(errors).some(Boolean)) return
    void once(() => create.mutateAsync())
  }

  const onBusy = useCallback((busy: boolean) => setUploading(busy), [])
  const onFeeDirty = useCallback((dirty: boolean) => setFeeDraft(dirty), [])

  const created = createdId !== null
  const beforeDirty =
    (pickedService !== undefined && (pickedService?.id ?? null) !== (urlService?.id ?? null)) ||
    (serviceType !== null && serviceType !== urlType) ||
    serviceOption !== null ||
    (type?.per_person === true && peopleText !== '') ||
    mobile.trim() !== '' ||
    titleText !== null ||
    dueDate !== '' ||
    description.trim() !== '' ||
    (customer !== null && customer.id !== urlCustomer?.id)
  const dirty = created ? uploading || feeDraft : beforeDirty
  useEffect(() => {
    draftIs(
      !created && beforeDirty
        ? { service: pickedService, type: pickedType, option: pickedOption, people: peopleText, mobile, customer: picked, title: titleText, dueDate, description, vehicleId }
        : null,
    )
  })
  useEffect(() => () => draftIs(null), [])

  const j = job.data
  return (
    <div>
      <UnsavedWarning
        dirty={dirty}
        message={
          created
            ? 'A file is still being sent or a fee has not been added. If you leave, it will be lost.'
            : 'The job has not been created yet. If you leave, what you entered will be lost.'
        }
      />
      <h1>New job</h1>
      {draft && !created && (
        <div role="status" className="notice">
          What you had entered is still here.
        </div>
      )}

      {!created && (
        <>
          <section className="card section" aria-labelledby="step-service">
            <h2 id="step-service">1. Service</h2>
            <ServicePicker
              value={service}
              onChange={chooseService}
              type={serviceType}
              onTypeChange={setPickedType}
              typeError={touched ? errors.type : undefined}
              option={serviceOption}
              onOptionChange={setPickedOption}
              optionError={touched ? errors.option : undefined}
              people={peopleText}
              onPeopleChange={setPeopleText}
              peopleError={touched ? errors.people : undefined}
            />
            {urlServiceId > 0 && serviceFromUrl.isError && <ErrorNotice error={serviceFromUrl.error} onRetry={() => void serviceFromUrl.refetch()} />}
            {serviceFromUrl.data && !serviceFromUrl.data.is_active && pickedService === undefined && (
              <div role="status" className="notice">
                That service is switched off — choose another.
              </div>
            )}
            {touched && errors.service && (
              <p role="alert" className="field-error">
                {errors.service}
              </p>
            )}
          </section>

          <section className="card section" aria-labelledby="step-customer">
            <h2 id="step-customer">2. Customer</h2>
            <CustomerPicker value={customer} onChange={chooseCustomer} mobile={mobile} onMobileChange={setMobile} />
            {touched && errors.customer && (
              <p role="alert" className="field-error">
                {errors.customer}
              </p>
            )}
            {urlCustomerId > 0 && fromUrl.isError && <ErrorNotice error={fromUrl.error} onRetry={() => void fromUrl.refetch()} />}
          </section>

          <form id="new-job" onSubmit={submit} noValidate aria-label="New job">
          <section className="card section" aria-labelledby="step-details">
            <h2 id="step-details">3. Job details</h2>
            <Field label="Job title" error={touched ? errors.title : undefined}>
              {(p) => <input {...p} value={title} onChange={(e) => setTitleText(e.target.value)} autoComplete="off" />}
            </Field>
            <Field label="Due date (optional)" error={touched ? errors.dueDate : undefined}>
              {(p) => <DateInput {...p} value={dueDate} onChange={setDueDate} />}
            </Field>
            <Field label="Notes (optional)">
              {(p) => (
                <SuggestBox inputId={p.id} options={jobNoteSuggestions(service, title)} value={description} onPick={setDescription} maxLength={5000}>
                  <textarea {...p} rows={3} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />
                </SuggestBox>
              )}
            </Field>
            {service?.requires_vehicle && (
              <>
                {!customer && <p className="hint">Choose a customer to pick one of their vehicles.</p>}
                {customer && vehicles.isPending && <Loading label="Loading vehicles..." />}
                {customer && vehicles.isError && <ErrorNotice error={vehicles.error} onRetry={() => void vehicles.refetch()} />}
                {customer && vehicles.data && vehicles.data.items.length === 0 && (
                  <div className="notice notice-warning">
                    <p style={{ margin: 0 }}>This service needs a vehicle, but {customer.name} has none recorded yet.</p>
                    <button type="button" className="btn" style={{ marginTop: 8 }} onClick={() => setAddingVehicle(true)}>
                      Add vehicle
                    </button>
                  </div>
                )}
                {customer && vehicles.data && vehicles.data.items.length > 0 && (
                  <Field label="Vehicle">
                    {(p) => (
                      <select {...p} value={vehicleId} onChange={(e) => {
                          setVehicleId(e.target.value)
                          setVehicleWarning('')
                        }}>
                        <option value="">Choose a vehicle</option>
                        {vehicles.data.items.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.registration_number}
                            {v.owner_name ? ` (${v.owner_name})` : ''}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                )}
                {vehicleWarning && (
                  <div role="alert" className="notice notice-warning">
                    {vehicleWarning}
                  </div>
                )}
                {customer && vehicles.data && vehicles.data.items.length > 0 && (
                  <p>
                    <button type="button" className="btn" onClick={() => setAddingVehicle(true)}>
                      Add vehicle
                    </button>
                  </p>
                )}
              </>
            )}
          </section>

          {create.isError && (
            <div role="alert" className="notice notice-error">
              {create.error instanceof ApiError ? create.error.message : 'Something went wrong. Please try again.'}
            </div>
          )}
          </form>
          {/* Outside the form, which starts far down the page: on phones this stays at the bottom of the screen from the top of the page on. */}
          <div className="actions form-actions">
            <button type="submit" form="new-job" className="btn btn-primary" disabled={create.isPending}>
              {create.isPending ? 'Creating job...' : 'Create job'}
            </button>
          </div>
        {addingVehicle && customer && (
        <VehicleFormDialog
          mode={{ kind: 'create', customer }}
          isAdmin={isAdmin}
          meId={me.data?.id}
          onClose={() => setAddingVehicle(false)}
          onSaved={(v) => {
            // The other fields stay as they are; only the vehicle list is refreshed and the new one chosen.
            void qc.invalidateQueries({ queryKey: ['vehicles'] })
            setVehicleId(String(v.id))
            setVehicleWarning(documentNumberWarning(v) ?? '')
            setAddingVehicle(false)
          }}
        />
      )}
        </>
      )}

      {created && job.isPending && <Loading label="Loading job..." />}
      {created && job.isError && <ErrorNotice error={job.error} onRetry={() => void job.refetch()} />}
      {created && j && (
        <>
          <section className="notice" aria-labelledby="created-heading" role="status">
            <h2 id="created-heading" tabIndex={-1} ref={createdHeading}>
              Job {j.job_number} created
            </h2>
            <p style={{ margin: 0 }}>
              {j.title} for {j.customer.name}. Status: {statusLabel(j.status)}.
              {j.due_date ? ` Due ${formatDate(j.due_date)}.` : ''}
            </p>
          </section>

          <section className="card section" aria-labelledby="step-docs">
            <h2 id="step-docs" tabIndex={-1}>4. Documents</h2>
            <ChecklistPanel jobId={j.id} customerId={j.customer.id} canChange={!isCancelled(j) && (!isClosed(j) || isAdmin)} onBusyChange={onBusy} />
          </section>

          <section className="card section" aria-labelledby="step-fees">
            <h2 id="step-fees">5. Fees</h2>
            <FeesPanel
              jobId={j.id}
              service={j.service}
              title={j.title}
              isAdmin={isAdmin}
              canAdd={!isCancelled(j) && (isAdmin || !hasReceivedPayment(j))}
              readOnly={isCancelled(j)}
              addBlockedReason="A payment has been received, so only an admin can add fees now."
              onDirtyChange={onFeeDirty}
            />
          </section>

          <section className="card section" aria-labelledby="step-assign">
            <h2 id="step-assign">6. Assigned to</h2>
            {!isAdmin && <p className="hint">You are assigned so you can keep working on it. An admin can change this.</p>}
            <AssigneesPanel job={j} isAdmin={isAdmin} />
          </section>

          <section className="card section" aria-labelledby="step-next">
            <h2 id="step-next">What next?</h2>
            <div className="actions">
              <Link className="btn" to={`/customers/${j.customer.id}`}>
                Open customer
              </Link>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const el = document.getElementById('step-docs')
                  el?.scrollIntoView?.()
                  el?.focus()
                }}
              >
                Add document
              </button>
              <Link className="btn" to={`/jobs/${j.id}`}>
                Open job
              </Link>
              <Link className="btn" to={`/jobs/${j.id}#pay-heading`}>
                Record payment
              </Link>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => (dirty ? setConfirmAnother(true) : onAnother())}
              >
                Create another job
              </button>
            </div>
            {confirmAnother && dirty && (
              <div role="alert" className="notice notice-warning">
                <p style={{ margin: 0 }}>
                  A file is still being sent or a fee has not been added. Starting another job now will lose it.
                </p>
                <div className="actions" style={{ marginTop: 8 }}>
                  <button type="button" className="btn" onClick={() => setConfirmAnother(false)}>
                    Keep working on this job
                  </button>
                  <button type="button" className="btn btn-danger" onClick={onAnother}>
                    Start another job anyway
                  </button>
                </div>
              </div>
            )}
            <p className="hint">Payments are recorded on the job page, once fees are added.</p>
          </section>
        </>
      )}
    </div>
  )
}
