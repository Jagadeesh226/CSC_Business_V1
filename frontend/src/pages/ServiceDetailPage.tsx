import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { positiveId } from '../lib/admin'
import { formatMoney } from '../lib/format'
import { typesOf } from '../lib/serviceTypes'
import type { Requirement } from '../lib/types'
import { Logo } from '../components/Logo'
import { RequirementDialog, ServiceDialog } from '../components/CatalogueDialogs'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { StatusBadge } from '../components/StatusBadge'
import { activeTone } from '../lib/statusTone'
import { NotFoundPage } from './NotFoundPage'
import { TableWrap } from '../components/TableWrap'

type Acting = { kind: 'add' | 'edit-service' | 'deactivate-service' } | { kind: 'edit' | 'deactivate'; requirement: Requirement }

export function ServiceDetailPage() {
  const { id } = useParams()
  const serviceId = positiveId(id ?? null)
  const qc = useQueryClient()
  const [acting, setActing] = useState<Acting | null>(null)
  const [notice, setNoticeText] = useState('')
  const [noticeIsError, setNoticeIsError] = useState(false)
  const setNotice = (text: string, isError = false) => {
    setNoticeText(text)
    setNoticeIsError(isError)
  }
  const noticeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  const service = useQuery({
    queryKey: ['service', serviceId, 'admin'],
    queryFn: () => api.get('/api/v1/services/{service_id}', { params: { service_id: serviceId ?? 0 } }),
    enabled: serviceId !== undefined,
    retry: false,
  })
  const requirements = useQuery({
    queryKey: ['service', serviceId, 'requirements', 'admin'],
    queryFn: () => api.get('/api/v1/services/{service_id}/document-requirements', { params: { service_id: serviceId ?? 0 } }),
    enabled: serviceId !== undefined,
  })
  const docTypes = useQuery({ queryKey: ['document-types', 'admin'], queryFn: () => api.get('/api/v1/document-types') })
  const categories = useQuery({ queryKey: ['service-categories', 'admin'], queryFn: () => api.get('/api/v1/service-categories') })

  const finished = (text: string) => {
    setActing(null)
    setNotice(text)
    void qc.invalidateQueries({ queryKey: ['service', serviceId] })
    void qc.invalidateQueries({ queryKey: ['services'] })
  }
  const setServiceActive = useMutation({
    mutationFn: (to: boolean) => api.patch('/api/v1/services/{service_id}', { params: { service_id: serviceId ?? 0 }, body: { is_active: to } }),
    onSuccess: (svc, to) => finished(to ? `${svc.name} is active again.` : `${svc.name} is deactivated. Existing jobs are not changed.`),
    // Activating has no dialog, so its refusal is shown on the page as an alert.
    onError: (err, to) => {
      if (to) setNotice(err instanceof Error ? err.message : 'Something went wrong. Please try again.', true)
    },
  })
  const setActive = useMutation({
    mutationFn: ({ r, to }: { r: Requirement; to: boolean }) =>
      api.patch('/api/v1/services/{service_id}/document-requirements/{requirement_id}', {
        params: { service_id: serviceId ?? 0, requirement_id: r.id },
        body: { is_active: to },
      }),
    onSuccess: (_d, { r, to }) => finished(to ? `${r.document_type.name} is needed again for this service.` : `${r.document_type.name} is no longer needed for this service.`),
    // Activating has no dialog, so its refusal is shown on the page as an alert. A refused
    // deactivation is shown inside its dialog.
    onError: (err, { to }) => {
      if (to) setNotice(err instanceof Error ? err.message : 'Something went wrong. Please try again.', true)
    },
  })
  const closeDialog = () => {
    setActing(null)
    setActive.reset()
    setServiceActive.reset()
  }

  if (serviceId === undefined) return <NotFoundPage />
  if (service.isPending) return <Loading label="Loading service..." />
  if (service.error instanceof ApiError && service.error.status === 404) return <NotFoundPage />
  if (service.isError) return <ErrorNotice error={service.error} onRetry={() => void service.refetch()} />
  const s = service.data
  const items = requirements.data ?? []
  const listedTypeIds = new Set(items.map((r) => r.document_type.id))
  const addable = (docTypes.data ?? []).filter((t) => t.is_active && !listedTypeIds.has(t.id))

  return (
    <div>
      <p>
        <Link to="/services">Back to services</Link>
      </p>
      <div className="page-head">
        <div className="dept-head" style={{ marginBottom: 0 }}>
          <Logo kind="service" id={s.id} version={s.logo_version} name={s.name} />
          <h1>{s.name}</h1>
        </div>
        <div className="actions" style={{ margin: 0 }}>
          <button type="button" className="btn" disabled={!categories.data} onClick={() => setActing({ kind: 'edit-service' })}>
            Edit service
          </button>
          {s.is_active ? (
            <button type="button" className="btn btn-danger" onClick={() => setActing({ kind: 'deactivate-service' })}>
              Deactivate service
            </button>
          ) : (
            <button type="button" className="btn" disabled={setServiceActive.isPending} onClick={() => setServiceActive.mutate(true)}>
              Activate service
            </button>
          )}
        </div>
      </div>
      <p>
        <StatusBadge tone={activeTone(s.is_active)}>{s.is_active ? 'Active' : 'Inactive'}</StatusBadge>
      </p>
      <p className="hint">
        {s.category.name} · code {s.code} · service fee: {s.fee_type === 'fixed' ? `${formatMoney(s.default_service_fee)} fixed amount (added to every job)` : 'varies per job'} ·{' '}
        {s.requires_vehicle ? 'needs a vehicle' : 'no vehicle needed'}
      </p>
      {s.description && <p className="notes">{s.description}</p>}
      {typesOf(s).length > 0 && (
        <p>
          <strong>Types:</strong>{' '}
          {typesOf(s)
            .map((t) => t.name)
            .join(', ')}
        </p>
      )}
      <div className="page-head">
        <h2 style={{ margin: 0 }}>Documents needed</h2>
        <button type="button" className="btn btn-primary" disabled={!requirements.data || !docTypes.data} onClick={() => setActing({ kind: 'add' })}>
          Add document
        </button>
      </div>
      <p className="hint">New jobs for this service get one checklist item for each active document listed here. Existing jobs keep their checklist.</p>
      {notice && (
        <div ref={noticeRef} tabIndex={-1} role={noticeIsError ? 'alert' : 'status'} className={noticeIsError ? 'notice notice-error' : 'notice'}>
          {notice}
        </div>
      )}
      {requirements.isPending && <Loading label="Loading documents..." />}
      {requirements.isError && <ErrorNotice error={requirements.error} onRetry={() => void requirements.refetch()} />}
      {requirements.data && items.length === 0 && <Empty>No documents are needed for this service yet.</Empty>}
      {items.length > 0 && (
        <TableWrap>
          <table>
            <caption className="visually-hidden">Documents needed for {s.name}</caption>
            <thead>
              <tr>
                <th scope="col">Document</th>
                <th scope="col">Required</th>
                <th scope="col">Several files</th>
                <th scope="col">Order</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.document_type.name}
                    {r.description && <span className="hint"> {r.description}</span>}
                  </td>
                  <td>{r.is_required ? 'Required' : 'Optional'}</td>
                  <td>{r.allow_multiple ? 'Yes' : 'No'}</td>
                  <td>{r.sort_order}</td>
                  <td>
                    <StatusBadge tone={activeTone(r.is_active)}>{r.is_active ? 'Active' : 'Inactive'}</StatusBadge>
                  </td>
                  <td>
                    <button type="button" className="btn btn-quiet" onClick={() => setActing({ kind: 'edit', requirement: r })}>
                      Edit<span className="visually-hidden">: {r.document_type.name}</span>
                    </button>{' '}
                    {r.is_active ? (
                      <button type="button" className="btn btn-quiet btn-danger" onClick={() => setActing({ kind: 'deactivate', requirement: r })}>
                        Deactivate<span className="visually-hidden">: {r.document_type.name}</span>
                      </button>
                    ) : (
                      <button type="button" className="btn btn-quiet" disabled={setActive.isPending} onClick={() => setActive.mutate({ r, to: true })}>
                        Activate<span className="visually-hidden">: {r.document_type.name}</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}

      {acting?.kind === 'edit-service' && categories.data && (
        <ServiceDialog service={s} categories={categories.data} onClose={closeDialog} onSaved={(svc) => finished(`${svc.name} was updated.`)} />
      )}
      {acting?.kind === 'deactivate-service' && (
        <ConfirmDialog
          title={`Deactivate ${s.name}?`}
          confirmLabel="Deactivate"
          pendingLabel="Deactivating..."
          danger
          pending={setServiceActive.isPending}
          error={setServiceActive.error}
          onConfirm={() => setServiceActive.mutate(false)}
          onClose={closeDialog}
        >
          <p style={{ margin: 0 }}>This service will no longer be offered when creating new jobs. Existing jobs are not changed. You can activate it again later.</p>
        </ConfirmDialog>
      )}
      {acting?.kind === 'add' && (
        <RequirementDialog
          serviceId={s.id}
          documentTypes={addable}
          onClose={closeDialog}
          onSaved={(r) => finished(`${r.document_type.name} was added to ${s.name}.`)}
        />
      )}
      {acting?.kind === 'edit' && (
        <RequirementDialog
          serviceId={s.id}
          requirement={acting.requirement}
          documentTypes={[]}
          onClose={closeDialog}
          onSaved={(r) => finished(`${r.document_type.name} was updated.`)}
        />
      )}
      {acting?.kind === 'deactivate' && (
        <ConfirmDialog
          title={`Stop needing ${acting.requirement.document_type.name}?`}
          confirmLabel="Deactivate"
          pendingLabel="Deactivating..."
          danger
          pending={setActive.isPending}
          error={setActive.error}
          onConfirm={() => setActive.mutate({ r: acting.requirement, to: false })}
          onClose={closeDialog}
        >
          <p style={{ margin: 0 }}>New jobs for {s.name} will not ask for this document. Existing jobs keep their checklist. You can activate it again later.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
