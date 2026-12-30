import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HANDHELD_QUERY } from '../lib/useMediaQuery'
import { customer, customerSummary, page } from '../test/fixtures'
import { emptyDashboard, emptyQueue, employeeUser, jsonResponse, renderApp, stubFetch, stubViewport } from '../test/utils'

const user = userEvent.setup()
beforeEach(() => sessionStorage.clear())
afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

const routes = {
  'GET /api/v1/auth/me': employeeUser,
  'GET /api/v1/dashboard': emptyDashboard,
  'GET /api/v1/work-queue': emptyQueue,
  'GET /api/v1/customers': page([customerSummary]),
  'GET /api/v1/customers/7': customer,
  'GET /api/v1/customers/7/documents': [],
  'GET /api/v1/customers/7/photo': jsonResponse(404, { detail: 'No picture' }),
  'GET /api/v1/jobs': page([]),
  'GET /api/v1/vehicles': page([]),
  'POST /api/v1/auth/logout': jsonResponse(200, {}),
}
const back = () => within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Back/ }) as HTMLButtonElement

describe('Back', () => {
  it('returns to the page the person came from, as they left it', async () => {
    stubFetch(routes)
    const { router } = renderApp('/customers?q=Ravi')
    await user.click(await screen.findByRole('link', { name: 'Ravi Kumar' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/customers/7'))
    expect(back().textContent).toBe('Back')
    expect(back().getAttribute('aria-label')).toBe('Back to Customers')
    await user.click(back())
    await waitFor(() => expect(router.state.location.pathname).toBe('/customers'))
    expect(router.state.location.search).toBe('?q=Ravi')
  })

  it('opened directly: goes up to the list, then to Home, and stops there', async () => {
    stubFetch(routes)
    const { router } = renderApp('/customers/7')
    await screen.findByRole('heading', { name: 'Ravi Kumar' })
    await user.click(back())
    await waitFor(() => expect(router.state.location.pathname).toBe('/customers'))
    expect(back().getAttribute('aria-label')).toBe('Back to Home')
    await user.click(back())
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(back().disabled).toBe(true)
  })

  it('is not in the frame on a phone, which has its own Back', async () => {
    stubViewport(true)
    stubFetch(routes)
    const { router } = renderApp('/')
    await user.click(within(await screen.findByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Customers' }))
    await screen.findByRole('link', { name: 'Ravi Kumar' })
    expect(screen.queryByRole('button', { name: /^Back/ })).toBeNull()
    // The phone's own Back still works.
    await act(() => router.navigate(-1))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
  })

  it('is not in the frame on a tablet, also when it is held sideways', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === HANDHELD_QUERY, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
    stubFetch(routes)
    renderApp('/customers')
    await screen.findByRole('link', { name: 'Ravi Kumar' })
    const nav = screen.getByRole('navigation', { name: 'Main' })
    expect(within(nav).getByRole('link', { name: 'Customers' })).toBeTruthy()
    expect(within(nav).queryByRole('button', { name: /^Back/ })).toBeNull()
  })

  it('signing out forgets the pages', async () => {
    stubFetch(routes)
    renderApp('/customers')
    await screen.findByRole('link', { name: 'Ravi Kumar' })
    await waitFor(() => expect(sessionStorage.getItem('csc-back-trail')).toContain('/customers'))
    await user.click(screen.getByRole('button', { name: /Ravi Employee/ }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByRole('button', { name: 'Sign in' })
    expect(sessionStorage.getItem('csc-back-trail')).toBeNull()
  })

  it('a new page opens at its top; going back returns to the place on the page before', async () => {
    stubFetch(routes)
    renderApp('/customers')
    const link = await screen.findByRole('link', { name: 'Ravi Kumar' })
    document.documentElement.scrollTop = 420
    window.dispatchEvent(new Event('scroll'))
    await user.click(link)
    await screen.findByRole('heading', { name: 'Ravi Kumar' })
    expect(document.documentElement.scrollTop).toBe(0)
    await user.click(back())
    await screen.findByRole('link', { name: 'Ravi Kumar' })
    expect(document.documentElement.scrollTop).toBe(420)
  })
})
