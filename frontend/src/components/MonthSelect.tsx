import { monthLabel, shiftMonth } from '../lib/performance'
import { Icon } from './Icon'

/** How many months back the list goes (an older one from a link is added). */
const MONTHS = 12

/** Which month to look at. '' (nothing in the address) is the month running now. */
export function MonthSelect({ month, today, onChange }: { month: string | undefined; today: string; onChange: (month: string) => void }) {
  const current = today.slice(0, 7)
  const months = Array.from({ length: MONTHS }, (_, i) => shiftMonth(current, -i))
  if (month && !months.includes(month)) months.push(month)
  return (
    <label className="month-select">
      <span className="visually-hidden">Month</span>
      <select value={month ?? current} onChange={(e) => onChange(e.target.value === current ? '' : e.target.value)}>
        {months.map((m) => (
          <option key={m} value={m}>
            {monthLabel(m)}
          </option>
        ))}
      </select>
      <Icon name="chevron-down" />
    </label>
  )
}
