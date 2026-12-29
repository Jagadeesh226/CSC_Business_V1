import { useEffect, useRef, useState, type FormEvent } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api, getFile, type PostBody } from '../lib/api'
import { formatDateTime } from '../lib/format'
import type { ExportRead, VehicleCategory } from '../lib/types'
import { CATEGORIES, categoryLabel, errorText, toMillis, useNow } from '../lib/vehicles'
import { Field } from './Field'
import { Pagination } from './Pagination'
import { Empty, ErrorNotice, Loading } from './Status'
import { TableWrap } from './TableWrap'
import { MoreFilters } from './MoreFilters'
import { Help } from './Help'

/** How often exports that are still being made are checked. */
export const EXPORT_POLL_MS = 5_000

type ExportBody = PostBody<'/api/v1/exports'>

const STATUS_LABELS: Record<ExportRead['status'], string> = {
  queued: 'Being made',
  completed: 'Ready',
  failed: 'Failed',
  expired: 'Expired',
}
const KIND_LABELS: Record<ExportRead['kind'], string> = { vehicles: 'Vehicles', jobs: 'Jobs' }

const JOB_STATUSES = [
  ['pending', 'Pending'],
  ['completed', 'Completed'],
  ['cancelled', 'Cancelled'],
] as const
const READINESS = [
  ['missing_documents', 'Missing documents'],
  ['needs_review', 'Needs review'],
  ['processing', 'Being read'],
  ['ready_to_submit', 'All documents ready'],
] as const
const DUE = [
  ['overdue', 'Overdue'],
  ['today', 'Due today'],
] as const
const PAYMENT = [
  ['due', 'Balance due'],
  ['paid', 'Paid'],
  ['overpaid', 'Overpaid'],
] as const

/** Every department, switched-off ones last: their old jobs can still be exported. */
function useDepartments(enabled: boolean) {
  return useQuery({
    queryKey: ['service-categories', 'every'],
    queryFn: async () => {
      const all = await api.get('/api/v1/service-categories')
      return [...all.filter((d) => d.is_active), ...all.filter((d) => !d.is_active)]
    },
    enabled,
  })
}

/** What an export was limited to, in words (a vehicle category or a department); nothing when it has everything. */
function limitOf(e: ExportRead, departments: { id: number; name: string }[] | undefined): string {
  const { category, category_id } = e.filters
  if (typeof category === 'string') return categoryLabel(category)
  if (typeof category_id === 'number') return departments?.find((d) => d.id === category_id)?.name ?? 'One department'
  return ''
}

/** Has the file's day passed (the server also checks; this only hides a button that cannot work)? */
const pastExpiry = (e: ExportRead, now: number) => e.expires_at !== null && toMillis(e.expires_at) <= now

/** Exports are built in the background; this person's own list and a form to ask for one. */
export function ExportsSection() {
  const qc = useQueryClient()
  const [page, setPage] = useState(1)
  const [notice, setNotice] = useState('')
  const noticeRef = useRef<HTMLDivElement>(null)
  const now = useNow(30_000) // a file whose day passes while the page is open stops offering Download

  const list = useQuery({
    queryKey: ['exports', page],
    queryFn: () => api.get('/api/v1/exports', { query: { page, page_size: 10 } }),
    placeholderData: keepPreviousData,
    // Only while something is still being made; paused while the tab is hidden.
    refetchInterval: (q) => (q.state.data?.items.some((e) => e.status === 'queued') ? EXPORT_POLL_MS : false),
    refetchIntervalInBackground: false,
  })

  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  const requested = (e: ExportRead) => {
    setPage(1)
    setNotice(`Your ${KIND_LABELS[e.kind].toLowerCase()} export is being made. You will get a notification when it is ready.`)
    void qc.invalidateQueries({ queryKey: ['exports'] })
    void qc.invalidateQueries({ queryKey: ['notifications'] })
  }

  const items = list.data?.items ?? []
  const departments = useDepartments(items.some((e) => typeof e.filters.category_id === 'number'))
  return (
    <section className="section card" aria-labelledby="exports-heading">
      <div className="title-help">
        <h2 id="exports-heading">Request an export</h2>
        <Help label="About exports">
          <p>
            An Excel file is built in the background with what you may see. Limits: 3 exports waiting at a
            time, 20 a day, 50,000 rows each. You are notified when it is ready; the file is kept for 24 hours, then deleted. Only you can download it.
          </p>
        </Help>
      </div>
      <RequestForm onRequested={requested} />
      {notice && (
        <div ref={noticeRef} tabIndex={-1} role="status" className="notice">
          {notice}
        </div>
      )}

      <h3>Your exports</h3>
      {list.isPending && <Loading label="Loading exports..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && items.length === 0 && <Empty>You have not asked for any exports yet.</Empty>}
      {items.length > 0 && (
        <TableWrap>
          <table>
            <caption className="visually-hidden">Your exports, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Export</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Rows
                </th>
                <th scope="col">Asked</th>
                <th scope="col">Available until</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <ExportRow key={e.id} item={e} limit={limitOf(e, departments.data)} now={now} onRequested={requested} />
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {list.data && <Pagination page={list.data.page} totalPages={list.data.total_pages} total={list.data.total} onPage={setPage} label="Export pages" />}
    </section>
  )
}

function RequestForm({ onRequested }: { onRequested: (e: ExportRead) => void }) {
  const [kind, setKind] = useState<'vehicles' | 'jobs'>('vehicles')
  const [category, setCategory] = useState('')
  const [days, setDays] = useState('')
  const [inactive, setInactive] = useState(false)
  const [whatsapp, setWhatsapp] = useState(false)
  const [department, setDepartment] = useState('')
  const [status, setStatus] = useState('')
  const [readiness, setReadiness] = useState('')
  const [due, setDue] = useState('')
  const [payment, setPayment] = useState('')
  const [unassigned, setUnassigned] = useState(false)
  const [followUpDue, setFollowUpDue] = useState(false)
  const [touched, setTouched] = useState(false)
  // Phones fold the options away behind a button that counts the ones in use.
  const optionCount = (
    kind === 'vehicles' ? [category, days.trim(), inactive, whatsapp] : [department, status, readiness, due, payment, unassigned, followUpDue]
  ).filter(Boolean).length
  const clearOptions = () => {
    setCategory('')
    setDays('')
    setInactive(false)
    setWhatsapp(false)
    setDepartment('')
    setStatus('')
    setReadiness('')
    setDue('')
    setPayment('')
    setUnassigned(false)
    setFollowUpDue(false)
  }

  const departments = useDepartments(kind === 'jobs')

  const daysNumber = days.trim() === '' ? null : Number(days)
  const daysError =
    daysNumber !== null && (!Number.isInteger(daysNumber) || daysNumber < 0 || daysNumber > 366) ? 'Enter a whole number of days from 0 to 366.' : undefined

  const request = useMutation({
    mutationFn: (body: ExportBody) => api.post('/api/v1/exports', { body }),
    onSuccess: onRequested,
  })

  const submit = (ev: FormEvent) => {
    ev.preventDefault()
    setTouched(true)
    if (request.isPending) return
    if (kind === 'vehicles') {
      if (daysError) {
        // Show the field (phones fold it away) and put the cursor in it.
        const form = ev.currentTarget as HTMLFormElement
        window.setTimeout(() => form.querySelector<HTMLInputElement>('input[type="number"]')?.focus(), 0)
        return
      }
      request.mutate({
        kind: 'vehicles',
        category: (category || null) as VehicleCategory | null,
        due_within_days: daysNumber,
        include_inactive: inactive,
        include_whatsapp: whatsapp,
      })
    } else {
      request.mutate({
        kind: 'jobs',
        category_id: department ? Number(department) : null,
        status: (status || null) as (typeof JOB_STATUSES)[number][0] | null,
        readiness: (readiness || null) as (typeof READINESS)[number][0] | null,
        due: (due || null) as (typeof DUE)[number][0] | null,
        payment: (payment || null) as (typeof PAYMENT)[number][0] | null,
        unassigned,
        follow_up_due: followUpDue,
      })
    }
  }

  const select = (label: string, value: string, set: (v: string) => void, options: readonly (readonly [string, string])[], error?: string) => (
    <Field label={label} error={error}>
      {(p) => (
        <select {...p} value={value} onChange={(e) => set(e.target.value)}>
          <option value="">Any</option>
          {options.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      )}
    </Field>
  )

  return (
    <form onSubmit={submit} noValidate aria-label="Request an export" className="filters">
      <Field label="Export">
        {(p) => (
          <select {...p} value={kind} onChange={(e) => setKind(e.target.value as 'vehicles' | 'jobs')}>
            <option value="vehicles">Vehicles</option>
            <option value="jobs">Jobs</option>
          </select>
        )}
      </Field>
      <MoreFilters
        label="Options"
        activeCount={optionCount}
        onClear={optionCount > 0 ? clearOptions : undefined}
        error={kind === 'vehicles' && touched ? daysError : undefined}
        clearOnWideScreens={false}
      >
      {kind === 'vehicles' ? (
        <>
          {select('Category', category, setCategory, CATEGORIES)}
          <Field label="Valid dates within (days)" hint="Leave empty for any date." error={touched ? daysError : undefined}>
            {(p) => <input {...p} type="number" inputMode="numeric" min={0} max={366} value={days} onChange={(e) => setDays(e.target.value)} />}
          </Field>
          <div className="field">
            <label className="check">
              <input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />
              Include inactive vehicles
            </label>
            <label className="check">
              <input type="checkbox" checked={whatsapp} onChange={(e) => setWhatsapp(e.target.checked)} />
              Include the WhatsApp link column
            </label>
            <span className="hint">Links include the customer&apos;s full mobile number. Share carefully.</span>
          </div>
        </>
      ) : (
        <>
          {select(
            'Department',
            department,
            setDepartment,
            (departments.data ?? []).map((d) => [String(d.id), d.is_active ? d.name : `${d.name} (inactive)`]),
            departments.isError ? 'The departments could not be loaded. Refresh the page.' : undefined,
          )}
          {select('Status', status, setStatus, JOB_STATUSES)}
          {select('Documents', readiness, setReadiness, READINESS)}
          {select('Due', due, setDue, DUE)}
          {select('Payment', payment, setPayment, PAYMENT)}
          <div className="field">
            <label className="check">
              <input type="checkbox" checked={unassigned} onChange={(e) => setUnassigned(e.target.checked)} />
              Only jobs nobody is assigned to
            </label>
          </div>
          <div className="field">
            <label className="check">
              <input type="checkbox" checked={followUpDue} onChange={(e) => setFollowUpDue(e.target.checked)} />
              Only jobs with a follow-up due
            </label>
          </div>
        </>
      )}
      </MoreFilters>
      <div className="field">
        <button type="submit" className="btn btn-primary" disabled={request.isPending}>
          {request.isPending ? 'Asking...' : 'Request export'}
        </button>
      </div>
      {request.isError && (
        <div role="alert" className="notice notice-error" style={{ flexBasis: '100%' }}>
          {errorText(request.error)}
        </div>
      )}
    </form>
  )
}

const FALLBACK_NAME = (e: ExportRead) => `${e.kind}.xlsx`

function ExportRow({ item: e, limit, now, onRequested }: { item: ExportRead; limit: string; now: number; onRequested: (e: ExportRead) => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [gone, setGone] = useState(false) // the server said 410
  const [problem, setProblem] = useState('')
  const running = useRef(false)

  const again = useMutation({
    mutationFn: () =>
      api.post('/api/v1/exports', {
        // Never re-send the WhatsApp column (full mobile numbers) unasked: the person ticks it again in the form if wanted.
        body: { kind: e.kind, ...e.filters, ...(e.kind === 'vehicles' ? { include_whatsapp: false } : {}) } as ExportBody,
      }),
    onSuccess: onRequested,
  })

  const download = async () => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setMessage('')
    setProblem('')
    try {
      const { blob, filename } = await getFile('/api/v1/exports/{export_id}/file', { params: { export_id: e.id } })
      const name = filename ?? e.filename ?? FALLBACK_NAME(e)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 0)
      setMessage(`${name} was downloaded. The download is recorded in the audit log.`)
      void qc.invalidateQueries({ queryKey: ['exports'] })
      void qc.invalidateQueries({ queryKey: ['notifications'] })
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) setGone(true)
      setProblem(errorText(err))
      void qc.invalidateQueries({ queryKey: ['exports'] })
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const expired = e.status === 'expired' || (e.status === 'completed' && pastExpiry(e, now))
  const ready = e.status === 'completed' && !expired && !gone
  const label = `${KIND_LABELS[e.kind]} export${limit && ` (${limit})`} from ${formatDateTime(e.created_at)}`
  return (
    <tr id={`export-${e.id}`}>
      <th scope="row">
        {KIND_LABELS[e.kind]}
        {limit && <span className="hint"> {limit}</span>}
      </th>
      <td>
        <span className="status-text">{expired ? STATUS_LABELS.expired : STATUS_LABELS[e.status]}</span>
        {e.status === 'queued' && <span className="hint"> (this page updates by itself)</span>}
        {e.status === 'failed' && <span className="hint"> {e.failure_reason ?? 'It could not be made. Ask for a new one.'}</span>}
        {expired && <span className="hint"> The file has been deleted. Ask for a new export.</span>}
        {ready && e.download_count > 0 && <span className="hint"> Downloaded {e.download_count} {e.download_count === 1 ? 'time' : 'times'}.</span>}
        {message && (
          <p role="status" className="hint" style={{ margin: 0 }}>
            {message}
          </p>
        )}
        {problem && (
          <p role="alert" className="notice notice-error" style={{ margin: '4px 0 0' }}>
            {problem}
          </p>
        )}
        {again.isError && (
          <p role="alert" className="notice notice-error" style={{ margin: '4px 0 0' }}>
            {errorText(again.error)}
          </p>
        )}
      </td>
      <td className="num">{e.row_count ?? '-'}</td>
      <td>{formatDateTime(e.created_at)}</td>
      <td>{e.expires_at ? formatDateTime(e.expires_at) : '-'}</td>
      <td>
        {ready && (
          <button type="button" className="btn" disabled={busy} onClick={() => void download()}>
            {busy ? 'Preparing...' : 'Download'}
            <span className="visually-hidden">: {label}</span>
          </button>
        )}
        {(gone || expired || e.status === 'failed') && e.filters.include_whatsapp === true && (
          <p className="hint" style={{ margin: '0 0 4px' }}>
            Asking again leaves out the WhatsApp link column. Use the form above to include it.
          </p>
        )}
        {(gone || expired || e.status === 'failed') && (
          <button type="button" className="btn" disabled={again.isPending} onClick={() => again.mutate()}>
            {again.isPending ? 'Asking...' : 'Request again'}
            <span className="visually-hidden">: {label}</span>
          </button>
        )}
        {e.status === 'queued' && '-'}
      </td>
    </tr>
  )
}
