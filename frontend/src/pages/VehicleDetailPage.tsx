import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { ApiError, api } from '../lib/api'
import { formatDate, formatDateTime } from '../lib/format'
import { categoryLabel, sourceLabel } from '../lib/vehicles'
import { RemindersPanel } from '../components/RemindersPanel'
import { ErrorNotice, Loading } from '../components/Status'
import { VehicleExpiriesPanel } from '../components/VehicleExpiriesPanel'
import { VehicleFormDialog } from '../components/VehicleFormDialog'
import { VehicleLookupsPanel } from '../components/VehicleLookupsPanel'

const CHALLAN: Record<string, string> = { unknown: 'Not checked yet', none: 'None pending', pending: 'Pending challans' }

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
              {v.contact_phone ?? 'Customer’s own number'}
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
          <div>
            <dt>Challans</dt>
            <dd>
              {CHALLAN[v.challan_status] ?? v.challan_status}
              {v.challan_checked_at && <span className="hint"> (checked {formatDateTime(v.challan_checked_at)})</span>}
            </dd>
          </div>
          <div>
            <dt>Added</dt>
            <dd>{formatDate(v.created_at)}</dd>
          </div>
        </dl>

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
        </div>
      </header>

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

      <VehicleLookupsPanel vehicle={v} />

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
            setSaved('Vehicle details saved.')
          }}
        />
      )}
    </div>
  )
}
