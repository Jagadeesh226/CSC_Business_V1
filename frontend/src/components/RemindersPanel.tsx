import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatDate, formatDateTime } from '../lib/format'
import type { ReminderRead } from '../lib/types'
import { daysText, errorText, expiryLabel, reminderStatusLabel } from '../lib/vehicles'
import { Dialog } from './Dialog'
import { Field } from './Field'
import { Pagination } from './Pagination'
import { ReasonDialog } from './ReasonDialog'
import { SuggestBox } from './SuggestBox'
import { DISMISS_REASONS, reminderDoneSuggestions } from '../lib/suggestions'
import { Empty, ErrorNotice, Loading } from './Status'
import { WhatsAppLink } from './WhatsAppLink'
import { ClickableRow } from './ClickableRow'
import { TableWrap } from './TableWrap'
import { ReminderStage } from './ReminderStage'

const isOpen = (r: ReminderRead) => r.status === 'pending' || r.status === 'ready_to_send'

/**
 * Reminders (the assigned employee is told when 20, 10 and 5 days are left).
 * "Done" means the customer was contacted; opening WhatsApp does not do that.
 * Filters and the page come from the caller (the address bar on the Reminders page).
 */
export function RemindersPanel({
  vehicleId,
  status,
  expiryType,
  page,
  onPage,
}: {
  vehicleId?: number
  status: string
  expiryType?: string
  page: number
  onPage: (page: number) => void
}) {
  const qc = useQueryClient()
  const [acting, setActing] = useState<{ kind: 'done' | 'dismiss'; reminder: ReminderRead } | null>(null)
  const [notice, setNotice] = useState('')
  const noticeRef = useRef<HTMLDivElement>(null)

  const query = {
    page,
    page_size: 20,
    status: status === 'all' ? undefined : (status as ReminderRead['status']),
    vehicle_id: vehicleId,
    expiry_type: (expiryType || undefined) as 'insurance' | undefined,
  }
  const list = useQuery({
    queryKey: ['reminders', query],
    queryFn: () => api.get('/api/v1/reminders', { query }),
    placeholderData: keepPreviousData,
  })

  // The button that was pressed is gone once the reminder closes: move focus to the confirmation.
  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  const finished = (text: string) => {
    setActing(null)
    setNotice(text)
    void qc.invalidateQueries({ queryKey: ['reminders'] })
    void qc.invalidateQueries({ queryKey: ['work-queue'] })
    void qc.invalidateQueries({ queryKey: ['notifications'] })
  }
  const done = useMutation({
    mutationFn: ({ r, note }: { r: ReminderRead; note: string }) =>
      api.post('/api/v1/reminders/{reminder_id}/done', { params: { reminder_id: r.id }, body: { note: note.trim() || null } }),
    onSuccess: (_d, { r }) => finished(`${expiryLabel(r.expiry_type)} reminder for ${r.vehicle.registration_number} marked done.`),
  })
  const dismiss = useMutation({
    mutationFn: ({ r, reason }: { r: ReminderRead; reason: string }) =>
      api.post('/api/v1/reminders/{reminder_id}/dismiss', { params: { reminder_id: r.id }, body: { reason } }),
    onSuccess: (_d, { r }) => finished(`${expiryLabel(r.expiry_type)} reminder for ${r.vehicle.registration_number} dismissed.`),
  })

  const items = list.data?.items ?? []
  return (
    <div>
      {notice && (
        <div ref={noticeRef} tabIndex={-1} role="status" className="notice">
          {notice}
        </div>
      )}
      {list.isPending && <Loading label="Loading reminders..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && items.length === 0 && <Empty>No reminders match.</Empty>}
      {items.length > 0 && (
        <TableWrap>
          <table>
            <caption className="visually-hidden">Reminders, soonest first</caption>
            <thead>
              <tr>
                {vehicleId === undefined && <th scope="col">Vehicle</th>}
                {vehicleId === undefined && <th scope="col">Customer</th>}
                <th scope="col">Document</th>
                <th scope="col">Valid until</th>
                <th scope="col">Status</th>
                <th scope="col">WhatsApp</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <ClickableRow key={r.id} to={vehicleId === undefined ? `/vehicles/${r.vehicle.id}` : undefined}>
                  {vehicleId === undefined && (
                    <td>
                      <Link to={`/vehicles/${r.vehicle.id}`}>{r.vehicle.registration_number}</Link>
                    </td>
                  )}
                  {vehicleId === undefined && (
                    <td>
                      <Link to={`/customers/${r.vehicle.customer_id}`}>{r.vehicle.customer_name}</Link>
                    </td>
                  )}
                  <td>
                    {expiryLabel(r.expiry_type)} <ReminderStage stage={r.stage} />
                  </td>
                  <td>
                    <span className="date">{formatDate(r.valid_until)}</span> <span className="hint">({daysText(r.days_left)})</span>
                  </td>
                  <td>
                    <span className="status-text">{reminderStatusLabel(r.status)}</span>
                    {r.closed_at && (
                      <span className="hint">
                        {' '}
                        {r.closed_by ? `by ${r.closed_by.name}, ` : ''}
                        {formatDateTime(r.closed_at)}
                        {r.close_reason ? `: ${r.close_reason}` : ''}
                      </span>
                    )}
                  </td>
                  <td>
                    <WhatsAppLink link={r.whatsapp_link} regNo={r.vehicle.registration_number} closed={!isOpen(r)} />
                  </td>
                  <td>
                    {isOpen(r) ? (
                      <>
                        <button type="button" className="btn" onClick={() => setActing({ kind: 'done', reminder: r })}>
                          Done<span className="visually-hidden">: {expiryLabel(r.expiry_type)} for {r.vehicle.registration_number}</span>
                        </button>{' '}
                        <button type="button" className="btn" onClick={() => setActing({ kind: 'dismiss', reminder: r })}>
                          Dismiss<span className="visually-hidden">: {expiryLabel(r.expiry_type)} for {r.vehicle.registration_number}</span>
                        </button>
                      </>
                    ) : (
                      '-'
                    )}
                  </td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {list.data && <Pagination page={list.data.page} totalPages={list.data.total_pages} total={list.data.total} onPage={onPage} label="Reminder pages" />}

      {acting?.kind === 'done' && (
        <DoneDialog
          reminder={acting.reminder}
          pending={done.isPending}
          error={done.error}
          onSubmit={(note) => done.mutate({ r: acting.reminder, note })}
          onClose={() => {
            done.reset()
            setActing(null)
          }}
        />
      )}
      {acting?.kind === 'dismiss' && (
        <ReasonDialog
          title={`Dismiss ${expiryLabel(acting.reminder.expiry_type)} reminder`}
          intro={
            <p style={{ margin: 0 }}>
              Dismiss the reminder for {acting.reminder.vehicle.registration_number} without contacting the customer. The reason is kept.
            </p>
          }
          reasonLabel="Reason"
          suggestions={DISMISS_REASONS}
          submitLabel="Dismiss reminder"
          pendingLabel="Dismissing..."
          pending={dismiss.isPending}
          error={dismiss.error}
          onSubmit={(reason) => dismiss.mutate({ r: acting.reminder, reason })}
          onClose={() => {
            dismiss.reset()
            setActing(null)
          }}
        />
      )}
    </div>
  )
}

function DoneDialog({
  reminder,
  pending,
  error,
  onSubmit,
  onClose,
}: {
  reminder: ReminderRead
  pending: boolean
  error: unknown
  onSubmit: (note: string) => void
  onClose: () => void
}) {
  const [note, setNote] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!pending) onSubmit(note)
  }
  return (
    <Dialog title={`Mark ${expiryLabel(reminder.expiry_type)} reminder done`} onClose={onClose} busy={pending}>
      <form onSubmit={submit} noValidate>
        <p>Mark this done only after you have contacted the customer for {reminder.vehicle.registration_number}. Opening WhatsApp does not do this.</p>
        <Field label="Note (optional)">
          {(p) => (
            <SuggestBox inputId={p.id} options={reminderDoneSuggestions(expiryLabel(reminder.expiry_type))} value={note} onPick={setNote} maxLength={1000}>
              <textarea {...p} data-autofocus rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
            </SuggestBox>
          )}
        </Field>
        {error != null && (
          <div role="alert" className="notice notice-error">
            {errorText(error)}
          </div>
        )}
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? 'Saving...' : 'Mark done'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={pending}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  )
}
