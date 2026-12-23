import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SHOW_MS, SuggestBox } from './SuggestBox'

const OPTIONS = ['One.', 'Two.', 'Three.']
function Box() {
  const [value, setValue] = useState('')
  return (
    <SuggestBox inputId="box" options={OPTIONS} value={value} onPick={setValue} maxLength={100}>
      <textarea id="box" aria-label="Notes" value={value} onChange={(e) => setValue(e.target.value)} />
    </SuggestBox>
  )
}
const showing = () => screen.getByRole('button').getAttribute('aria-label')
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('shows one phrase at a time, then the next, and starts again', () => {
  render(<Box />)
  expect(showing()).toBe('Use suggestion: One.')
  wait(SHOW_MS - 1)
  expect(showing()).toBe('Use suggestion: One.')
  wait(1)
  expect(showing()).toBe('Use suggestion: Two.')
  wait(SHOW_MS)
  expect(showing()).toBe('Use suggestion: Three.')
  wait(SHOW_MS)
  expect(showing()).toBe('Use suggestion: One.')
})

it('fills in the phrase that is showing when Tab is pressed', () => {
  render(<Box />)
  wait(SHOW_MS)
  fireEvent.keyDown(screen.getByLabelText('Notes'), { key: 'Tab' })
  expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('Two.')
  expect(screen.queryByRole('button')).toBeNull()
})

it('holds still while the mouse is on the button', () => {
  render(<Box />)
  fireEvent.pointerEnter(screen.getByRole('button'))
  wait(SHOW_MS * 3)
  expect(showing()).toBe('Use suggestion: One.')
  fireEvent.pointerLeave(screen.getByRole('button'))
  wait(SHOW_MS)
  expect(showing()).toBe('Use suggestion: Two.')
})
