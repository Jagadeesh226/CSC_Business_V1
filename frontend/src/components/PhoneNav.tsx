import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { BOTTOM_TABS, NEW_JOB_ITEM, areaFor, currentTab, isWithin, phoneMoreItems, type NavItem } from '../nav'
import { useTyping } from '../lib/useTyping'
import { Dialog } from './Dialog'
import { Icon } from './Icon'

/** Puts keyboard focus on the new page's heading (or the main area) after a page change. */
function focusMainHeading() {
  const main = document.getElementById('main')
  const heading = main?.querySelector<HTMLElement>('h1') ?? main
  if (!heading) return
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1')
  heading.focus()
}

/**
 * Phone navigation: a bar along the bottom of the screen (thumb reach) with the
 * most used areas and New Job in the middle; "More" opens a sheet with the rest.
 * The bar steps aside while the on-screen keyboard is up.
 */
export function PhoneNav({ isAdmin }: { isAdmin: boolean }) {
  const location = useLocation()
  // The sheet belongs to the page it was opened on, so it closes on navigation.
  const [openAt, setOpenAt] = useState<string | null>(null)
  const open = openAt === location.pathname
  const typing = useTyping()
  // Set when a link in the sheet was chosen: focus then goes to the new page, not back to More.
  const [focusPage, setFocusPage] = useState(0)
  const leftByLink = useRef(false)
  const moreItems = phoneMoreItems(isAdmin)
  const onMorePage = isWithin(moreItems, location.pathname)
  const label = (i: NavItem) => (!isAdmin && i.employeeLabel ? i.employeeLabel : i.label)
  const [home, customers, jobs, vehicles] = BOTTOM_TABS
  // The tab for this page, detail pages included (/customers/12 is Customers; /jobs/new is New Job).
  const current = currentTab([...BOTTOM_TABS, NEW_JOB_ITEM], location.pathname)

  useEffect(() => {
    if (focusPage === 0) return
    // After the new page has rendered.
    const t = window.setTimeout(focusMainHeading, 0)
    return () => window.clearTimeout(t)
  }, [focusPage])

  const tab = (i: NavItem, className = 'bottom-nav-link') => (
    <Link to={i.to} className={className} data-area={areaFor(i.to)} aria-current={current === i ? 'page' : undefined}>
      <Icon name={i.icon} />
      <span>{label(i)}</span>
    </Link>
  )

  return (
    <>
      <nav className="bottom-nav" aria-label="Main" hidden={typing}>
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
              aria-current={onMorePage ? 'true' : undefined}
              data-current={onMorePage || undefined}
              onClick={() => {
                leftByLink.current = false
                setOpenAt(open ? null : location.pathname)
              }}
            >
              <Icon name="more" />
              <span>More</span>
            </button>
          </li>
        </ul>
      </nav>
      {open && (
        <Dialog
          title="More"
          onClose={() => setOpenAt(null)}
          className="dialog-sheet"
          dismissOnBackdrop
          shouldRestoreFocus={() => !leftByLink.current}
        >
          <ul className="sheet-links">
            {moreItems.map((i) => (
              <li key={i.to}>
                <Link
                  to={i.to}
                  data-area={areaFor(i.to)}
                  aria-current={isWithin([i], location.pathname) ? 'page' : undefined}
                  onClick={() => {
                    leftByLink.current = true
                    setOpenAt(null)
                    setFocusPage((n) => n + 1)
                  }}
                >
                  <Icon name={i.icon} />
                  <span>{label(i)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="btn sheet-close"
            onClick={() => {
              leftByLink.current = false
              setOpenAt(null)
            }}
          >
            <Icon name="close" />
            Close
          </button>
        </Dialog>
      )}
    </>
  )
}
