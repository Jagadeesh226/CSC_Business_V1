import { useState, type FormEvent } from 'react'
import { EARLIEST, LATEST, PERIODS, periodProblems, type Period, type PeriodKey } from '../lib/period'
import { Field } from './Field'

/** Which days a report is about: one click for the usual ones, or any two dates. */
export function PeriodPicker({ active, period, onChange }: { active: PeriodKey; period: Period; onChange: (key: PeriodKey, period?: Period) => void }) {
  const [choosing, setChoosing] = useState(active === 'dates')
  const shown = choosing ? 'dates' : active
  return (
    <div className="period">
      <div className="period-choices" role="group" aria-label="Period">
        {PERIODS.map((p) => (
          <button
            key={p.key}
            type="button"
            aria-pressed={shown === p.key}
            onClick={() => {
              setChoosing(p.key === 'dates')
              if (p.key !== 'dates') onChange(p.key)
            }}
          >
            {p.label}
          </button>
        ))}
      </div>
      {choosing && <Dates start={period} onShow={(chosen) => onChange('dates', chosen)} />}
    </div>
  )
}

function Dates({ start, onShow }: { start: Period; onShow: (period: Period) => void }) {
  const [from, setFrom] = useState(start.from)
  const [to, setTo] = useState(start.to)
  const [touched, setTouched] = useState(false)
  const errors = periodProblems({ from, to })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!errors.from && !errors.to) onShow({ from, to })
  }
  return (
    <form onSubmit={submit} noValidate aria-label="Dates of the period" className="period-dates">
      <Field label="From" error={touched ? errors.from : undefined}>
        {(p) => <input {...p} type="date" min={EARLIEST} max={LATEST} value={from} onChange={(e) => setFrom(e.target.value)} />}
      </Field>
      <Field label="To" error={touched ? errors.to : undefined}>
        {(p) => <input {...p} type="date" min={EARLIEST} max={LATEST} value={to} onChange={(e) => setTo(e.target.value)} />}
      </Field>
      <button type="submit" className="btn btn-primary">
        Show
      </button>
    </form>
  )
}
