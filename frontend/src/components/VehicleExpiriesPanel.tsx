import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatDate, formatDateTime } from '../lib/format'
import type { ExpiryRead, ExpiryType, Vehicle } from '../lib/types'
import { EXPIRY_TYPES, daysText, errorText, expiryLabel, sourceLabel } from '../lib/vehicles'
import { Dialog } from './Dialog'
import { Field } from './Field'
import { Empty, ErrorNotice, Loading } from './Status'
import { TableWrap } from './TableWrap'

const EARLIEST = '2000-01-01'
const LATEST = '2099-12-31'

/** The five validity dates of one vehicle, each with its history. */
export function VehicleExpiriesPanel({ vehicle }: { vehicle: Vehicle }) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState<ExpiryType | null>(null)
  const [history, setHistory] = useState<ExpiryType | null>(null)
  const [notice, setNotice] = useState('')
  const noticeRef = useRef<HTMLDivElement>(null)

  // The dialog's opener gets focus back when it closes; the confirmation then takes it.
  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  const onSaved = (type: ExpiryType, date: string | null) => {
    setEditing(null)
    setNotice(date ? `${expiryLabel(type)} date set to ${formatDate(date)}. The old date is kept in the history.` : `${expiryLabel(type)} date cleared. The old date is kept in the history.`)
    void qc.invalidateQueries({ queryKey: ['vehicle', vehicle.id] })
    void qc.invalidateQueries({ queryKey: ['vehicles'] })
    void qc.invalidateQueries({ queryKey: ['reminders'] })
    void qc.invalidateQueries({ queryKey: ['vehicle-expiries'] })
  }

  return (
    <section className="section" aria-labelledby="expiries-heading">
      <h2 id="expiries-heading">Validity dates</h2>
      {notice && (
        <div ref={noticeRef} tabIndex={-1} role="status" className="notice">
          {notice}
        </div>
      )}
      <TableWrap>
        <table>
          <caption className="visually-hidden">Validity dates of {vehicle.registration_number}</caption>
          <thead>
            <tr>
              <th scope="col">Document</th>
              <th scope="col">Valid until</th>
              <th scope="col">Source</th>
              <th scope="col">Recorded</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {EXPIRY_TYPES.map((type) => {
              const cur = vehicle.expiries.find((e) => e.expiry_type === type)
              const has = !!cur?.valid_until
              return (
                <tr key={type}>
                  <th scope="row">{expiryLabel(type)}</th>
                  <td>
                    {has ? (
                      <>
                        {formatDate(cur.valid_until)} <span className="hint">({daysText(cur.days_left)})</span>
                        {cur.days_left !== null && cur.days_left < 0 && <span className="status-cancelled"> Expired</span>}
                      </>
                    ) : (
                      'Not set'
                    )}
                  </td>
                  <td>{cur ? sourceLabel(cur.source) : '-'}</td>
                  <td>{cur ? `${cur.recorded_by?.name ?? 'System'}, ${formatDateTime(cur.recorded_at)}` : '-'}</td>
                  <td>
                    <button type="button" className="btn" onClick={() => setEditing(type)}>
                      {has ? 'Change date' : 'Set date'}
                      {' '}<span className="visually-hidden">for {expiryLabel(type)}</span>
                    </button>{' '}
                    <button
                      type="button"
                      className="btn"
                      aria-expanded={history === type}
                      onClick={() => setHistory(history === type ? null : type)}
                    >
                      {history === type ? 'Hide history' : 'History'}
                      {' '}<span className="visually-hidden">of {expiryLabel(type)}</span>
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </TableWrap>
      {history && <History vehicleId={vehicle.id} type={history} />}
      {editing && (
        <SetDateDialog
          vehicleId={vehicle.id}
          type={editing}
          current={vehicle.expiries.find((e) => e.expiry_type === editing) ?? null}
          onClose={() => setEditing(null)}
          onSaved={onSaved}
        />
      )}
    </section>
  )
}

function History({ vehicleId, type }: { vehicleId: number; type: ExpiryType }) {
  const history = useQuery({
    queryKey: ['vehicle', vehicleId, 'history', type],
    queryFn: () => api.get('/api/v1/vehicles/{vehicle_id}/expiries/{expiry_type}/history', { params: { vehicle_id: vehicleId, expiry_type: type } }),
  })
  return (
    <div aria-live="polite">
      <h3>{expiryLabel(type)} history</h3>
      {history.isPending && <Loading label="Loading history..." />}
      {history.isError && <ErrorNotice error={history.error} onRetry={() => void history.refetch()} />}
      {history.data && history.data.items.length === 0 && <Empty>No dates have been recorded yet.</Empty>}
      {history.data && history.data.items.length > 0 && (
        <TableWrap>
          <table>
            <caption className="visually-hidden">{expiryLabel(type)} history, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Valid until</th>
                <th scope="col">Source</th>
                <th scope="col">Set by</th>
                <th scope="col">When</th>
              </tr>
            </thead>
            <tbody>
              {history.data.items.map((h: ExpiryRead, i) => (
                <tr key={`${h.recorded_at}-${i}`}>
                  <td>
                    {h.valid_until ? formatDate(h.valid_until) : 'Cleared'}
                    {i === 0 && <span className="hint"> (current)</span>}
                  </td>
                  <td>{sourceLabel(h.source)}</td>
                  <td>{h.recorded_by?.name ?? 'System'}</td>
                  <td>{formatDateTime(h.recorded_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </div>
  )
}

function SetDateDialog({
  vehicleId,
  type,
  current,
  onClose,
  onSaved,
}: {
  vehicleId: number
  type: ExpiryType
  current: ExpiryRead | null
  onClose: () => void
  onSaved: (type: ExpiryType, date: string | null) => void
}) {
  const [date, setDate] = useState(current?.valid_until ?? '')
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (valid_until: string | null) =>
      api.put('/api/v1/vehicles/{vehicle_id}/expiries/{expiry_type}', { params: { vehicle_id: vehicleId, expiry_type: type }, body: { valid_until } }),
    onSuccess: (_v, valid_until) => onSaved(type, valid_until),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (save.isPending) return
    if (date === '' && !current?.valid_until) return setError('Choose a date.')
    if (date !== '' && (date < EARLIEST || date > LATEST)) return setError('Use a date between 2000 and 2099.')
    setError('')
    save.mutate(date === '' ? null : date)
  }
  return (
    <Dialog title={`${expiryLabel(type)} valid until`} onClose={() => !save.isPending && onClose()}>
      <form onSubmit={submit} noValidate>
        <Field
          label="Valid until"
          hint={current?.valid_until ? 'Leave empty to clear the date. The old date stays in the history.' : 'The date the document stops being valid.'}
          error={error}
        >
          {(p) => <input {...p} data-autofocus type="date" min={EARLIEST} max={LATEST} value={date} onChange={(e) => setDate(e.target.value)} />}
        </Field>
        {save.isError && (
          <div role="alert" className="notice notice-error">
            {errorText(save.error)}
          </div>
        )}
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {save.isPending ? 'Saving...' : date === '' ? 'Clear date' : 'Save date'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  )
}
