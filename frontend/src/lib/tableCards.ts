/**
 * On phones a record table is shown as a stack of cards: each row a card, each
 * cell with its column name above it. The names come from the table's own
 * header row, copied onto every body cell as data-label (CSS shows them).
 * A cell that spans several columns (a totals row, an expanded detail row)
 * gets no label: it is shown full width.
 */
export function labelTableCells(table: HTMLTableElement): void {
  const headRow = table.tHead?.rows[0]
  if (!headRow) return
  const names: string[] = []
  for (const cell of Array.from(headRow.cells)) {
    const name = (cell.textContent ?? '').replace(/\s+/g, ' ').trim()
    for (let i = 0; i < Math.max(1, cell.colSpan); i++) names.push(name)
  }
  const rows = [...Array.from(table.tBodies).flatMap((b) => Array.from(b.rows)), ...Array.from(table.tFoot?.rows ?? [])]
  for (const row of rows) {
    let col = 0
    for (const cell of Array.from(row.cells)) {
      const name = cell.colSpan > 1 ? '' : (names[col] ?? '')
      if (cell.getAttribute('data-label') !== name) {
        if (name) cell.setAttribute('data-label', name)
        else cell.removeAttribute('data-label')
      }
      col += Math.max(1, cell.colSpan)
    }
  }
}
