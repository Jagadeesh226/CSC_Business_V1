import { useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api, getFile, type GetQuery } from '../lib/api'
import { formatDate } from '../lib/format'
import type { VehicleCategory } from '../lib/types'
import { KEEP_INPUT, debounceConfig, useDebounced, useTypedText } from '../lib/hooks'
import { BUCKETS, CATEGORIES, EXPIRY_TYPES, bucketLabel, categoryLabel, daysText, errorText, expiryLabel, documentNumberWarning } from '../lib/vehicles'
import { CustomerPicker, type PickedCustomer } from '../components/CustomerPicker'
import { Dialog } from '../components/Dialog'
import { Field } from '../components/Field'
import { Pagination } from '../components/Pagination'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { Tabs } from '../components/Tabs'
import { RtoServicePanels } from '../components/RtoServicePanels'
import { ChallanButton } from '../components/ChallanCheck'
import { VehicleFormDialog } from '../components/VehicleFormDialog'
import { WhatsAppLink } from '../components/WhatsAppLink'
import { ClickableRow } from '../components/ClickableRow'
import { TableWrap } from '../components/TableWrap'
import { MoreFilters } from '../components/MoreFilters'
import { countActive } from '../lib/filters'
import { Help } from '../components/Help'
import { vehicleSearchText } from '../lib/capitals'

type View = 'vehicles' | 'expiries'
type VehicleQuery = NonNullable<GetQuery<'/api/v1/vehicles'>>
type ExpiryQuery = NonNullable<GetQuery<'/api/v1/vehicle-expiries'>>
const PAGE_SIZE = 20

export function VehiclesPage() {
  const [params, setParams] = useSearchParams()
  const view: View = params.get('view') === 'expiries' ? 'expiries' : 'vehicles'
  const [adding, setAdding] = useState(false)
  const me = useMe()

  return (
    <div>
      <div className="page-head">
        <h1>Vehicles &amp; Expiries</h1>
        <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
          Add vehicle
        </button>
      </div>
      <RtoServicePanels />
      <p>
        <Link to="/reminders">Reminders to send</Link>
      </p>
      <Tabs
        label="Vehicle sections"
        active={view}
        onSelect={(key) => setParams(key === 'vehicles' ? {} : { view: key }, { replace: true })}
        tabs={[
          { key: 'vehicles', label: 'Vehicles' },
          { key: 'expiries', label: 'Expiries' },
        ]}
      />
      <div role="tabpanel" id={`panel-${view}`} aria-labelledby={`tab-${view}`} className="tabpanel">
        {view === 'vehicles' ? <VehiclesView /> : <ExpiriesView />}
      </div>
      <DownloadExcel />
      {adding && <AddVehicle isAdmin={me.data?.role === 'admin'} meId={me.data?.id} onClose={() => setAdding(false)} />}
    </div>
  )
}

function AddVehicle({ isAdmin, meId, onClose }: { isAdmin: boolean; meId: number | undefined; onClose: () => void }) {
  const [customer, setCustomer] = useState<PickedCustomer | null>(null)
  const [mobile, setMobile] = useState('')
  const qc = useQueryClient()
  const navigate = useNavigate()
  if (!customer) {
    return (
      <Dialog title="Add vehicle: choose the customer" onClose={onClose} nothingToLose>
        <CustomerPicker value={null} onChange={setCustomer} mobile={mobile} onMobileChange={setMobile} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Dialog>
    )
  }
  return (
    <VehicleFormDialog
      mode={{ kind: 'create', customer }}
      isAdmin={isAdmin}
      meId={meId}
      onClose={onClose}
      onSaved={(v) => {
        void qc.invalidateQueries({ queryKey: ['vehicles'] })
        navigate(`/vehicles/${v.id}`, { state: { warning: documentNumberWarning(v) } })
      }}
    />
  )
}

const VALID_FILTERS: Record<string, (v: string) => boolean> = {
  category: (v) => CATEGORIES.some(([c]) => c === v),
  bucket: (v) => BUCKETS.some(([b]) => b === v),
  type: (v) => (EXPIRY_TYPES as string[]).includes(v),
  assigned_to: (v) => /^[1-9]\d{0,9}$/.test(v),
}

function useFilters() {
  const [params, setParams] = useSearchParams()
  // An unknown value in the address (a typo, an old link) means "no filter", never a bad request.
  const get = (k: string) => {
    const raw = params.get(k) ?? ''
    const ok = VALID_FILTERS[k]
    return ok && !ok(raw) ? '' : raw
  }
  const update = (changes: Record<string, string>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(changes)) {
          if (v) next.set(k, v)
          else next.delete(k)
        }
        if (!('page' in changes)) next.delete('page')
        return next
      },
      { replace: true, state: KEEP_INPUT },
    )
  const page = Math.max(1, Number(params.get('page')) || 1)
  return { params, setParams, get, update, page }
}

function VehiclesView() {
  const me = useMe()
  const isAdmin = me.data?.role === 'admin'
  const { params, setParams, get, update, page } = useFilters()
  // Registration, owner or customer name stay out of the address bar; the other filters are in it.
  const [text, setText] = useTypedText()
  const search = useDebounced(text.trim(), debounceConfig.ms)

  const users = useQuery({
    queryKey: ['users', 'active'],
    queryFn: () => api.get('/api/v1/users', { query: { is_active: true, page_size: 100 } }),
    enabled: isAdmin,
  })

  const query: VehicleQuery = {
    page,
    page_size: PAGE_SIZE,
    search: search || undefined,
    category: (get('category') || undefined) as VehicleQuery['category'],
    assigned_to: get('assigned_to') ? Number(get('assigned_to')) : undefined,
    is_active: get('inactive') === '1' ? false : undefined,
  }
  const list = useQuery({
    queryKey: ['vehicles', query],
    queryFn: () => api.get('/api/v1/vehicles', { query }),
    placeholderData: keepPreviousData,
    enabled: me.isSuccess,
  })

  const filtered = search !== '' || ['category', 'assigned_to', 'inactive'].some((k) => get(k))
  const items = list.data?.items ?? []
  return (
    <div>
      <form className="filters card section" aria-label="Filter vehicles" onSubmit={(e) => e.preventDefault()}>
        <Field label="Search vehicles" hint="Registration number, owner or customer name.">
          {(p) => (
            <input
              {...p}
              type="search"
              value={text}
              autoComplete="off"
              onChange={(e) => {
                setText(vehicleSearchText(e))
                if (params.has('page')) update({})
              }}
            />
          )}
        </Field>
        <MoreFilters
          activeCount={countActive([get('category'), get('assigned_to'), get('inactive')])}
          onClear={
            filtered
              ? () => {
                  setText('')
                  setParams({}, { replace: true })
                }
              : undefined
          }
        >
        <Field label="Category">
          {(p) => (
            <select {...p} value={get('category')} onChange={(e) => update({ category: e.target.value })}>
              <option value="">Any</option>
              {CATEGORIES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Responsible">
          {(p) => (
            <select {...p} value={get('assigned_to')} onChange={(e) => update({ assigned_to: e.target.value })}>
              <option value="">Anyone</option>
              {me.data && <option value={me.data.id}>Me</option>}
              {(users.data?.items ?? [])
                .filter((u) => u.id !== me.data?.id)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
            </select>
          )}
        </Field>
        <div className="field">
          <label className="check">
            <input type="checkbox" checked={get('inactive') === '1'} onChange={(e) => update({ inactive: e.target.checked ? '1' : '' })} />
            Show inactive vehicles instead
          </label>
        </div>
        </MoreFilters>
      </form>

      {list.isPending && <Loading label="Loading vehicles..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && items.length === 0 && <Empty>{filtered ? 'No vehicles match these filters.' : 'No vehicles yet. Use "Add vehicle" to add one.'}</Empty>}
      {items.length > 0 && (
        <>
          <TableWrap>
            <table>
              <caption className="visually-hidden">Vehicles</caption>
              <thead>
                <tr>
                  <th scope="col">Registration</th>
                  <th scope="col">Category</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Chassis</th>
                  <th scope="col">Engine</th>
                  <th scope="col">Responsible</th>
                  <th scope="col">Validity dates</th>
                  <th scope="col">Challan</th>
                </tr>
              </thead>
              <tbody>
                {items.map((v) => (
                  <ClickableRow key={v.id} to={`/vehicles/${v.id}`}>
                    <th scope="row">
                      <Link to={`/vehicles/${v.id}`}>{v.registration_number}</Link>
                      {!v.is_active && <span className="hint"> (inactive)</span>}
                    </th>
                    <td>{categoryLabel(v.category)}</td>
                    <td>
                      <Link to={`/customers/${v.customer.id}`}>{v.customer.name}</Link>
                    </td>
                    <td>{v.owner_name ?? '-'}</td>
                    <td>{v.chassis_number ?? '-'}</td>
                    <td>{v.engine_number ?? '-'}</td>
                    <td>{v.assigned_to?.name ?? '-'}</td>
                    <td>
                      {v.expiries.filter((e) => e.valid_until).length === 0
                        ? '-'
                        : v.expiries
                            .filter((e) => e.valid_until)
                            .map((e) => (
                              <div key={e.expiry_type} className="expiry-line">
                                {expiryLabel(e.expiry_type)}: <span className="date">{formatDate(e.valid_until)}</span>
                                {e.days_left !== null && e.days_left < 0 && <span className="status-cancelled"> Expired</span>}
                              </div>
                            ))}
                    </td>
                    <td>
                      <ChallanButton vehicleId={v.id} registration={v.registration_number} />
                    </td>
                  </ClickableRow>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <Pagination
            page={list.data?.page ?? 1}
            totalPages={list.data?.total_pages ?? 1}
            total={list.data?.total ?? 0}
            onPage={(p) => update({ page: String(p) })}
            label="Vehicle pages"
          />
        </>
      )}
    </div>
  )
}

function ExpiriesView() {
  const { get, update, page } = useFilters()
  const query: ExpiryQuery = {
    page,
    page_size: PAGE_SIZE,
    bucket: (get('bucket') || undefined) as ExpiryQuery['bucket'],
    expiry_type: (get('type') || undefined) as ExpiryQuery['expiry_type'],
  }
  const list = useQuery({
    queryKey: ['vehicle-expiries', query],
    queryFn: () => api.get('/api/v1/vehicle-expiries', { query }),
    placeholderData: keepPreviousData,
  })
  const d = list.data
  const filtered = !!(get('bucket') || get('type'))
  return (
    <div>
      <div className="help-line">
        <span className="hint">Next 30 days, and expired</span>
        <Help label="About these dates">
          <p>Employees are reminded when 20, 10 and 5 days are left before a date. Dates that have already passed are listed as expired and do not send a new reminder.</p>
        </Help>
      </div>
      <form className="filters card section" aria-label="Filter expiries" onSubmit={(e) => e.preventDefault()}>
        <MoreFilters
          activeCount={countActive([query.bucket, query.expiry_type])}
          onClear={filtered ? () => update({ bucket: '', type: '' }) : undefined}
          clearOnWideScreens={false}
        >
        <Field label="Time left">
          {(p) => (
            <select {...p} value={get('bucket')} onChange={(e) => update({ bucket: e.target.value })}>
              <option value="">All</option>
              {BUCKETS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                  {d ? ` (${d.counts[v] ?? 0})` : ''}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Document">
          {(p) => (
            <select {...p} value={get('type')} onChange={(e) => update({ type: e.target.value })}>
              <option value="">All</option>
              {EXPIRY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {expiryLabel(t)}
                </option>
              ))}
            </select>
          )}
        </Field>
        </MoreFilters>
      </form>
      {d && (
        <>
          <p className="hint">As of {formatDate(d.as_of)}.</p>
          <ul className="tiles" aria-label="Count per time left">
            {BUCKETS.map(([b, l]) => (
              <li key={b} className={b === 'expired' && (d.counts[b] ?? 0) > 0 ? 'tile tile-attention' : 'tile'}>
                <span className="value">{d.counts[b] ?? 0}</span>
                <span className="label">{l}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {list.isPending && <Loading label="Loading expiries..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {d && d.items.length === 0 && <Empty>{filtered ? 'No validity dates match these filters.' : 'No validity dates have been recorded yet.'}</Empty>}
      {d && d.items.length > 0 && (
        <>
          <TableWrap>
            <table>
              <caption className="visually-hidden">Validity dates, soonest first</caption>
              <thead>
                <tr>
                  <th scope="col">Vehicle</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Document</th>
                  <th scope="col">Valid until</th>
                  <th scope="col">Time left</th>
                  <th scope="col">WhatsApp</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((x) => (
                  <ClickableRow key={`${x.vehicle_id}-${x.expiry_type}`} to={`/vehicles/${x.vehicle_id}`}>
                    <th scope="row">
                      <Link to={`/vehicles/${x.vehicle_id}`}>{x.registration_number}</Link>
                    </th>
                    <td>
                      <Link to={`/customers/${x.customer_id}`}>{x.customer_name}</Link>
                    </td>
                    <td>{expiryLabel(x.expiry_type)}</td>
                    <td className="date">{formatDate(x.valid_until)}</td>
                    <td>
                      {x.bucket === 'expired' ? <span className="status-cancelled">Expired</span> : bucketLabel(x.bucket)}{' '}
                      <span className="hint">({daysText(x.days_left)})</span>
                    </td>
                    <td>
                      <WhatsAppLink link={x.whatsapp_link} regNo={x.registration_number} notYet={x.days_left > 20} />
                    </td>
                  </ClickableRow>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <Pagination page={d.page} totalPages={d.total_pages} total={d.total} onPage={(p) => update({ page: String(p) })} label="Expiry pages" />
        </>
      )}
    </div>
  )
}

const FALLBACK_NAME = 'vehicles.xlsx'

/** All vehicles, or only the category chosen in the list's filters. */
function DownloadExcel() {
  const { get } = useFilters()
  const category = get('category') as VehicleCategory | ''
  const [whatsapp, setWhatsapp] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const [error, setError] = useState('')
  const running = useRef(false)

  const download = async () => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setDone('')
    setError('')
    try {
      const { blob, filename } = await getFile('/api/v1/reports/vehicles.xlsx', { query: { include_whatsapp: whatsapp, category: category || undefined } })
      const name = filename ?? FALLBACK_NAME
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 0)
      setDone(`${name} was downloaded. The download is recorded in the audit log.`)
    } catch (err) {
      setError(errorText(err))
    } finally {
      running.current = false
      setBusy(false)
      // The button stays, but the result is announced and focus stays where the person was.
    }
  }

  return (
    <section className="section card" aria-labelledby="xlsx-heading">
      <h2 id="xlsx-heading">Vehicles Excel</h2>
      {category && <p>Only {categoryLabel(category)}, as chosen above.</p>}
      <div className="field">
        <label className="check">
          <input type="checkbox" checked={whatsapp} onChange={(e) => setWhatsapp(e.target.checked)} />
          Include the WhatsApp link column
        </label>
        <span className="hint">Links include the customer&apos;s full mobile number. Share carefully.</span>
      </div>
      <button type="button" className="btn" disabled={busy} onClick={() => void download()}>
        {busy ? 'Preparing...' : 'Download vehicles Excel'}
      </button>
      {done && (
        <p role="status" className="notice">
          {done}
        </p>
      )}
      {error && (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      )}
    </section>
  )
}
