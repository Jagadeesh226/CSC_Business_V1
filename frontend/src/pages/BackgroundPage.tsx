import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type GetQuery } from '../lib/api'
import { TASK_STATUSES, TASK_TYPES, pageParam, canRetryTask, overviewPoll, taskStatusLabel, taskTypeLabel, workerStateLabel } from '../lib/admin'
import { formatDate, formatDateTime } from '../lib/format'
import { useUrlFilters, useVisiblePolling } from '../lib/hooks'
import type { TaskRead } from '../lib/types'
import { Dialog } from '../components/Dialog'
import { Field } from '../components/Field'
import { JsonDetails } from '../components/JsonDetails'
import { Pagination } from '../components/Pagination'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { TableWrap } from '../components/TableWrap'
import { MoreFilters } from '../components/MoreFilters'
import { countActive } from '../lib/filters'

type TaskQuery = NonNullable<GetQuery<'/api/v1/tasks'>>
const PAGE_SIZE = 20

export function BackgroundPage() {
  const qc = useQueryClient()
  const { params, update, setParams } = useUrlFilters()
  const status = TASK_STATUSES.some(([v]) => v === params.get('status')) ? (params.get('status') as string) : ''
  const type = TASK_TYPES.some(([v]) => v === params.get('type')) ? (params.get('type') as string) : ''
  const page = pageParam(params.get('page'))
  const [openTask, setOpenTask] = useState<number | null>(null)
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null)
  const noticeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  const overview = useQuery({ queryKey: ['tasks', 'overview'], queryFn: () => api.get('/api/v1/tasks/overview') })
  const query: TaskQuery = { page, page_size: PAGE_SIZE, status: (status || undefined) as TaskQuery['status'], task_type: (type || undefined) as TaskQuery['task_type'] }
  const tasks = useQuery({
    queryKey: ['tasks', 'list', query],
    queryFn: () => api.get('/api/v1/tasks', { query }),
    placeholderData: keepPreviousData,
  })
  // Refresh while the page is on screen, and only then.
  useVisiblePolling(() => {
    void overview.refetch()
    void tasks.refetch()
  }, overviewPoll.ms)

  const retry = useMutation({
    mutationFn: (task: TaskRead) => api.post('/api/v1/tasks/{task_id}/retry', { params: { task_id: task.id } }),
    onSuccess: (task) => {
      setNotice({ text: `Task ${task.id} is back in the queue.`, error: false })
      void qc.invalidateQueries({ queryKey: ['tasks'] })
    },
    onError: (err, task) => setNotice({ text: `Task ${task.id} was not retried: ${err instanceof Error ? err.message : 'Something went wrong.'}`, error: true }),
  })

  const o = overview.data
  const items = tasks.data?.items ?? []
  const filtered = status !== '' || type !== ''
  return (
    <div>
      <div className="page-head">
        <h1>Background work</h1>
        <button type="button" className="btn" onClick={() => { void overview.refetch(); void tasks.refetch() }}>
          Refresh
        </button>
      </div>

      <section className="section" aria-labelledby="bg-health">
        <h2 id="bg-health">Health</h2>
        {overview.isPending && <Loading label="Checking background work..." />}
        {overview.isError && <ErrorNotice error={overview.error} onRetry={() => void overview.refetch()} />}
        {o && (
          <>
            <p role="status" className={o.healthy ? 'notice' : 'notice notice-error'}>
              {o.healthy ? 'Background work is healthy.' : 'Background work needs attention.'}{' '}
              <span className="hint">Checked <span className="date">{formatDateTime(o.checked_at)}</span>. Refreshes by itself while this page is open.</span>
            </p>
            {o.problems.length > 0 && (
              <ul className="notice notice-error plain-list" aria-label="Problems">
                {o.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            {o.warnings.length > 0 && (
              <ul className="notice notice-warning plain-list" aria-label="Warnings">
                {o.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}

            <h3>Workers</h3>
            {o.workers.length === 0 ? (
              <Empty>No worker has reported yet.</Empty>
            ) : (
              <TableWrap>
                <table>
                  <caption className="visually-hidden">Workers</caption>
                  <thead>
                    <tr>
                      <th scope="col">Worker</th>
                      <th scope="col">State</th>
                      <th scope="col">Last seen</th>
                      <th scope="col">Last active</th>
                      <th scope="col">Tasks done</th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.workers.map((w) => (
                      <tr key={w.worker_name}>
                        <td>{w.worker_name}</td>
                        <td>
                          <span className="status-text">{workerStateLabel(w.state)}</span>
                        </td>
                        <td className="date">{formatDateTime(w.last_seen_at)}</td>
                        <td className="date">{formatDateTime(w.last_active_at)}</td>
                        <td>{w.tasks_done}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}

            <h3>Queue</h3>
            <TableWrap layout="scroll">
              <table>
                <caption className="visually-hidden">Queue by kind of work</caption>
                <thead>
                  <tr>
                    <th scope="col">Work</th>
                    <th scope="col">Waiting</th>
                    <th scope="col">Ready now</th>
                    <th scope="col">Running</th>
                    <th scope="col">Failed (24 h)</th>
                    <th scope="col">Done (24 h)</th>
                    <th scope="col">Oldest ready</th>
                  </tr>
                </thead>
                <tbody>
                  {o.queue.map((q) => (
                    <tr key={q.task_type}>
                      <td>{taskTypeLabel(q.task_type)}</td>
                      <td>{q.queued}</td>
                      <td>{q.due}</td>
                      <td>{q.running}</td>
                      <td>{q.failed_last_day}</td>
                      <td>{q.succeeded_last_day}</td>
                      <td>{q.oldest_due_seconds === null ? '-' : `${q.oldest_due_seconds} s`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>

            <h3>Daily jobs</h3>
            <TableWrap>
              <table>
                <caption className="visually-hidden">Daily jobs</caption>
                <thead>
                  <tr>
                    <th scope="col">Job</th>
                    <th scope="col">Ran today</th>
                    <th scope="col">Last business date</th>
                    <th scope="col">Last ran</th>
                  </tr>
                </thead>
                <tbody>
                  {o.daily_jobs.map((d) => (
                    <tr key={d.name}>
                      <td>{d.label}</td>
                      <td>{d.ran_today ? 'Yes' : 'No'}</td>
                      <td className="date">{formatDate(d.last_business_date)}</td>
                      <td className="date">{formatDateTime(d.last_ran_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </>
        )}
      </section>

      <section className="section" aria-labelledby="bg-tasks">
        <h2 id="bg-tasks">Tasks</h2>
        <form className="filters card section" aria-label="Filter tasks" onSubmit={(e) => e.preventDefault()}>
          <MoreFilters
            activeCount={countActive([status, type])}
            onClear={filtered ? () => setParams({}, { replace: true }) : undefined}
          >
          <Field label="Status">
            {(p) => (
              <select {...p} value={status} onChange={(e) => update({ status: e.target.value })}>
                <option value="">Any</option>
                {TASK_STATUSES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Kind of work">
            {(p) => (
              <select {...p} value={type} onChange={(e) => update({ type: e.target.value })}>
                <option value="">Any</option>
                {TASK_TYPES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            )}
          </Field>
          </MoreFilters>
        </form>

        {notice && (
          <div ref={noticeRef} tabIndex={-1} role={notice.error ? 'alert' : 'status'} className={notice.error ? 'notice notice-error' : 'notice'}>
            {notice.text}
          </div>
        )}
        {tasks.isPending && <Loading label="Loading tasks..." />}
        {tasks.isError && <ErrorNotice error={tasks.error} onRetry={() => void tasks.refetch()} />}
        {tasks.data && items.length === 0 && <Empty>{filtered ? 'No tasks match these filters.' : 'No background tasks yet.'}</Empty>}
        {items.length > 0 && (
          <TableWrap>
            <table>
              <caption className="visually-hidden">Background tasks, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Task</th>
                  <th scope="col">Kind of work</th>
                  <th scope="col">Status</th>
                  <th scope="col">Tries</th>
                  <th scope="col">Last error</th>
                  <th scope="col">Created</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((t) => (
                  <tr key={t.id}>
                    <td>{t.id}</td>
                    <td>{taskTypeLabel(t.task_type)}</td>
                    <td>
                      <span className="status-text">{taskStatusLabel(t.status)}</span>
                    </td>
                    <td>
                      {t.attempts} of {t.max_attempts}
                    </td>
                    <td className="task-error">{t.last_error ?? '-'}</td>
                    <td className="date">{formatDateTime(t.created_at)}</td>
                    <td>
                      <button type="button" className="btn" onClick={() => setOpenTask(t.id)}>
                        Details<span className="visually-hidden">: task {t.id}</span>
                      </button>{' '}
                      {canRetryTask(t) && (
                        <button type="button" className="btn" disabled={retry.isPending} onClick={() => retry.mutate(t)}>
                          Retry<span className="visually-hidden">: task {t.id}</span>
                        </button>
                      )}
                      {t.status === 'failed' && t.task_type === 'document_ocr' && typeof t.payload.document_id === 'number' && (
                        <Link to={`/documents/${t.payload.document_id}`}>
                          Open the document to retry <span className="visually-hidden">(task {t.id})</span>
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {tasks.data && (
          <Pagination page={tasks.data.page} totalPages={tasks.data.total_pages} total={tasks.data.total} onPage={(p) => update({ page: String(p) })} label="Task pages" />
        )}
      </section>

      {openTask !== null && <TaskDialog id={openTask} onClose={() => setOpenTask(null)} />}
    </div>
  )
}

function TaskDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const task = useQuery({ queryKey: ['tasks', 'one', id], queryFn: () => api.get('/api/v1/tasks/{task_id}', { params: { task_id: id } }) })
  const t = task.data
  return (
    <Dialog title={`Task ${id}`} onClose={onClose}>
      {task.isPending && <Loading label="Loading task..." />}
      {task.isError && <ErrorNotice error={task.error} onRetry={() => void task.refetch()} />}
      {t && (
        <dl className="json-details">
          <dt>Kind of work</dt>
          <dd>{taskTypeLabel(t.task_type)}</dd>
          <dt>Status</dt>
          <dd>
            {taskStatusLabel(t.status)} (try {t.attempts} of {t.max_attempts})
          </dd>
          <dt>Created</dt>
          <dd>{formatDateTime(t.created_at)}</dd>
          <dt>Finished</dt>
          <dd>{formatDateTime(t.finished_at)}</dd>
          {t.last_error && (
            <>
              <dt>Last error</dt>
              <dd>{t.last_error}</dd>
            </>
          )}
          <dt>Details</dt>
          <dd>
            <JsonDetails data={t.payload} />
          </dd>
          <dt>Result</dt>
          <dd>
            <JsonDetails data={t.result} />
          </dd>
        </dl>
      )}
      <div className="actions">
        <button type="button" className="btn" onClick={onClose} data-autofocus>
          Close
        </button>
      </div>
    </Dialog>
  )
}
