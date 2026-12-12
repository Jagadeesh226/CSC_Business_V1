import { createPortal } from 'react-dom'
import { describe, expect, it } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '../test/utils'
import { ClickableRow } from './ClickableRow'

function Table() {
  return (
    <table>
      <tbody>
        <ClickableRow to="/open">
          <td>cell text</td>
          <td>
            {createPortal(<button type="button">in portal</button>, document.body)}
            {createPortal(<p>portal text</p>, document.body)}
          </td>
        </ClickableRow>
      </tbody>
    </table>
  )
}

describe('ClickableRow', () => {
  it('opens on a click in the row', async () => {
    const { router } = renderWithProviders(<Table />, '/start')
    await userEvent.click(screen.getByText('cell text'))
    expect(router.state.location.pathname).toBe('/open')
  })

  it('ignores clicks that come from a portal rendered inside the row', async () => {
    const { router } = renderWithProviders(<Table />, '/start')
    await userEvent.click(screen.getByText('portal text'))
    await userEvent.click(screen.getByRole('button', { name: 'in portal' }))
    expect(router.state.location.pathname).toBe('/start')
  })

  it('does not open on the second click of a double-click', () => {
    const { router } = renderWithProviders(<Table />, '/start')
    fireEvent.click(screen.getByText('cell text'), { detail: 2 })
    expect(router.state.location.pathname).toBe('/start')
  })
})
