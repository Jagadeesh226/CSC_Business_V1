import { useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { BOTTOM_TABS, NEW_JOB_ITEM, areaFor, isWithin, phoneMoreItems, type NavItem } from '../nav'
import { Dialog } from './Dialog'
import { Icon } from './Icon'

/**
 * Phone navigation: a bar along the bottom of the screen (thumb reach) with the
 * most used areas and New Job in the middle; "More" opens a sheet with the rest.
 */
export function PhoneNav({ isAdmin }: { isAdmin: boolean }) {
  const location = useLocation()
  // The sheet belongs to the page it was opened on, so it closes on navigation.
  const [openAt, setOpenAt] = useState<string | null>(null)
  const open = openAt === location.pathname
  const moreItems = phoneMoreItems(isAdmin)
  const onMorePage = isWithin(moreItems, location.pathname)
  const label = (i: NavItem) => (!isAdmin && i.employeeLabel ? i.employeeLabel : i.label)

  const tab = (i: NavItem, className = 'bottom-nav-link') => (
    <NavLink to={i.to} end className={className} data-area={areaFor(i.to)}>
      <Icon name={i.icon} />
      <span>{label(i)}</span>
    </NavLink>
  )
  const [home, customers, jobs, vehicles] = BOTTOM_TABS

  return (
    <>
      <nav className="bottom-nav" aria-label="Main">
        <ul>
          <li>{tab(home)}</li>
          <li>{tab(customers)}</li>
          <li className="bottom-nav-new">{tab(NEW_JOB_ITEM, 'bottom-nav-link bottom-nav-new-link')}</li>
          <li>{tab(jobs)}</li>
          <li>{tab(vehicles)}</li>
          <li>
            <button
              type="button"
              className="bottom-nav-link"
              aria-haspopup="dialog"
              aria-expanded={open}
              data-current={onMorePage || undefined}
              onClick={() => setOpenAt(open ? null : location.pathname)}
            >
              <Icon name="more" />
              <span>More</span>
            </button>
          </li>
        </ul>
      </nav>
      {open && (
        <Dialog title="More" onClose={() => setOpenAt(null)} className="dialog-sheet" dismissOnBackdrop>
          <ul className="sheet-links">
            {moreItems.map((i) => (
              <li key={i.to}>
                <NavLink to={i.to} end data-area={areaFor(i.to)} onClick={() => setOpenAt(null)}>
                  <Icon name={i.icon} />
                  <span>{label(i)}</span>
                </NavLink>
              </li>
            ))}
          </ul>
          <button type="button" className="btn sheet-close" onClick={() => setOpenAt(null)}>
            <Icon name="close" />
            Close
          </button>
        </Dialog>
      )}
    </>
  )
}
