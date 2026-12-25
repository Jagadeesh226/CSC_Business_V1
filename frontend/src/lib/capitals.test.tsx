import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { capitals, fieldText, vehicleSearchText } from './capitals'

type Read = typeof capitals
function Box({ read }: { read: Read }) {
  const [v, setV] = useState('')
  return <input aria-label="box" value={v} onChange={(e) => setV(read(e))} />
}
const box = () => screen.getByLabelText('box') as HTMLInputElement

describe('capitals', () => {
  it('types a vehicle number in capitals without Shift', async () => {
    render(<Box read={capitals} />)
    await userEvent.type(box(), 'ga 07 ab 1234')
    expect(box().value).toBe('GA 07 AB 1234')
  })

  it('keeps the cursor when a letter in the middle is corrected', async () => {
    render(<Box read={capitals} />)
    await userEvent.type(box(), 'ga07b1234')
    await userEvent.type(box(), 'xy', { initialSelectionStart: 4, initialSelectionEnd: 4 })
    expect(box().value).toBe('GA07XYB1234')
    expect(box().selectionStart).toBe(6)
  })

  it('also changes pasted text', async () => {
    render(<Box read={capitals} />)
    await userEvent.click(box())
    await userEvent.paste('ga07ab1234')
    expect(box().value).toBe('GA07AB1234')
  })

  it.each([
    ['ga07', 'GA07'],
    ['ga 07 ab', 'GA 07 AB'],
    ['ga-07', 'GA-07'],
    ['ravi kumar', 'ravi kumar'],
    ['ga', 'ga'],
    ['9000000001', '9000000001'],
  ])('a search for %s shows %s', async (typed, shown) => {
    render(<Box read={vehicleSearchText} />)
    await userEvent.type(box(), typed)
    expect(box().value).toBe(shown)
  })

  it.each([
    ['registration_number', 'GA07'],
    ['chassis_number', 'GA07'],
    ['engine_number', 'GA07'],
    ['owner_name', 'ga07'],
  ])('a value read for %s becomes %s', async (key, shown) => {
    render(<Box read={(e) => fieldText(key, e)} />)
    await userEvent.type(box(), 'ga07')
    expect(box().value).toBe(shown)
  })
})
