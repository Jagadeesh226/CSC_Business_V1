import type { ComponentProps } from 'react'
import { fullYear } from '../lib/dates'
import { EARLIEST, LATEST } from '../lib/period'

type Props = Omit<ComponentProps<'input'>, 'type' | 'value' | 'onChange' | 'min' | 'max'> & {
  /** YYYY-MM-DD, or empty. */
  value: string
  onChange: (value: string) => void
  min?: string
  max?: string
}

/** A date. A year typed with two digits is completed when the person leaves the field. */
export function DateInput({ value, onChange, min = EARLIEST, max = LATEST, onBlur, ...rest }: Props) {
  return (
    <input
      {...rest}
      type="date"
      min={min}
      max={max}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={(e) => {
        const whole = fullYear(value, max)
        if (whole !== value) onChange(whole)
        onBlur?.(e)
      }}
    />
  )
}
