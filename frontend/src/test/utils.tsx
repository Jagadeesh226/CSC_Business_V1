import type { ReactElement } from 'react'
import { act, render, screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { vi } from 'vitest'
import { AppRoutes } from '../routes'
import { setApiHandlers } from '../lib/api'
import { CARDS_QUERY, HANDHELD_QUERY, PHONE_QUERY } from '../lib/useMediaQuery'

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>

/** Replace fetch with a handler keyed on "METHOD /path". Unknown requests fail the test. */
export function stubFetch(routes: Record<string, Handler | Response | object>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost')
    const key = `${(init.method ?? 'GET').toUpperCase()} ${url.pathname}`
    const route = routes[key]
    if (route === undefined) throw new Error(`Unexpected request: ${key}`)
    if (typeof route === 'function') return route(url, init)
    if (route instanceof Response) return route.clone()
    return jsonResponse(200, route)
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

/** A document on screen, as the server sends it. */
export const previewPicture = () => new Response('RIFF', { headers: { 'Content-Type': 'image/webp' } })

export const adminUser = {
  id: 1,
  name: 'Asha Admin',
  email: 'asha@example.com',
  role: 'admin' as const,
  is_active: true,
  must_change_password: false,
  created_at: '2026-11-01T00:00:00Z',
}
export const employeeUser = { ...adminUser, id: 2, name: 'Ravi Employee', email: 'ravi@example.com', role: 'employee' as const }

export function renderWithProviders(ui: ReactElement, path = '/') {
  setApiHandlers({})
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter([{ path: '*', element: ui }], { initialEntries: [path] })
  const result = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { ...result, client, router }
}

export function renderApp(path = '/') {
  return renderWithProviders(<AppRoutes />, path)
}

export const emptyDashboard = {
  as_of: '2026-11-28',
  scope: 'all',
  jobs: {
    open: { pending: 1 },
    due_today: 1,
    overdue: 2,
    follow_ups_due: 3,
    created_today: 0,
    completed_today: 0,
    created_this_month: 0,
    completed_this_month: 0,
    cancelled_this_month: 0,
  },
  recent_jobs: [],
  unassigned_open_jobs: null,
  workload: null,
}
export const emptyQueue = {
  as_of: '2026-11-28',
  documents_to_review: 5,
  jobs_missing_documents: 0,
  jobs_processing: 0,
  jobs_ready_to_submit: 0,
  jobs_follow_up_due: 3,
  jobs_overdue: 0,
  jobs_due_today: 0,
  vehicle_readings_to_check: 0,
  reminders_to_send: 0,
  unread_notifications: 0,
  jobs_with_balance_due: 0,
  unassigned_jobs: null,
  jobs_overpaid: null,
}

/**
 * A matchMedia that answers the phone query with `phone` (and the card-table
 * query too: phones show cards), and can be flipped like a rotation.
 */
export function stubViewport(phone: boolean) {
  let matches = phone
  const listeners = new Set<() => void>()
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query === PHONE_QUERY || query === CARDS_QUERY || query === HANDHELD_QUERY ? matches : false
    },
    media: query,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }))
  return {
    set(next: boolean) {
      matches = next
      act(() => listeners.forEach((fn) => fn()))
    },
  }
}

/** The New Job service box (a searchable combobox). */
export const serviceBox = () => screen.findByRole('combobox', { name: 'Service' }) as Promise<HTMLInputElement>

/** Opens the service list and clicks the service called `name`. */
export async function chooseService(user: UserEvent, name: string) {
  await user.click(await serviceBox())
  await user.click(await screen.findByRole('option', { name }))
}
