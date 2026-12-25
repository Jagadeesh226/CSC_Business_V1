import { useState, type CSSProperties, type KeyboardEvent } from 'react'
import { dayLabel, daysOf, jobsText, ticksFor } from '../lib/performance'
import type { DayCount } from '../lib/types'

/** Days with a number under them; the others are read from these. */
const NUMBERED = new Set([1, 5, 10, 15, 20, 25, 30])

/**
 * Completed jobs per day as columns against the daily target. Every day is a button that
 * shows its number (on hover and with the keyboard) and lists its jobs when chosen; the
 * arrow keys move between the days.
 */
export function DayChart({
  month,
  days,
  target,
  selected,
  onSelect,
}: {
  month: string
  /** The days up to today; those still to come stay empty. */
  days: DayCount[]
  target: number
  selected: string | undefined
  onSelect: (day: string | undefined) => void
}) {
  const [shown, setShown] = useState<string | null>(null)
  const [cursor, setCursor] = useState<string | undefined>(selected)
  const all = daysOf(month)
  const best = Math.max(0, ...days.map((d) => d.completed))
  const ticks = ticksFor(Math.max(target, best))
  const top = ticks[ticks.length - 1]
  const height = (n: number) => `${(n / top) * 100}%`
  const middle = (day: string) => ((all.indexOf(day) + 0.5) / all.length) * 100
  // One number is always written: the chosen day's, or the best day's.
  const labelled = days.find((d) => d.day === selected) ?? (best > 0 ? days.find((d) => d.completed === best) : undefined)
  const tipDay = days.find((d) => d.day === shown)
  // One stop for the Tab key: the day last visited, or the newest.
  const stop = days.some((d) => d.day === cursor) ? cursor : days[days.length - 1]?.day

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = days.findIndex((d) => d.day === stop)
    const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: days.length - 1 }[e.key]
    if (to === undefined || !days[to]) return
    e.preventDefault()
    setCursor(days[to].day)
    e.currentTarget.querySelector<HTMLElement>(`[data-day="${days[to].day}"]`)?.focus()
  }

  return (
    <div className="daychart">
      <div className="daychart-plot">
        <div aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} className="daychart-tick" style={{ bottom: height(t) }}>
              <span>{t}</span>
            </span>
          ))}
        </div>
        <div className="daychart-days" role="group" aria-label="Completed jobs each day. Choose a day to list its jobs." data-chosen={selected ? '' : undefined} onKeyDown={onKeyDown}>
          {all.map((day) => {
            const d = days.find((x) => x.day === day)
            const number = Number(day.slice(8))
            return (
              <span key={day} className="daychart-slot">
                {d && (
                  <button
                    type="button"
                    data-day={day}
                    aria-label={`${dayLabel(day)}: ${jobsText(d.completed)}`}
                    aria-pressed={selected === day}
                    tabIndex={day === stop ? 0 : -1}
                    onClick={() => onSelect(selected === day ? undefined : day)}
                    onFocus={() => {
                      setCursor(day)
                      setShown(day)
                    }}
                    onBlur={() => setShown(null)}
                    onPointerEnter={() => setShown(day)}
                    onPointerLeave={() => setShown(null)}
                  >
                    <span className="daychart-bar" style={{ height: height(d.completed) }}>
                      {d === labelled && shown === null && <span className="daychart-count">{d.completed}</span>}
                    </span>
                  </button>
                )}
                {NUMBERED.has(number) && (
                  <span className="daychart-number" aria-hidden="true">
                    {number}
                  </span>
                )}
              </span>
            )
          })}
        </div>
        <span className="daychart-target" aria-hidden="true" style={{ bottom: height(target) }}>
          <span>Target {target}</span>
        </span>
        {tipDay && (
          <span className="daychart-tip" aria-hidden="true" style={{ '--at': `${middle(tipDay.day)}%`, bottom: height(tipDay.completed) } as CSSProperties}>
            <strong>{jobsText(tipDay.completed)}</strong>
            {dayLabel(tipDay.day)}
          </span>
        )}
      </div>
    </div>
  )
}
