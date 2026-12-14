import type { MouseEvent, ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { isPlainRowClick } from '../lib/rowClick'

/**
 * A table row that opens `to` when clicked anywhere. The row must still hold a
 * real <Link> to the same place: that is what keyboard, screen-reader and
 * middle-click users use. Clicks on inner links, buttons and fields are left
 * alone, and so is a click that ends a text selection.
 */
export function ClickableRow({ to, children, id }: { to?: string; children: ReactNode; id?: string }) {
  const navigate = useNavigate()
  const onClick = (e: MouseEvent<HTMLTableRowElement>) => {
    if (!to || !isPlainRowClick(e)) return
    navigate(to)
  }
  return (
    <tr id={id} className={to ? 'row-link' : undefined} onClick={onClick}>
      {children}
    </tr>
  )
}
