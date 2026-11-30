import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, emptyDashboard, emptyQueue, jsonResponse, renderApp, stubFetch } from '../test/utils'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const tooMany = (headers: Record<string, string> = { 'Retry-After': '300' }) =>
  new Response(JSON.stringify({ detail: 'Too many failed sign-in attempts. Please wait 5 minutes and try again.' }), {
    status: 429,
    headers: { 'Content-Type': 'application/json', ...headers },
  })

async function fillAndSubmit() {
  await userEvent.type(await screen.findByLabelText('Email'), 'asha@example.com')
  await userEvent.type(screen.getByLabelText('Password'), 'a-long-password')
  // Only the clock is faked, so findBy/waitFor keep working.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('login page', () => {
  it('shows validation errors and does not call the server', async () => {
    const fetchMock = stubFetch({ 'GET /api/v1/auth/me': jsonResponse(401, { detail: 'Not authenticated' }) })
    renderApp('/login')
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Enter your email address.')).toBeTruthy()
    expect(screen.getByText('Enter your password.')).toBeTruthy()
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true')
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'POST')).toBe(false)
  })

  it('submits credentials and lands on the dashboard', async () => {
    const fetchMock = stubFetch({
      'GET /api/v1/auth/me': jsonResponse(401, { detail: 'Not authenticated' }),
      'POST /api/v1/auth/login': jsonResponse(200, { user: adminUser, csrf_token: 'abc' }),
      'GET /api/v1/dashboard': emptyDashboard,
      'GET /api/v1/work-queue': emptyQueue,
    })
    renderApp('/login')
    await userEvent.type(await screen.findByLabelText('Email'), 'asha@example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'a-long-password')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy()
    const login = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'POST')
    expect(JSON.parse((login![1] as RequestInit).body as string)).toEqual({
      email: 'asha@example.com',
      password: 'a-long-password',
    })
  })

  it('shows the server message when sign-in fails', async () => {
    stubFetch({
      'GET /api/v1/auth/me': jsonResponse(401, { detail: 'Not authenticated' }),
      'POST /api/v1/auth/login': jsonResponse(401, { detail: 'Invalid email or password.' }),
    })
    renderApp('/login')
    await userEvent.type(await screen.findByLabelText('Email'), 'asha@example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'wrong')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Invalid email or password.'))
  })

  it('sends signed-out visitors to /login', async () => {
    stubFetch({ 'GET /api/v1/auth/me': jsonResponse(401, { detail: 'Not authenticated' }) })
    renderApp('/jobs')
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
  })

  it('too many attempts: shows the notice, keeps the email, counts down and re-enables', async () => {
    stubFetch({
      'GET /api/v1/auth/me': jsonResponse(401, { detail: 'Not authenticated' }),
      'POST /api/v1/auth/login': tooMany(),
    })
    renderApp('/login')
    await fillAndSubmit()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Too many failed sign-in attempts. Please wait 5 minutes')
    expect(alert.className).toContain('notice-warning')
    expect(alert.className).not.toContain('notice-error')
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('asha@example.com')
    const button = screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(screen.getByTestId('login-countdown').textContent).toBe('You can try again in 5:00')

    act(() => {
      vi.advanceTimersByTime(61_000)
    })
    expect(screen.getByTestId('login-countdown').textContent).toBe('You can try again in 3:59')
    expect(button.disabled).toBe(true)
    // The alert text is not rewritten every second (no live-region spam).
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert').textContent).not.toContain('3:59')

    act(() => {
      vi.advanceTimersByTime(239_000)
    })
    expect(button.disabled).toBe(false)
    expect(screen.queryByTestId('login-countdown')).toBeNull()
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('asha@example.com')
  })

  it('too many attempts without Retry-After: shows the message and leaves the button usable', async () => {
    stubFetch({
      'GET /api/v1/auth/me': jsonResponse(401, { detail: 'Not authenticated' }),
      'POST /api/v1/auth/login': tooMany({}),
    })
    renderApp('/login')
    await fillAndSubmit()
    expect((await screen.findByRole('alert')).textContent).toContain('Too many failed sign-in attempts')
    expect((screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByTestId('login-countdown')).toBeNull()
  })

  it('a wrong password does not start a countdown', async () => {
    stubFetch({
      'GET /api/v1/auth/me': jsonResponse(401, { detail: 'Not authenticated' }),
      'POST /api/v1/auth/login': jsonResponse(401, { detail: 'Invalid email or password.' }),
    })
    renderApp('/login')
    await fillAndSubmit()
    const alert = await screen.findByRole('alert')
    expect(alert.className).toContain('notice-error')
    expect(screen.queryByTestId('login-countdown')).toBeNull()
  })
})
