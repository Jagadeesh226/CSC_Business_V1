import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, getBlob } from '../lib/api'
import { formatDate, formatDateTime } from '../lib/format'
import type { Vehicle, VehicleLookup } from '../lib/types'
import { errorText, expiryLabel, lookupInProgress, lookupStatusLabel, pollConfig } from '../lib/vehicles'
import { CaptchaPrompt } from './CaptchaPrompt'
import { Empty, ErrorNotice, Loading } from './Status'

const NOT_APPLIED_REASON = 'the vehicle already has a later date that staff entered or that was read from a document'

/** Looks the vehicle up at the (configured) source. Dates are applied only under the server's rules. */
export function VehicleLookupsPanel({ vehicle }: { vehicle: Vehicle }) {
  const qc = useQueryClient()
  const key = ['vehicle', vehicle.id, 'lookups']
  const activeId = useRef<number | null>(null)
  const [notice, setNotice] = useState('')
  const noticeRef = useRef<HTMLDivElement>(null)
  // CAPTCHAs whose time ran out, by lookup and expiry time: 'ending' while the server is told, then 'done'.
  // The lookup whose CAPTCHA was just answered: if it asks again, the answer was not accepted.
  const [answeredId, setAnsweredId] = useState<number | null>(null)
  const [ended, setEnded] = useState<Record<string, 'ending' | 'done'>>({})
  const endedRef = useRef(ended)
  useEffect(() => {
    endedRef.current = ended
  })
  const endedKey = (l: VehicleLookup) => `${l.id}-${l.captcha_expires_at ?? ''}`

  const list = useQuery({
    queryKey: key,
    queryFn: async () => {
      const res = await api.get('/api/v1/vehicles/{vehicle_id}/lookups', { params: { vehicle_id: vehicle.id } })
      const running = res.items.find((l) => lookupInProgress(l.status))
      const was = activeId.current
      activeId.current = running?.id ?? null
      if (!running) setAnsweredId(null)
      if (was !== null && !running) {
        // A lookup we were following has finished: say how it ended and refresh the vehicle.
        const ended = res.items.find((l) => l.id === was)
        if (ended) setNotice(`Lookup finished: ${lookupStatusLabel(ended.status)}.`)
        void qc.invalidateQueries({ queryKey: ['vehicle', vehicle.id], exact: true })
        void qc.invalidateQueries({ queryKey: ['reminders'] })
        void qc.invalidateQueries({ queryKey: ['vehicles'] })
      }
      return res
    },
    // Check often only while something is running. Background tabs are not polled.
    refetchInterval: (q) =>
      q.state.data?.items.some((l) => lookupInProgress(l.status) && !endedRef.current[endedKey(l)]) ? pollConfig.ms : false,
    refetchIntervalInBackground: false,
  })

  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  const start = useMutation({
    mutationFn: () => api.post('/api/v1/vehicles/{vehicle_id}/lookups', { params: { vehicle_id: vehicle.id } }),
    onSuccess: () => {
      setNotice('')
      void qc.invalidateQueries({ queryKey: key })
    },
    onError: () => void qc.invalidateQueries({ queryKey: key }), // "already running": show the running one
  })

  // The server records an expired CAPTCHA only when asked about it: ask once (for the image), then look again.
  const captchaExpired = (l: VehicleLookup) => {
    const k = endedKey(l)
    if (endedRef.current[k]) return
    endedRef.current = { ...endedRef.current, [k]: 'ending' }
    setEnded(endedRef.current)
    getBlob('/api/v1/vehicle-lookups/{lookup_id}/captcha', { params: { lookup_id: l.id } })
      .catch(() => undefined) // refused because it expired: that is the point
      .finally(() => {
        endedRef.current = { ...endedRef.current, [k]: 'done' }
        setEnded(endedRef.current)
        void qc.invalidateQueries({ queryKey: key })
      })
  }

  const items = list.data?.items ?? []
  const running = items.find((l) => lookupInProgress(l.status))
  const runningEnded = running ? ended[endedKey(running)] : undefined
  const past = items.filter((l) => !lookupInProgress(l.status))
  return (
    <section className="section" aria-labelledby="lookups-heading">
      <h2 id="lookups-heading">Look up details</h2>
      <p className="hint">Asks the vehicle source for the validity dates and pending challans. Nothing is changed that you entered later.</p>
      <button type="button" className="btn btn-primary" disabled={!vehicle.is_active || start.isPending || (!!running && runningEnded !== 'done')} onClick={() => start.mutate()}>
        {start.isPending ? 'Starting...' : 'Look up details'}
      </button>
      {!vehicle.is_active && <p className="hint">This vehicle is inactive, so it cannot be looked up.</p>}
      {start.isError && (
        <div role="alert" className="notice notice-error">
          {errorText(start.error)}
        </div>
      )}
      {notice && (
        <div ref={noticeRef} tabIndex={-1} role="status" className="notice">
          {notice}
        </div>
      )}

      {list.isPending && <Loading label="Loading lookups..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}

      {running?.status === 'queued' && (
        <p role="status" className="notice">
          Waiting: the lookup is running. This page updates by itself.
        </p>
      )}
      {running?.status === 'waiting_for_captcha' && (
        <CaptchaPrompt
          key={`${running.id}-${running.captcha_expires_at ?? ''}`}
          lookup={running}
          retry={answeredId === running.id}
          onAnswered={(accepted) => {
            setAnsweredId(accepted ? running.id : null)
            void qc.invalidateQueries({ queryKey: key })
          }}
          onExpired={() => captchaExpired(running)}
        />
      )}

      {list.data && past.length === 0 && !running && <Empty>No lookups yet.</Empty>}
      {past.length > 0 && (
        <div className="table-wrap">
          <table>
            <caption className="visually-hidden">Earlier lookups</caption>
            <thead>
              <tr>
                <th scope="col">Started</th>
                <th scope="col">By</th>
                <th scope="col">Outcome</th>
                <th scope="col">What was found</th>
              </tr>
            </thead>
            <tbody>
              {past.map((l) => (
                <tr key={l.id}>
                  <td>{formatDateTime(l.created_at)}</td>
                  <td>{l.requested_by?.name ?? 'System'}</td>
                  <td>
                    <span className="status-text">{lookupStatusLabel(l.status)}</span>
                    {l.failure_reason && <span className="hint"> {l.failure_reason}</span>}
                  </td>
                  <td>
                    <LookupResult lookup={l} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function LookupResult({ lookup }: { lookup: VehicleLookup }) {
  const r = lookup.result
  if (!r) return <>-</>
  const found = Object.entries(r.expiries)
  return (
    <ul className="plain-list">
      {found.map(([type, date]) => (
        <li key={type}>
          {expiryLabel(type)}: {formatDate(date)}{' '}
          {r.applied.includes(type) ? (
            <span className="hint">(updated on the vehicle)</span>
          ) : r.not_applied.includes(type) ? (
            <span className="hint">(not applied because {NOT_APPLIED_REASON})</span>
          ) : (
            <span className="hint">(same as before)</span>
          )}
        </li>
      ))}
      {found.length === 0 && <li>No validity dates were returned.</li>}
      {r.challan_status && (
        <li>
          Challans: {r.challan_status === 'pending' ? `pending${r.challan_count != null ? ` (${r.challan_count})` : ''}` : r.challan_status === 'none' ? 'none pending' : r.challan_status}
        </li>
      )}
    </ul>
  )
}
