import { useState, type CSSProperties, type KeyboardEvent } from 'react'
import { money, moneyTicks, shortMoney, takenOff, type Column } from '../lib/profit'

/**
 * The profit of each day (or month) as columns: up from the zero line for a profit, down for a
 * loss. Every column says its numbers on hover and with the keyboard; the arrow keys move between them.
 */
export function ProfitChart({ columns, by }: { columns: Column[]; by: 'day' | 'month' }) {
  const [shown, setShown] = useState<string | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const profits = columns.map((c) => Number(c.profit))
  const ticks = moneyTicks(Math.min(...profits), Math.max(...profits))
  const low = ticks[0]
  const range = ticks[ticks.length - 1] - low
  const at = (amount: number) => ((amount - low) / range) * 100
  const stop = columns.some((c) => c.key === cursor) ? cursor : columns[columns.length - 1].key
  const index = columns.findIndex((c) => c.key === shown)
  const tip = columns[index]

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = columns.findIndex((c) => c.key === stop)
    const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: columns.length - 1 }[e.key]
    if (to === undefined || !columns[to]) return
    e.preventDefault()
    setCursor(columns[to].key)
    e.currentTarget.querySelector<HTMLElement>(`[data-key="${columns[to].key}"]`)?.focus()
  }

  return (
    <div className="profitchart">
      <div aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} className="profitchart-tick" data-zero={t === 0 || undefined} style={{ bottom: `${at(t)}%` }}>
            <span>{shortMoney(t)}</span>
          </span>
        ))}
      </div>
      <div className="profitchart-columns" role="group" aria-label={`Profit each ${by}`} onKeyDown={onKeyDown}>
        {columns.map((c) => {
          const profit = Number(c.profit)
          return (
            <span key={c.key} className="profitchart-slot">
              <button
                type="button"
                data-key={c.key}
                aria-label={`${c.label}: ${profit < 0 ? 'loss' : 'profit'} ${money(Math.abs(profit))}`}
                tabIndex={c.key === stop ? 0 : -1}
                onFocus={() => {
                  setCursor(c.key)
                  setShown(c.key)
                }}
                onBlur={() => setShown(null)}
                onPointerEnter={() => setShown(c.key)}
                onPointerLeave={() => setShown(null)}
              >
                <span
                  className="profitchart-bar"
                  data-loss={profit < 0 || undefined}
                  style={{ bottom: `${at(Math.min(0, profit))}%`, height: `${(Math.abs(profit) / range) * 100}%` }}
                />
              </button>
              {c.short && (
                <span className="profitchart-label" aria-hidden="true">
                  {c.short}
                </span>
              )}
            </span>
          )
        })}
      </div>
      {tip && (
        <span
          className="profitchart-tip"
          aria-hidden="true"
          style={{ '--at': `${((index + 0.5) / columns.length) * 100}%`, bottom: `${at(Math.max(0, Number(tip.profit)))}%` } as CSSProperties}
        >
          <strong>{tip.label}</strong>
          <span>
            Collected <b>{money(tip.collected)}</b>
          </span>
          <span>
            Taken off <b>{money(takenOff(tip))}</b>
          </span>
          <span>
            {Number(tip.profit) < 0 ? 'Loss' : 'Profit'} <b>{money(Math.abs(Number(tip.profit)))}</b>
          </span>
        </span>
      )}
    </div>
  )
}
