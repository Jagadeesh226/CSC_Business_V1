import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { useLogout, useMe } from '../auth/useAuth'
import { CENTRE_NAME } from '../config'
import { MORE_ITEMS, NEW_JOB_ITEM, PRIMARY_TABS, areaFor, isWithin, itemsFor, type NavItem } from '../nav'
import { BackContext, useBackTrail } from '../lib/backTrail'
import { useScrollMemory } from '../lib/scrollMemory'
import { useIsPhone } from '../lib/useMediaQuery'
import { useOverflowHint } from '../lib/useOverflowHint'
import { BackButton } from './BackButton'
import { Icon } from './Icon'
import { CommandPalette } from './CommandPalette'
import { NotificationBell } from './NotificationBell'
import { PhoneNav } from './PhoneNav'
import { SnowChoices, SnowToggle } from './SnowSwitch'
import { ThemeChoices, ThemeToggle } from './ThemeSwitch'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export function AppShell() {
  const me = useMe()
  const logout = useLogout()
  const location = useLocation()
  const isPhone = useIsPhone()
  const back = useBackTrail()
  useScrollMemory()
  // Menus are tied to the page they were opened on, so they close on navigation.
  const [moreOpenAt, setMoreOpenAt] = useState<string | null>(null)
  const moreOpen = moreOpenAt === location.pathname
  const moreRef = useRef<HTMLLIElement>(null)
  const moreToggleRef = useRef<HTMLButtonElement>(null)
  const [menuOpenAt, setMenuOpenAt] = useState<string | null>(null)
  const menuOpen = menuOpenAt === location.pathname
  const setMenuOpen = (open: boolean | ((v: boolean) => boolean)) =>
    setMenuOpenAt((typeof open === 'function' ? open(menuOpen) : open) ? location.pathname : null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLButtonElement>(null)
  const [tabsEl, setTabsEl] = useState<HTMLDivElement | null>(null)
  const tabsHint = useOverflowHint(tabsEl)
  const openerRef = useRef<HTMLElement | null>(null)
  const restoreRef = useRef(false)

  // Remember who opened the palette before the page goes inert.
  const openPalette = () => {
    const active = document.activeElement
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null
    setPaletteOpen(true)
  }
  const closePalette = ({ restoreFocus }: { restoreFocus: boolean }) => {
    restoreRef.current = restoreFocus
    setPaletteOpen(false)
  }
  // Runs after the shell is no longer inert, so focus() can succeed.
  useLayoutEffect(() => {
    if (paletteOpen || !restoreRef.current) return
    restoreRef.current = false
    const opener = openerRef.current
    const target = opener?.isConnected ? opener : searchRef.current
    target?.focus()
  }, [paletteOpen])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        openPalette()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpenAt(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpenAt(null)
        toggleRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  useEffect(() => {
    if (!moreOpen) return
    const onDown = (e: MouseEvent) => {
      if (!moreRef.current?.contains(e.target as Node)) setMoreOpenAt(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreOpenAt(null)
        moreToggleRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [moreOpen])

  // Where the tabs do not all fit (tablets), the open one is brought to the middle.
  useEffect(() => {
    tabsEl?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
  }, [tabsEl, location.pathname])

  const user = me.data
  if (!user) return null
  const onMorePage = isWithin(MORE_ITEMS, location.pathname)
  const isAdmin = user.role === 'admin'
  const roleLabel = isAdmin ? 'Admin' : 'Employee'
  const initials =
    user.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('') || '?'

  const renderLink = (i: NavItem, className?: string) => (
    <NavLink to={i.to} end className={className} data-area={areaFor(i.to)}>
      <Icon name={i.icon} />
      <span>{!isAdmin && i.employeeLabel ? i.employeeLabel : i.label}</span>
    </NavLink>
  )

  return (
    <BackContext value={back}>
    <div className="shell" inert={paletteOpen} data-area={areaFor(location.pathname)}>
      <a href="#main" className="skip-link">
        Skip to main content
      </a>
      <header className="header">
        {isPhone && back.to !== null && <BackButton className="btn header-back" iconOnly />}
        <Link to="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="layers" />
          </span>
          <span className="centre-name">{CENTRE_NAME}</span>
        </Link>
        <button type="button" className="btn header-search" ref={searchRef}
          onClick={openPalette}>
          <Icon name="search" />
          <span className="header-btn-text">Search</span>{' '}<span className="visually-hidden">customers, jobs and vehicles</span>
          <kbd className="shortcut-hint" aria-hidden="true">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        {!isPhone && <SnowToggle />}
        {!isPhone && <ThemeToggle />}
        <NotificationBell />
        <div className="user-menu" ref={menuRef}>
          <button
            type="button"
            className="btn user-chip"
            aria-expanded={menuOpen}
            aria-controls="user-menu"
            ref={toggleRef}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span className="avatar" aria-hidden="true">
              {initials}
            </span>
            <span className="user-label">{user.name}</span>
            <span className="role-label"> ({roleLabel})</span>
          </button>
          {menuOpen && (
            <div className="menu-list" id="user-menu">
              <p className="menu-who">
                <strong>{user.name}</strong>
                <span>{roleLabel}</span>
              </p>
              <Link className="btn" to="/change-password">
                Change password
              </Link>
              <button type="button" className="btn" disabled={logout.isPending} onClick={() => logout.mutate()}>
                Sign out
              </button>
              <ThemeChoices />
              <SnowChoices />
            </div>
          )}
        </div>
      </header>
      {!isPhone && (
        <nav id="main-nav" className="nav" aria-label="Main">
          <BackButton className="nav-back" />
          {/* The tabs scroll sideways when they do not fit (tablets); a fade shows there are more. */}
          <div
            className="nav-scroll"
            ref={setTabsEl}
            data-more-left={tabsHint.left || undefined}
            data-more-right={tabsHint.right || undefined}
          >
            <ul className="nav-tabs">
              {itemsFor(PRIMARY_TABS, isAdmin).map((i) => (
                <li key={i.to}>{renderLink(i)}</li>
              ))}
            </ul>
          </div>
          <ul className="nav-end">
            <li
              className="nav-more"
              ref={moreRef}
              onBlur={(e) => {
                // Keyboard focus moved out of the menu: close it, leaving focus where it went.
                if (moreOpen && !e.currentTarget.contains(e.relatedTarget as Node | null)) setMoreOpenAt(null)
              }}
            >
              <button
                type="button"
                className="nav-more-toggle"
                data-current={onMorePage || undefined}
                aria-current={onMorePage ? 'true' : undefined}
                aria-expanded={moreOpen}
                aria-controls="more-menu"
                ref={moreToggleRef}
                onClick={() => setMoreOpenAt(moreOpen ? null : location.pathname)}
              >
                More
                <Icon name="chevron-down" />
              </button>
              {moreOpen && (
                <ul className="nav-more-list" id="more-menu">
                  {itemsFor(MORE_ITEMS, isAdmin).map((i) => (
                    <li key={i.to}>{renderLink(i)}</li>
                  ))}
                </ul>
              )}
            </li>
            <li className="nav-new-job">{renderLink(NEW_JOB_ITEM, 'nav-new-job-link')}</li>
          </ul>
        </nav>
      )}
      <div className="shell-body">
        <main id="main" className="content" tabIndex={-1}>
          {/* A new key on each route change, so the page fades in every time (CSS: .page). */}
          <div className="page" key={location.pathname}>
            <Outlet />
          </div>
        </main>
      </div>
      {isPhone && <PhoneNav isAdmin={isAdmin} />}
    </div>
    {paletteOpen && <CommandPalette onClose={closePalette} />}
    </BackContext>
  )
}
