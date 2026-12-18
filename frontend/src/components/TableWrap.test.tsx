import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TableWrap } from './TableWrap'
import { stubViewport } from '../test/utils'

afterEach(() => vi.unstubAllGlobals())

function Rows({ names, layout }: { names: string[]; layout?: 'cards' | 'scroll' }) {
  return (
    <TableWrap layout={layout}>
      <table>
        <caption>Test people</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Mobile number</th>
          </tr>
        </thead>
        <tbody>
          {names.map((n) => (
            <tr key={n}>
              <th scope="row">{n}</th>
              <td>9000000000</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}

describe('TableWrap', () => {
  it('on narrow screens labels every cell with its column name, including rows that arrive later', async () => {
    stubViewport(true)
    const { rerender } = render(<Rows names={['Test Person A']} />)
    expect(screen.getByText('Test Person A').getAttribute('data-label')).toBe('Name')
    rerender(<Rows names={['Test Person A', 'Test Person B']} />)
    // The MutationObserver callback runs as a microtask.
    await Promise.resolve()
    expect(screen.getByText('Test Person B').getAttribute('data-label')).toBe('Name')
    expect(screen.getAllByText('9000000000').map((c) => c.getAttribute('data-label'))).toEqual(['Mobile number', 'Mobile number'])
    expect(screen.getByRole('table').closest('.table-wrap')?.getAttribute('data-layout')).toBe('cards')
  })

  it('keeps the table roles on the cards, so screen readers still announce rows and columns', () => {
    stubViewport(true)
    render(<Rows names={['Test Person A']} />)
    const table = screen.getByRole('table')
    expect(table.getAttribute('role')).toBe('table')
    expect(table.querySelector('thead')?.getAttribute('role')).toBe('rowgroup')
    expect(table.querySelector('tbody')?.getAttribute('role')).toBe('rowgroup')
    expect(Array.from(table.querySelectorAll('tr')).map((r) => r.getAttribute('role'))).toEqual(['row', 'row'])
    expect(Array.from(table.querySelectorAll('thead th')).map((c) => c.getAttribute('role'))).toEqual(['columnheader', 'columnheader'])
    expect(screen.getByText('Test Person A').getAttribute('role')).toBe('rowheader')
    expect(screen.getByText('9000000000').getAttribute('role')).toBe('cell')
    expect(screen.getByRole('rowheader', { name: 'Test Person A' })).toBeTruthy()
  })

  it('does nothing to record tables on wide screens, where they are plain tables', () => {
    stubViewport(false)
    render(<Rows names={['Test Person A']} />)
    expect(screen.getByText('Test Person A').hasAttribute('data-label')).toBe(false)
    expect(screen.getByRole('table').hasAttribute('role')).toBe(false)
  })

  it('leaves grid-shaped tables alone: they stay tables and scroll sideways', () => {
    stubViewport(true)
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

  it('when it scrolls sideways, is a focusable region named by the table caption', () => {
    const wide = (el: HTMLElement, value: number) => (el.classList?.contains('table-wrap') ? value : 0)
    const scrollWidth = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return wide(this, 600)
    })
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return wide(this, 300)
    })
    try {
      render(<Rows names={['Test Person A']} layout="scroll" />)
      const region = screen.getByRole('region', { name: 'Test people' })
      expect(region.getAttribute('tabindex')).toBe('0')
      expect(region.closest('.table-frame')?.hasAttribute('data-more-right')).toBe(true)
    } finally {
      scrollWidth.mockRestore()
      clientWidth.mockRestore()
    }
  })
})
