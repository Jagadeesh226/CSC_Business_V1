import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyTheme, resetThemeForTests, storedChoice, THEME_KEY } from '../lib/theme'
import { adminUser, emptyDashboard, emptyQueue, renderApp, stubFetch } from '../test/utils'

type Listener = () => void
/** A matchMedia whose dark-mode answer can be flipped, like changing the device setting. */
function stubSystem(dark: boolean) {
  let matches = dark
  const listeners = new Set<Listener>()
  vi.stubGlobal('matchMedia', (q: string) => ({
    get matches() {
      return q.includes('prefers-color-scheme: dark') ? matches : false
    },
    media: q,
    addEventListener: (_: string, l: Listener) => listeners.add(l),
    removeEventListener: (_: string, l: Listener) => listeners.delete(l),
  }))
  return {
    set(next: boolean) {
      matches = next
      act(() => listeners.forEach((l) => l()))
    },
  }
}

const routes = { 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue, 'GET /api/v1/customers/birthdays': { items: [] } }
const root = document.documentElement

beforeEach(() => {
  localStorage.clear()
  resetThemeForTests()
  delete root.dataset.theme
  root.style.colorScheme = ''
})
afterEach(() => vi.unstubAllGlobals())

describe('theme', () => {
  it('follows the device setting until someone picks, and keeps following it', () => {
    const system = stubSystem(true)
    expect(storedChoice()).toBe('system')
    expect(applyTheme('system')).toBe('dark')
    expect(root.dataset.theme).toBe('dark')
    expect(root.style.colorScheme).toBe('dark')
    system.set(false)
    expect(applyTheme(storedChoice())).toBe('light')
    expect(root.dataset.theme).toBe('light')
  })

  it('the top-bar switch applies dark mode at once and remembers it', async () => {
    stubSystem(false)
    stubFetch(routes)
    renderApp('/')
    const toggle = await screen.findByRole('button', { name: 'Dark mode' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    await userEvent.click(toggle)
    expect(root.dataset.theme).toBe('dark')
    expect(root.style.colorScheme).toBe('dark')
    expect(localStorage.getItem(THEME_KEY)).toBe('dark')
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    // A later visit reads the saved choice, whatever the device says.
    resetThemeForTests()
    expect(storedChoice()).toBe('dark')
  })

  it('offers Light, Dark and Auto in the account menu; Auto forgets the choice and follows the device again', async () => {
    const system = stubSystem(false)
    localStorage.setItem(THEME_KEY, 'dark')
    applyTheme(storedChoice())
    stubFetch(routes)
    renderApp('/')
    await userEvent.click(await screen.findByRole('button', { name: /Asha Admin/ }))
    const group = screen.getByRole('group', { name: 'Theme' })
    expect((within(group).getByRole('radio', { name: 'Dark' }) as HTMLInputElement).checked).toBe(true)
    await userEvent.click(within(group).getByRole('radio', { name: 'Light' }))
    expect(root.dataset.theme).toBe('light')
    expect(localStorage.getItem(THEME_KEY)).toBe('light')
    await userEvent.click(within(group).getByRole('radio', { name: 'Auto' }))
    expect(localStorage.getItem(THEME_KEY)).toBeNull()
    expect(root.dataset.theme).toBe('light')
    system.set(true)
    expect(root.dataset.theme).toBe('dark')
  })

  it('sets the theme before the app loads, from a script file the CSP allows', () => {
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
    expect(html).toMatch(/<head>[\s\S]*<script src="\/theme-init\.js"><\/script>[\s\S]*<\/head>/)
    expect(html).not.toMatch(/<script>(?!<\/script>)/) // no inline script: script-src 'self'
    const script = readFileSync(join(process.cwd(), 'public', 'theme-init.js'), 'utf8')
    expect(script).toContain(`'${THEME_KEY}'`)
    stubSystem(true)
    new Function(script)()
    expect(root.getAttribute('data-theme')).toBe('dark')
    localStorage.setItem(THEME_KEY, 'light')
    new Function(script)()
    expect(root.getAttribute('data-theme')).toBe('light')
  })
})
