import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { useLogout, useMe } from '../auth/useAuth'
import { CENTRE_NAME } from '../config'
import { NAV_GROUPS, NEW_JOB_ITEM, type NavItem } from '../nav'
import { Icon } from './Icon'
import { CommandPalette } from './CommandPalette'
import { NotificationBell } from './NotificationBell'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export function AppShell() {
  const me = useMe()
  const logout = useLogout()
  const location = useLocation()
  // Menus are tied to the page they were opened on, so they close on navigation.
  const [navOpenAt, setNavOpenAt] = useState<string | null>(null)
  const [menuOpenAt, setMenuOpenAt] = useState<string | null>(null)
  const navOpen = navOpenAt === location.pathname
  const menuOpen = menuOpenAt === location.pathname
  const setNavOpen = (fn: (v: boolean) => boolean) => setNavOpenAt(fn(navOpen) ? location.pathname : null)
  const setMenuOpen = (open: boolean | ((v: boolean) => boolean)) =>
    setMenuOpenAt((typeof open === 'function' ? open(menuOpen) : open) ? location.pathname : null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLButtonElement>(null)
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

  const user = me.data
  if (!user) return null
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
    <NavLink to={i.to} end className={className}>
      <Icon name={i.icon} />
      <span>{!isAdmin && i.employeeLabel ? i.employeeLabel : i.label}</span>
    </NavLink>
  )

  return (
    <>
    <div className="shell" inert={paletteOpen}>
      <a href="#main" className="skip-link">
        Skip to main content
      </a>
      <header className="header">
        <button
          type="button"
          className="btn nav-toggle"
          aria-expanded={navOpen}
          aria-controls="main-nav"
          onClick={() => setNavOpen((v) => !v)}
        >
          Menu
        </button>
        <span className="centre-name">{CENTRE_NAME}</span>
        <button type="button" className="btn" ref={searchRef}
          onClick={openPalette}>
          <Icon name="search" />
          Search<span className="visually-hidden"> customers, jobs and vehicles</span>
          <small className="shortcut-hint" aria-hidden="true">{isMac ? '⌘K' : 'Ctrl+K'}</small>
        </button>
        <NotificationBell />
        <div className="user-menu" ref={menuRef}>
          <button
            type="button"
            className="btn"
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
              <p className="hint" style={{ margin: '0 8px' }}>
                Signed in as {user.name} ({roleLabel})
              </p>
              <Link className="btn" to="/change-password">
                Change password
              </Link>
              <button type="button" className="btn" disabled={logout.isPending} onClick={() => logout.mutate()}>
                Sign out
              </button>
            </div>
          )}
        </div>
      </header>
      <div className="shell-body">
        <nav id="main-nav" className="nav" aria-label="Main" data-open={navOpen}>
          <p className="nav-new-job">{renderLink(NEW_JOB_ITEM, 'nav-new-job-link')}</p>
          {NAV_GROUPS.filter((g) => !g.adminOnly || isAdmin).map((g) => (
            <div key={g.heading} role="group" aria-labelledby={`nav-${g.heading}`} className="nav-group">
              <p className="nav-heading" id={`nav-${g.heading}`}>
                {g.heading}
              </p>
              <ul>
                {g.items.map((i) => (
                  <li key={i.to}>{renderLink(i)}</li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <main id="main" className="content" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
    {paletteOpen && <CommandPalette onClose={closePalette} />}
    </>
  )
}
