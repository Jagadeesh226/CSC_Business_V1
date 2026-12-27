import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { ApiError, api } from '../lib/api'
import { formatDate } from '../lib/format'
import { categoryLabel, sourceLabel } from '../lib/vehicles'
import { RemindersPanel } from '../components/RemindersPanel'
import { ErrorNotice, Loading } from '../components/Status'
import { VehicleExpiriesPanel } from '../components/VehicleExpiriesPanel'
import { VehicleScreenshotPanel } from '../components/VehicleScreenshotPanel'
import { ChallanButton, ChallanSummaryLine } from '../components/ChallanCheck'
import { VehicleFormDialog } from '../components/VehicleFormDialog'

const DETAIL_ROWS = [
  ['vehicle_class', 'Vehicle class'],
  ['fuel_type', 'Fuel type'],
  ['emission_norm', 'Emission norm'],
  ['registering_authority', 'Registering authority'],
  ['registration_date', 'Registration date'],
  ['vehicle_status', 'Vehicle status'],
] as const

/** One instance per vehicle: everything on screen (notices, dialogs) starts fresh when the vehicle changes. */
export function VehicleDetailPage() {
  const { id } = useParams()
  return <VehicleDetail key={id} />
}

function VehicleDetail() {
  const { id } = useParams()
  const vehicleId = Number(id)
  const valid = Number.isInteger(vehicleId) && vehicleId > 0
  const me = useMe()
  const isAdmin = me.data?.role === 'admin'
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState('')
  // Set when the vehicle was just added from a document whose number differs from the typed one.
  const location = useLocation()
  const navigate = useNavigate()
  const [documentWarning, setDocumentWarning] = useState(() => (location.state as { warning?: string | null } | null)?.warning ?? '')
  // Shown once: a reload or Back must not bring it back.
  useEffect(() => {
    if ((location.state as { warning?: string | null } | null)?.warning) navigate(location.pathname + location.search, { replace: true, state: null })
  }, [location, navigate])
  const savedRef = useRef<HTMLDivElement>(null)
  const [showClosed, setShowClosed] = useState(false)
  const [reminderPage, setReminderPage] = useState(1)

  useEffect(() => {
    if (saved) savedRef.current?.focus()
  }, [saved])

  const vehicle = useQuery({
    queryKey: ['vehicle', vehicleId],
    queryFn: () => api.get('/api/v1/vehicles/{vehicle_id}', { params: { vehicle_id: vehicleId } }),
    enabled: valid,
  })
  if (!valid || (vehicle.isError && vehicle.error instanceof ApiError && vehicle.error.status === 404)) {
    return (
      <div>
        <h1>Vehicle not found</h1>
        <Link to="/vehicles">Back to vehicles</Link>
      </div>
    )
  }
  if (vehicle.isPending) return <Loading label="Loading vehicle..." />
  if (vehicle.isError) return <ErrorNotice error={vehicle.error} onRetry={() => void vehicle.refetch()} />
  const v = vehicle.data
  const canEditNumbers = isAdmin || (me.data != null && v.assigned_to?.id === me.data.id)

  return (
    <div>
      <p>
        <Link to="/vehicles">All vehicles</Link>
      </p>
      <header className="job-head">
        <h1>{v.registration_number}</h1>
        {!v.is_active && <p className="status-cancelled">Inactive: no reminders are sent for this vehicle.</p>}
        <dl className="facts">
          <div>
            <dt>Customer</dt>
            <dd>
              <Link to={`/customers/${v.customer.id}`}>{v.customer.name}</Link>
            </dd>
          </div>
          <div>
            <dt>Category</dt>
            <dd>{categoryLabel(v.category)}</dd>
          </div>
          <div>
            <dt>Owner name</dt>
            <dd>{v.owner_name ?? '-'}</dd>
          </div>
          <div>
            <dt>Responsible</dt>
            <dd>{v.assigned_to?.name ?? 'Nobody yet'}</dd>
          </div>
          <div>
            <dt>Reminder mobile number</dt>
            <dd>
              {v.contact_phone ?? (v.customer.phone === null ? 'None yet' : 'Customer’s own number')}
              {!v.contact_phone && v.customer.phone && <span className="hint"> ({v.customer.phone})</span>}
              {v.contact_phone_source && <span className="hint"> ({sourceLabel(v.contact_phone_source)})</span>}
            </dd>
          </div>
          <div>
            <dt>Chassis number</dt>
            <dd>{v.chassis_number ?? '-'}</dd>
          </div>
          <div>
            <dt>Engine number</dt>
            <dd>{v.engine_number ?? '-'}</dd>
          </div>
          {DETAIL_ROWS.map(([key, label]) => {
            const value = v[key]
            return value === null || value === undefined || value === '' ? null : (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{key === 'registration_date' ? formatDate(String(value)) : String(value)}</dd>
              </div>
            )
          })}
          {v.hypothecated != null && (
            <div>
              <dt>Hypothecated</dt>
              <dd>{v.hypothecated ? 'Yes' : 'No'}</dd>
            </div>
          )}
          <div>
            <dt>Added</dt>
            <dd>{formatDate(v.created_at)}</dd>
          </div>
        </dl>

        {documentWarning && (
          <div role="alert" className="notice notice-warning">
            {documentWarning}
          </div>
        )}
        {saved && (
          <div ref={savedRef} tabIndex={-1} role="status" className="notice">
            {saved}
          </div>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Edit vehicle
          </button>
          <Link className="btn" to={`/jobs/new?customer_id=${v.customer.id}`}>
            New job for this customer
          </Link>
          <ChallanButton vehicleId={v.id} registration={v.registration_number} />
        </div>
        <ChallanSummaryLine vehicleId={v.id} />
      </header>

      <VehicleScreenshotPanel vehicle={v} />

      <VehicleExpiriesPanel vehicle={v} />

      <section className="section" aria-labelledby="reminders-heading">
        <h2 id="reminders-heading">Reminders</h2>
        <div className="field">
          <label className="check">
            <input
              type="checkbox"
              checked={showClosed}
              onChange={(e) => {
                setShowClosed(e.target.checked)
                setReminderPage(1)
              }}
            />
            Include closed reminders
          </label>
        </div>
        <RemindersPanel vehicleId={v.id} status={showClosed ? 'all' : 'open'} page={reminderPage} onPage={setReminderPage} />
      </section>

      {editing && (
        <VehicleFormDialog
          mode={{ kind: 'edit', vehicle: v, canEditNumbers }}
          isAdmin={isAdmin}
          meId={me.data?.id}
          onClose={() => setEditing(false)}
          onSaved={(updated) => {
            setEditing(false)
            qc.setQueryData(['vehicle', vehicleId], updated)
            void qc.invalidateQueries({ queryKey: ['vehicles'] })
            void qc.invalidateQueries({ queryKey: ['reminders'] })
            setDocumentWarning('')
            setSaved('Vehicle details saved.')
          }}
        />
      )}
    </div>
  )
}
