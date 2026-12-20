import { vehicleRoleLabel } from '../lib/vehicles'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { formatMoney } from '../lib/format'
import { useUrlFilters } from '../lib/hooks'
import type { Category, DocumentType, Service } from '../lib/types'
import { CategoryDialog, DocumentTypeDialog, ServiceDialog } from '../components/CatalogueDialogs'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Field } from '../components/Field'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { StatusBadge } from '../components/StatusBadge'
import { Tabs } from '../components/Tabs'
import { activeTone } from '../lib/statusTone'
import { ClickableRow } from '../components/ClickableRow'
import { TableWrap } from '../components/TableWrap'
import { MoreFilters } from '../components/MoreFilters'
import { countActive } from '../lib/filters'
import { Help } from '../components/Help'

type TabKey = 'services' | 'categories' | 'document-types'
const TABS: { key: TabKey; label: string }[] = [
  { key: 'services', label: 'Services' },
  { key: 'categories', label: 'Categories' },
  { key: 'document-types', label: 'Document types' },
]
type Acting =
  | { kind: 'category'; category?: Category }
  | { kind: 'service'; service?: Service }
  | { kind: 'doctype'; docType?: DocumentType }
  | { kind: 'deactivate-category'; category: Category }
  | { kind: 'deactivate-service'; service: Service }
  | { kind: 'deactivate-doctype'; docType: DocumentType }

const TAB_LABEL: Record<Category['tab'], string> = { departments: 'Departments', rto_vahan: 'RTO Vahan', rto_sarthi: 'RTO Sarthi', vehicle_insurance: 'Vehicle Insurance' }
const STATE: [string, string][] = [
  ['true', 'Active'],
  ['false', 'Inactive'],
]

export function ServicesPage() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { params, update } = useUrlFilters()
  const tab: TabKey = TABS.some((t) => t.key === params.get('tab')) ? (params.get('tab') as TabKey) : 'services'
  const active = STATE.some(([v]) => v === params.get('active')) ? (params.get('active') as string) : ''
  const categoryParam = /^\d{1,10}$/.test(params.get('category') ?? '') ? (params.get('category') as string) : ''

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

  const categories = useQuery({ queryKey: ['service-categories', 'admin'], queryFn: () => api.get('/api/v1/service-categories') })
  const services = useQuery({ queryKey: ['services', 'admin'], queryFn: () => api.get('/api/v1/services') })
  const docTypes = useQuery({ queryKey: ['document-types', 'admin'], queryFn: () => api.get('/api/v1/document-types') })

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['service-categories'] })
    void qc.invalidateQueries({ queryKey: ['services'] })
    void qc.invalidateQueries({ queryKey: ['service'] })
    void qc.invalidateQueries({ queryKey: ['document-types'] })
  }
  const finished = (text: string) => {
    setActing(null)
    setNotice(text)
    refresh()
  }
  const deactivate = useMutation<unknown, Error, Acting>({
    mutationFn: (a: Acting) => {
      if (a.kind === 'deactivate-category') return api.patch('/api/v1/service-categories/{category_id}', { params: { category_id: a.category.id }, body: { is_active: false } })
      if (a.kind === 'deactivate-service') return api.patch('/api/v1/services/{service_id}', { params: { service_id: a.service.id }, body: { is_active: false } })
      if (a.kind === 'deactivate-doctype') return api.patch('/api/v1/document-types/{type_id}', { params: { type_id: a.docType.id }, body: { is_active: false } })
      return Promise.reject(new Error('Nothing to deactivate'))
    },
    onSuccess: (_d, a) => {
      const name = a.kind === 'deactivate-category' ? a.category.name : a.kind === 'deactivate-service' ? a.service.name : a.kind === 'deactivate-doctype' ? a.docType.name : ''
      finished(`${name} is deactivated. Existing jobs are not changed.`)
    },
  })
  type Activating = { kind: 'category'; item: Category } | { kind: 'service'; item: Service } | { kind: 'doctype'; item: DocumentType }
  const activate = useMutation<unknown, Error, Activating>({
    mutationFn: (a) => {
      if (a.kind === 'category') return api.patch('/api/v1/service-categories/{category_id}', { params: { category_id: a.item.id }, body: { is_active: true } })
      if (a.kind === 'service') return api.patch('/api/v1/services/{service_id}', { params: { service_id: a.item.id }, body: { is_active: true } })
      return api.patch('/api/v1/document-types/{type_id}', { params: { type_id: a.item.id }, body: { is_active: true } })
    },
    onSuccess: (_d, a) => finished(`${a.item.name} is active again.`),
    // Activating has no dialog, so its refusal is shown on the page as an alert.
    onError: (err) => setNotice(err instanceof Error ? err.message : 'Something went wrong. Please try again.', true),
  })

  const closeDialog = () => {
    setActing(null)
    deactivate.reset()
  }
  const activeServicesIn = (categoryId: number) =>
    services.data ? services.data.filter((s) => s.category.id === categoryId && s.is_active).length : null
  const matches = (isActive: boolean) => !active || String(isActive) === active
  const list = (q: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown }) => (
    <>
      {q.isPending && <Loading label="Loading..." />}
      {q.isError && <ErrorNotice error={q.error} onRetry={() => void q.refetch()} />}
    </>
  )
  const stateFilter = (
    <form className="filters card section" aria-label="Filter" onSubmit={(e) => e.preventDefault()}>
      <MoreFilters
        activeCount={countActive([tab === 'services' && categoryParam, active])}
        onClear={categoryParam || active ? () => update({ category: '', active: '' }) : undefined}
        clearOnWideScreens={false}
      >
      {tab === 'services' && (
        <Field label="Category">
          {(p) => (
            <select {...p} value={categoryParam} onChange={(e) => update({ category: e.target.value })}>
              <option value="">All categories</option>
              {(categories.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <Field label="Status">
        {(p) => (
          <select {...p} value={active} onChange={(e) => update({ active: e.target.value })}>
            <option value="">Any</option>
            {STATE.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        )}
      </Field>
      </MoreFilters>
    </form>
  )

  const actionButtons = (isActive: boolean, label: string, onEdit: () => void, onDeactivate: () => void, onActivate: () => void) => (
    <>
      <button type="button" className="btn btn-quiet" onClick={onEdit}>
        Edit<span className="visually-hidden">: {label}</span>
      </button>{' '}
      {isActive ? (
        <button type="button" className="btn btn-quiet btn-danger" onClick={onDeactivate}>
          Deactivate<span className="visually-hidden">: {label}</span>
        </button>
      ) : (
        <button type="button" className="btn btn-quiet" disabled={activate.isPending} onClick={onActivate}>
          Activate<span className="visually-hidden">: {label}</span>
        </button>
      )}
    </>
  )

  const visibleServices = (services.data ?? []).filter((s) => matches(s.is_active) && (!categoryParam || String(s.category.id) === categoryParam))
  const visibleCategories = (categories.data ?? []).filter((c) => matches(c.is_active))
  const visibleTypes = (docTypes.data ?? []).filter((t) => matches(t.is_active))

  return (
    <div>
      <div className="page-head">
        <span className="title-help">
          <h1>Service catalogue</h1>
          <Help label="About changes">
            <p>Changes here apply to new jobs only. Existing jobs keep the checklist and fees they were created with. Nothing is deleted: deactivate what is no longer offered.</p>
          </Help>
        </span>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setActing(tab === 'services' ? { kind: 'service' } : tab === 'categories' ? { kind: 'category' } : { kind: 'doctype' })}
        >
          {tab === 'services' ? 'Add service' : tab === 'categories' ? 'Add category' : 'Add document type'}
        </button>
      </div>
      <Tabs label="Catalogue" tabs={TABS} active={tab} onSelect={(key) => update({ tab: key === 'services' ? '' : key, active: '', category: '' })} />
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="tabpanel">
        {stateFilter}
        {notice && (
          <div ref={noticeRef} tabIndex={-1} role={noticeIsError ? 'alert' : 'status'} className={noticeIsError ? 'notice notice-error' : 'notice'}>
            {notice}
          </div>
        )}

        {tab === 'services' && (
          <>
            {list(services)}
            {services.data && visibleServices.length === 0 && (
              <Empty>{services.data.length === 0 ? 'No services yet. Use "Add service" to add the first one.' : 'No services match these filters.'}</Empty>
            )}
            {visibleServices.length > 0 && (
              <TableWrap>
                <table>
                  <caption className="visually-hidden">Services</caption>
                  <thead>
                    <tr>
                      <th scope="col">Service</th>
                      <th scope="col">Code</th>
                      <th scope="col">Category</th>
                      <th scope="col">Service fee</th>
                      <th scope="col">Vehicle</th>
                      <th scope="col">Status</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleServices.map((s) => (
                      <ClickableRow key={s.id} to={`/services/${s.id}`}>
                        <td>
                          <Link to={`/services/${s.id}`}>{s.name}</Link>
                        </td>
                        <td>{s.code}</td>
                        <td>{s.category.name}</td>
                        <td>{s.fee_type === 'fixed' ? `Fixed ${formatMoney(s.default_service_fee)}` : 'Varies per job'}</td>
                        <td>{s.requires_vehicle ? 'Needs a vehicle' : '-'}</td>
                        <td>
                          <StatusBadge tone={activeTone(s.is_active)}>{s.is_active ? 'Active' : 'Inactive'}</StatusBadge>
                        </td>
                        <td>
                          {actionButtons(
                            s.is_active,
                            s.name,
                            () => setActing({ kind: 'service', service: s }),
                            () => setActing({ kind: 'deactivate-service', service: s }),
                            () => activate.mutate({ kind: 'service', item: s }),
                          )}
                        </td>
                      </ClickableRow>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </>
        )}

        {tab === 'categories' && (
          <>
            {list(categories)}
            {categories.data && visibleCategories.length === 0 && (
              <Empty>{categories.data.length === 0 ? 'No categories yet. Use "Add category" to add the first one.' : 'No categories match these filters.'}</Empty>
            )}
            {visibleCategories.length > 0 && (
              <TableWrap>
                <table>
                  <caption className="visually-hidden">Service categories</caption>
                  <thead>
                    <tr>
                      <th scope="col">Category</th>
                      <th scope="col">Code</th>
                      <th scope="col">Shown under</th>
                      <th scope="col">Services</th>
                      <th scope="col">Status</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleCategories.map((c) => (
                      <tr key={c.id}>
                        <td>{c.name}</td>
                        <td>{c.code}</td>
                        <td>{TAB_LABEL[c.tab]}</td>
                        <td>{(services.data ?? []).filter((s) => s.category.id === c.id).length}</td>
                        <td>
                          <StatusBadge tone={activeTone(c.is_active)}>{c.is_active ? 'Active' : 'Inactive'}</StatusBadge>
                        </td>
                        <td>
                          {actionButtons(
                            c.is_active,
                            c.name,
                            () => setActing({ kind: 'category', category: c }),
                            () => setActing({ kind: 'deactivate-category', category: c }),
                            () => activate.mutate({ kind: 'category', item: c }),
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </>
        )}

        {tab === 'document-types' && (
          <>
            {list(docTypes)}
            {docTypes.data && visibleTypes.length === 0 && (
              <Empty>{docTypes.data.length === 0 ? 'No document types yet. Use "Add document type" to add the first one.' : 'No document types match these filters.'}</Empty>
            )}
            {visibleTypes.length > 0 && (
              <TableWrap>
                <table>
                  <caption className="visually-hidden">Document types</caption>
                  <thead>
                    <tr>
                      <th scope="col">Document type</th>
                      <th scope="col">Code</th>
                      <th scope="col">Sensitivity</th>
                      <th scope="col">Needs checking</th>
                      <th scope="col">Vehicle role</th>
                      <th scope="col">OCR fields</th>
                      <th scope="col">Status</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTypes.map((t) => (
                      <tr key={t.id}>
                        <td>{t.name}</td>
                        <td>{t.code}</td>
                        <td>{t.sensitivity === 'sensitive' ? 'Sensitive' : 'Normal'}</td>
                        <td>{t.needs_verification ? 'Yes' : 'No'}</td>
                        <td>{vehicleRoleLabel(t.vehicle_role)}</td>
                        <td>{t.ocr_fields.length}</td>
                        <td>
                          <StatusBadge tone={activeTone(t.is_active)}>{t.is_active ? 'Active' : 'Inactive'}</StatusBadge>
                        </td>
                        <td>
                          {actionButtons(
                            t.is_active,
                            t.name,
                            () => setActing({ kind: 'doctype', docType: t }),
                            () => setActing({ kind: 'deactivate-doctype', docType: t }),
                            () => activate.mutate({ kind: 'doctype', item: t }),
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </>
        )}
      </div>

      {acting?.kind === 'category' && (
        <CategoryDialog category={acting.category} onClose={closeDialog} onSaved={(c) => finished(acting.category ? `${c.name} was updated.` : `${c.name} was added.`)} />
      )}
      {acting?.kind === 'service' && (
        <ServiceDialog
          service={acting.service}
          categories={acting.service ? (categories.data ?? []) : (categories.data ?? []).filter((c) => c.is_active)}
          defaultCategoryId={categoryParam ? Number(categoryParam) : undefined}
          onClose={closeDialog}
          onSaved={(s) => {
            if (acting.service) return finished(`${s.name} was updated.`)
            // A new service opens on its own page so the admin sees its documents.
            setActing(null)
            refresh()
            navigate(`/services/${s.id}`)
          }}
        />
      )}
      {acting?.kind === 'doctype' && (
        <DocumentTypeDialog docType={acting.docType} onClose={closeDialog} onSaved={(t) => finished(acting.docType ? `${t.name} was updated.` : `${t.name} was added.`)} />
      )}
      {(acting?.kind === 'deactivate-category' || acting?.kind === 'deactivate-service' || acting?.kind === 'deactivate-doctype') && (
        <ConfirmDialog
          title={`Deactivate ${acting.kind === 'deactivate-category' ? acting.category.name : acting.kind === 'deactivate-service' ? acting.service.name : acting.docType.name}?`}
          confirmLabel="Deactivate"
          pendingLabel="Deactivating..."
          danger
          pending={deactivate.isPending}
          error={deactivate.error}
          onConfirm={() => deactivate.mutate(acting)}
          onClose={closeDialog}
        >
          <p style={{ margin: 0 }}>
            {acting.kind === 'deactivate-category'
              ? 'New services cannot be added to this category, and its services cannot be reactivated until you activate it again.'
              : acting.kind === 'deactivate-service'
                ? 'This service will no longer be offered when creating new jobs.'
                : 'This document type cannot be added to a service as a document needed.'}{' '}
            Existing jobs are not changed. You can activate it again later.
          </p>
          {acting.kind === 'deactivate-category' && (
            <p style={{ marginBottom: 0 }}>
              {(() => {
                const n = activeServicesIn(acting.category.id)
                if (n === null) return "Warning: its services stay active but can't be edited until the category is active again, or deactivate them first."
                if (n === 1) return "Warning: its 1 active service stays active but can't be edited until the category is active again, or deactivate it first."
                return `Warning: its ${n} active services stay active but can't be edited until the category is active again, or deactivate them first.`
              })()}
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  )
}
