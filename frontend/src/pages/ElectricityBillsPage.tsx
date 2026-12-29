import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api, getFile } from '../lib/api'
import { dueText, type BillState } from '../lib/electricity'
import { formatDate, formatMoney } from '../lib/format'
import { KEEP_INPUT, debounceConfig, useDebounced, useTypedText } from '../lib/hooks'
import { ELECTRICITY_BILL_CODE, newJobPath } from '../lib/serviceTypes'
import { errorText } from '../lib/vehicles'
import { ClickableRow } from '../components/ClickableRow'
import { ElectricitySearch } from '../components/ElectricitySearch'
import { Field } from '../components/Field'
import { Help } from '../components/Help'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'
import { StatusBadge } from '../components/StatusBadge'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { TableWrap } from '../components/TableWrap'
import { Tabs } from '../components/Tabs'

const TABS: { key: BillState; label: string }[] = [
  { key: 'to_pay', label: 'To pay' },
  { key: 'paid', label: 'Paid' },
  { key: 'all', label: 'All' },
]
const EMPTY: Record<BillState, string> = {
  to_pay: 'No bills to pay.',
  paid: 'No paid bills.',
  all: 'No bills yet. Upload one above.',
}

/** The Electricity Bill service of the Bills department: a photo gives the number, the number gives the bill; the list goes to Excel. */
export function ElectricityBillsPage() {
  const isAdmin = useMe().data?.role === 'admin'
  const [params, setParams] = useSearchParams()
  const [text, setText] = useTypedText()
  const search = useDebounced(text.trim(), debounceConfig.ms)
  const state = TABS.find((t) => t.key === params.get('state'))?.key ?? 'to_pay'
  const page = Math.max(1, Number(params.get('page')) || 1)
  const show = (next: { state?: BillState; page?: number }) => {
    const chosen = next.state ?? state
    setParams({ ...(chosen === 'to_pay' ? {} : { state: chosen }), ...(next.page && next.page > 1 ? { page: String(next.page) } : {}) }, { replace: true, state: KEEP_INPUT })
  }
  const query = { state, search: search || undefined, page, page_size: 20 }
  const list = useQuery({
    queryKey: ['electricity-bills', 'list', query],
    queryFn: () => api.get('/api/v1/electricity-bills', { query }),
    placeholderData: keepPreviousData,
  })

  return (
    <div>
      <div className="page-head">
        <div className="title-help">
          <h1>Electricity Bill</h1>
          <Help label="About electricity bills">
            <p>You and the admins get a notification 10 days and 5 days before the due date, until the bill is marked as paid.</p>
          </Help>
        </div>
        <div className="bill-page-actions">
          <NewBillJob />
          <DownloadBills state={state} search={search} />
        </div>
      </div>
      <ElectricitySearch />
      <Tabs label="Bills" tabs={TABS} active={state} onSelect={(key) => show({ state: key })} />
      <div role="tabpanel" id={`panel-${state}`} aria-labelledby={`tab-${state}`} className="tabpanel">
        <form className="filters" aria-label="Filter bills" onSubmit={(e) => e.preventDefault()}>
          <Field label="Search bills" hint="Name, contract account or bill number.">
            {(p) => (
              <input
                {...p}
                type="search"
                value={text}
                maxLength={100}
                autoComplete="off"
                onChange={(e) => {
                  setText(e.target.value)
                  if (params.has('page')) show({ page: 1 })
                }}
              />
            )}
          </Field>
        </form>
        {list.isPending && <Loading label="Loading bills..." />}
        {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
        {list.data && list.data.items.length === 0 && <Empty>{search ? 'No bills match this search.' : EMPTY[state]}</Empty>}
        {list.data && list.data.items.length > 0 && (
          <>
            <TableWrap>
              <table>
                <caption className="visually-hidden">Electricity bills</caption>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Contract account</th>
                    <th scope="col" className="num">
                      Amount
                    </th>
                    <th scope="col">Due date</th>
                    <th scope="col">Status</th>
                    {isAdmin && <th scope="col">Added by</th>}
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((b) => {
                    const due = dueText(b)
                    return (
                      <ClickableRow key={b.id} to={`/electricity-bills/${b.id}`}>
                        <td>
                          <Link to={`/electricity-bills/${b.id}`}>{b.name ?? 'No name shown'}</Link>
                        </td>
                        <td>{b.contract_account}</td>
                        <td className="num">{formatMoney(b.amount)}</td>
                        <td className="date">{formatDate(b.due_date)}</td>
                        <td>
                          <StatusBadge tone={due.tone}>{due.text}</StatusBadge>
                        </td>
                        {isAdmin && <td>{b.created_by_name}</td>}
                      </ClickableRow>
                    )
                  })}
                </tbody>
              </table>
            </TableWrap>
            <Pagination page={list.data.page} totalPages={list.data.total_pages} total={list.data.total} onPage={(p) => show({ page: p })} label="Bill pages" />
          </>
        )}
      </div>
    </div>
  )
}

/** Starts a job (for the customer's fee) with this service chosen. Not there while the service is switched off. */
function NewBillJob() {
  const services = useQuery({
    queryKey: ['services', 'departments', 'active'],
    queryFn: () => api.get('/api/v1/services', { query: { tab: 'departments', active: true } }),
  })
  const service = services.data?.find((s) => s.code === ELECTRICITY_BILL_CODE)
  if (!service) return null
  return (
    <Link to={newJobPath(service.id)} className="btn">
      <Icon name="plus" />
      New {service.name} job
    </Link>
  )
}

/** The bills shown in the open tab, with every detail, as an Excel file. */
function DownloadBills({ state, search }: { state: BillState; search: string }) {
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
      const { blob, filename } = await getFile('/api/v1/reports/electricity-bills.xlsx', { query: { state, search: search || undefined } })
      const name = filename ?? 'electricity-bills.xlsx'
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 0)
      setDone(`${name} was downloaded.`)
    } catch (err) {
      setError(errorText(err))
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return (
    <div>
      <button type="button" className="btn" disabled={busy} onClick={() => void download()}>
        <Icon name="download" />
        {busy ? 'Preparing...' : 'Download Excel'}
      </button>
      <p role="status" className="hint page-status">
        {done}
      </p>
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </div>
  )
}
