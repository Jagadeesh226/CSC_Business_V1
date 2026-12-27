import { useRef } from 'react'
import type { Amounts, useDepartments } from '../lib/jobAmounts'
import { amountProblem, cleanAmount, rupees } from '../lib/performance'
import { Field } from './Field'
import { ErrorNotice } from './Status'

/** Admins: choose a department, type what a finished job of it earns; below it the ones that are set. */
export function JobAmounts({
  departments: { query, names },
  amounts,
  chosen,
  problems,
  onChoose,
  onChange,
}: {
  departments: ReturnType<typeof useDepartments>
  amounts: Amounts
  chosen: number | null
  problems: [number, string][]
  onChoose: (id: number | null) => void
  onChange: (amounts: Amounts) => void
}) {
  const amount = useRef<HTMLInputElement>(null)
  const set = [...names].filter(([id]) => cleanAmount(amounts[id] ?? ''))
  const shown = (id: number) => (amountProblem(amounts[id]) ? amounts[id] : rupees(cleanAmount(amounts[id])))
  return (
    <>
      {query.isError && <ErrorNotice error={query.error} onRetry={() => void query.refetch()} />}
      <div className="field-pair">
        <Field label="Department">
          {(p) => (
            <select {...p} value={chosen ?? ''} onChange={(e) => onChoose(Number(e.target.value) || null)}>
              <option value="">Choose a department</option>
              {[...names].map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Amount for each job (₹)" error={problems.find(([id]) => id === chosen)?.[1]}>
          {(p) => (
            <input
              {...p}
              ref={amount}
              inputMode="decimal"
              autoComplete="off"
              disabled={chosen === null}
              value={chosen === null ? '' : (amounts[chosen] ?? '')}
              onChange={(e) => chosen !== null && onChange({ ...amounts, [chosen]: e.target.value })}
            />
          )}
        </Field>
      </div>
      {set.length > 0 && (
        <ul className="job-amounts" aria-label="Amount for each job">
          {set.map(([id, name]) => (
            <li key={id} data-chosen={id === chosen || undefined}>
              <span>{name}</span>
              <strong>{shown(id)}</strong>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  onChoose(id)
                  // The field is there already, only for another department.
                  requestAnimationFrame(() => amount.current?.select())
                }}
              >
                Change <span className="visually-hidden">{name}</span>
              </button>
              <button type="button" className="link-button" onClick={() => onChange({ ...amounts, [id]: '' })}>
                Remove <span className="visually-hidden">{name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
