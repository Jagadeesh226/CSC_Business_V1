import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SHOW_MS, SuggestBox } from './SuggestBox'
import { PHONE_QUERY } from '../lib/useMediaQuery'
import { stubViewport } from '../test/utils'

const OPTIONS = ['One.', 'Two.', 'Three.']
function Box() {
  const [value, setValue] = useState('')
  return (
    <SuggestBox inputId="box" options={OPTIONS} value={value} onPick={setValue} maxLength={100}>
      <textarea id="box" aria-label="Notes" value={value} onChange={(e) => setValue(e.target.value)} />
    </SuggestBox>
  )
}
const showing = () => document.querySelector('.suggest-rest')?.textContent
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shows one phrase at a time, then the next, and starts again', () => {
  render(<Box />)
  expect(showing()).toBe('One.')
  wait(SHOW_MS - 1)
  expect(showing()).toBe('One.')
  wait(1)
  expect(showing()).toBe('Two.')
  wait(SHOW_MS)
  expect(showing()).toBe('Three.')
  wait(SHOW_MS)
  expect(showing()).toBe('One.')
})

it('fills in the phrase that is showing when Tab is pressed', () => {
  render(<Box />)
  wait(SHOW_MS)
  fireEvent.keyDown(screen.getByLabelText('Notes'), { key: 'Tab' })
  expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('Two.')
  expect(showing()).toBeUndefined()
})

it('has no button on a computer', () => {
  render(<Box />)
  expect(showing()).toBe('One.')
  expect(screen.queryByRole('button')).toBeNull()
})

it.each([PHONE_QUERY, '(pointer: coarse)'])('has a Use button where there is no Tab key: %s', (screenIs) => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === screenIs, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
  render(<Box />)
  expect(screen.getByRole('button').textContent).toBe('Use')
  fireEvent.click(screen.getByRole('button', { name: 'Use suggestion: One.' }))
  expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('One.')
  expect(screen.queryByRole('button')).toBeNull()
})

it('holds still while the pointer is on the button', () => {
  stubViewport(true)
  render(<Box />)
  fireEvent.pointerEnter(screen.getByRole('button'))
  wait(SHOW_MS * 3)
  expect(showing()).toBe('One.')
  fireEvent.pointerLeave(screen.getByRole('button'))
  wait(SHOW_MS)
  expect(showing()).toBe('Two.')
})
