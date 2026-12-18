import { describe, expect, it } from 'vitest'
import { labelTableCells } from './tableCards'
import { overflowSides } from './useOverflowHint'

function table(html: string): HTMLTableElement {
  const wrap = document.createElement('div')
  wrap.innerHTML = html
  return wrap.querySelector('table') as HTMLTableElement
}

describe('labelTableCells (tables shown as cards on narrow screens)', () => {
  it('copies each column name onto every body cell, row headers included', () => {
    const t = table(`<table>
      <thead><tr><th scope="col">Job</th><th scope="col">  Due
        date </th><th scope="col">Status</th></tr></thead>
      <tbody>
        <tr><th scope="row">JOB-1</th><td>15-12-2026</td><td>Pending</td></tr>
        <tr><td>JOB-2</td><td>16-12-2026</td><td>Completed</td></tr>
      </tbody></table>`)
    labelTableCells(t)
    const labels = Array.from(t.tBodies[0].rows).map((r) => Array.from(r.cells).map((c) => c.getAttribute('data-label')))
    expect(labels).toEqual([
      ['Job', 'Due date', 'Status'],
      ['Job', 'Due date', 'Status'],
    ])
  })

  it('leaves a cell that spans several columns (a detail or totals row) unlabelled, and keeps counting columns after it', () => {
    const t = table(`<table>
      <thead><tr><th>Type</th><th>Description</th><th>Amount</th></tr></thead>
      <tbody><tr><td colspan="3">Details for this customer</td></tr></tbody>
      <tfoot><tr><th scope="row" colspan="2">Total</th><td>100.00</td></tr></tfoot></table>`)
    labelTableCells(t)
    expect(t.tBodies[0].rows[0].cells[0].hasAttribute('data-label')).toBe(false)
    const foot = t.tFoot!.rows[0].cells
    expect(foot[0].hasAttribute('data-label')).toBe(false)
    expect(foot[1].getAttribute('data-label')).toBe('Amount')
  })

  it('does nothing without a header row, and updates labels when the header changes', () => {
    const plain = table('<table><tbody><tr><td>1</td></tr></tbody></table>')
    labelTableCells(plain)
    expect(plain.rows[0].cells[0].hasAttribute('data-label')).toBe(false)

    const t = table('<table><thead><tr><th>Old</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>')
    labelTableCells(t)
    t.tHead!.rows[0].cells[0].textContent = 'New'
    labelTableCells(t)
    expect(t.tBodies[0].rows[0].cells[0].getAttribute('data-label')).toBe('New')
  })
})

describe('labelTableCells roles', () => {
  it('sets explicit table roles (the card CSS would otherwise hide them from VoiceOver)', () => {
    const t = table(`<table>
      <thead><tr><th>Type</th><th>Amount</th></tr></thead>
      <tbody><tr><th>Fee</th><td>1.00</td></tr></tbody>
      <tfoot><tr><th colspan="1">Total</th><td>1.00</td></tr></tfoot></table>`)
    labelTableCells(t)
    expect(t.getAttribute('role')).toBe('table')
    expect([t.tHead, t.tBodies[0], t.tFoot].map((g) => g?.getAttribute('role'))).toEqual(['rowgroup', 'rowgroup', 'rowgroup'])
    expect(Array.from(t.rows).map((r) => Array.from(r.cells).map((c) => c.getAttribute('role')))).toEqual([
      ['columnheader', 'columnheader'],
      ['rowheader', 'cell'],
      ['rowheader', 'cell'],
    ])
  })
})

describe('overflowSides (the fade that says a table or the tab row scrolls)', () => {
  it('reports which sides hide content', () => {
    expect(overflowSides({ scrollLeft: 0, scrollWidth: 300, clientWidth: 300 })).toEqual({ left: false, right: false })
    expect(overflowSides({ scrollLeft: 0, scrollWidth: 600, clientWidth: 300 })).toEqual({ left: false, right: true })
    expect(overflowSides({ scrollLeft: 150, scrollWidth: 600, clientWidth: 300 })).toEqual({ left: true, right: true })
    expect(overflowSides({ scrollLeft: 300, scrollWidth: 600, clientWidth: 300 })).toEqual({ left: true, right: false })
    // Sub-pixel widths from page zoom do not count as more to see.
    expect(overflowSides({ scrollLeft: 0, scrollWidth: 300.5, clientWidth: 300 })).toEqual({ left: false, right: false })
  })
})
