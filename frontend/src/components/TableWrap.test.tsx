import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TableWrap } from './TableWrap'

function Rows({ names, layout }: { names: string[]; layout?: 'cards' | 'scroll' }) {
  return (
    <TableWrap layout={layout}>
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Mobile number</th>
          </tr>
        </thead>
        <tbody>
          {names.map((n) => (
            <tr key={n}>
              <td>{n}</td>
              <td>9000000000</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}

describe('TableWrap', () => {
  it('labels every cell with its column name for the card layout, including rows that arrive later', async () => {
    const { rerender } = render(<Rows names={['Test Person A']} />)
    expect(screen.getByText('Test Person A').getAttribute('data-label')).toBe('Name')
    rerender(<Rows names={['Test Person A', 'Test Person B']} />)
    // The MutationObserver callback runs as a microtask.
    await Promise.resolve()
    expect(screen.getByText('Test Person B').getAttribute('data-label')).toBe('Name')
    expect(screen.getAllByText('9000000000').map((c) => c.getAttribute('data-label'))).toEqual(['Mobile number', 'Mobile number'])
    expect(screen.getByRole('table').closest('.table-wrap')?.getAttribute('data-layout')).toBe('cards')
  })

  it('leaves grid-shaped tables alone: they stay tables and scroll sideways', () => {
    render(<Rows names={['Test Person A']} layout="scroll" />)
    expect(screen.getByText('Test Person A').hasAttribute('data-label')).toBe(false)
    expect(screen.getByRole('table').closest('.table-wrap')?.getAttribute('data-layout')).toBe('scroll')
  })

  it('is not a focusable region while the table fits', () => {
    render(<Rows names={['Test Person A']} layout="scroll" />)
    const wrap = screen.getByRole('table').closest('.table-wrap') as HTMLElement
    expect(wrap.hasAttribute('tabindex')).toBe(false)
    expect(screen.queryByRole('region')).toBeNull()
  })
})
