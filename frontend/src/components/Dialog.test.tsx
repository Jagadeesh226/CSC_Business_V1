import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { Dialog } from './Dialog'

const outside = () => document.querySelector('.dialog-backdrop') as HTMLElement
const question = () => screen.queryByRole('alertdialog', { name: 'Close this?' })

function open(props: Partial<Parameters<typeof Dialog>[0]> = {}, children: ReactNode = <Fields />) {
  const onClose = vi.fn()
  render(
    <Dialog title="Add vehicle" onClose={onClose} {...props}>
      {children}
    </Dialog>,
  )
  return onClose
}

/** One of each kind, as the forms in the app have them. */
function Fields() {
  const [text, setText] = useState('from the server')
  return (
    <form>
      <input aria-label="Name" value={text} onChange={(e) => setText(e.target.value)} />
      <select aria-label="Category" defaultValue="">
        <option value="">Choose</option>
        <option value="car">Car</option>
      </select>
      <input type="checkbox" aria-label="Agree" />
      <input type="file" aria-label="Document" />
      <button type="button">Cancel</button>
    </form>
  )
}

describe('a click outside a window', () => {
  it('closes it when nothing was typed', async () => {
    const onClose = open()
    await userEvent.click(screen.getByText('Add vehicle'))
    await userEvent.click(screen.getByLabelText('Name'))
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(outside())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(question()).toBeNull()
  })

  it('asks first when something was typed, and keeps it', async () => {
    const onClose = open()
    await userEvent.type(screen.getByLabelText('Name'), '!')
    await userEvent.click(outside())
    expect(onClose).not.toHaveBeenCalled()
    expect(question()?.textContent).toContain('What you typed is not saved yet.')
    expect(document.activeElement?.textContent).toBe('Keep editing')
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(question()).toBeNull()
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('from the server!')
    // Back in the same field: Escape and Tab go on working.
    expect(document.activeElement).toBe(screen.getByLabelText('Name'))
    await userEvent.click(outside())
    await userEvent.click(screen.getByRole('button', { name: 'Close without saving' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('goes back to the form with Escape, which does not close both', async () => {
    const onClose = open()
    await userEvent.type(screen.getByLabelText('Name'), '!')
    await userEvent.click(outside())
    await userEvent.keyboard('{Escape}')
    expect(question()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a choice in a list', () => userEvent.selectOptions(screen.getByLabelText('Category'), 'car')],
    ['a tick', () => userEvent.click(screen.getByLabelText('Agree'))],
    ['a tick in a browser that does not focus it', async () => void fireEvent.click(screen.getByLabelText('Agree'))],
    ['a file', () => userEvent.upload(screen.getByLabelText('Document'), new File(['x'], 'rc.pdf'))],
  ])('asks after %s too', async (_, change) => {
    const onClose = open()
    await change()
    await userEvent.click(outside())
    expect(question()).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('does not ask when the field is back as it was, or gone', async () => {
    const onClose = open()
    await userEvent.type(screen.getByLabelText('Name'), '!{Backspace}')
    await userEvent.click(outside())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not close when the press began inside, as when selecting text', async () => {
    const onClose = open()
    fireEvent.mouseDown(screen.getByLabelText('Name'))
    fireEvent.mouseUp(outside())
    fireEvent.click(outside())
    expect(onClose).not.toHaveBeenCalled()
  })

  it('stays open while saving, also with Escape', async () => {
    const onClose = open({ busy: true })
    await userEvent.type(screen.getByLabelText('Name'), '!')
    await userEvent.click(outside())
    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    expect(question()).toBeNull()
  })

  it('asks when it would stop something', async () => {
    const onClose = open({ running: 'The challans are still being looked up.' }, <p>Wait</p>)
    await userEvent.click(outside())
    expect(question()?.textContent).toContain('still being looked up')
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('never asks for a search', async () => {
    const onClose = open({ nothingToLose: true })
    await userEvent.type(screen.getByLabelText('Name'), 'asha')
    await userEvent.click(outside())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
