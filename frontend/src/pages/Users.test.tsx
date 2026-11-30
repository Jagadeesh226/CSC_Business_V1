import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { page } from '../test/fixtures'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

type Fetch = ReturnType<typeof stubFetch>
const calls = (fn: Fetch, method: string, path: string) =>
  fn.mock.calls
    .filter(([u, i]) => new URL(String(u), 'http://localhost').pathname === path && ((i as RequestInit | undefined)?.method ?? 'GET') === method)
    .map(([u, i]) => ({ url: new URL(String(u), 'http://localhost'), init: (i ?? {}) as RequestInit }))
const body = (c: { init: RequestInit }) => JSON.parse(String(c.init.body))

const ravi = { ...employeeUser, id: 2 }
const sita = { ...employeeUser, id: 3, name: 'Sita Staff', email: 'sita@example.com', is_active: false }

function setup(extra: Record<string, unknown> = {}, me: object = adminUser) {
  return stubFetch({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/users': page([adminUser, ravi, sita]),
    ...extra,
  })
}

describe('admin-only access', () => {
  it('shows employees the not-allowed page and never asks for admin data', async () => {
    const fn = setup({}, employeeUser)
    renderApp('/users')
    expect(await screen.findByRole('heading', { name: 'Admins only' })).toBeTruthy()
    const adminPaths = ['/api/v1/users', '/api/v1/audit-logs', '/api/v1/tasks', '/api/v1/tasks/overview', '/api/v1/service-categories']
    expect(fn.mock.calls.filter(([u]) => adminPaths.includes(new URL(String(u), 'http://localhost').pathname))).toHaveLength(0)
  })

  it.each(['/services', '/services/3', '/audit-log', '/background'])('blocks employees from %s', async (path) => {
    const fn = setup({}, employeeUser)
    renderApp(path)
    expect(await screen.findByRole('heading', { name: 'Admins only' })).toBeTruthy()
    expect(fn.mock.calls.some(([u]) => /\/(users|audit-logs|tasks|services|service-categories|document-types)/.test(String(u)) && !String(u).includes('/auth/'))).toBe(false)
  })
})

const mutationMemory = (client: { getMutationCache: () => { getAll: () => { state: unknown }[] } }) =>
  JSON.stringify(client.getMutationCache().getAll().map((m) => m.state))

describe('temporary passwords are not kept', () => {
  it('after a saved new user, no password is in the mutation cache and the form is empty', async () => {
    setup({ 'POST /api/v1/users': jsonResponse(201, { ...ravi, id: 9, name: 'New Person', email: 'new@example.com' }) })
    const { client } = renderApp('/users')
    await user.click(await screen.findByRole('button', { name: 'Add user' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'New Person')
    await user.type(within(dialog).getByLabelText('Email'), 'new@example.com')
    await user.type(within(dialog).getByLabelText('Temporary password'), 'Secret-temp-77')
    await user.type(within(dialog).getByLabelText('Repeat the temporary password'), 'Secret-temp-77')
    await user.click(within(dialog).getByRole('button', { name: 'Add user' }))
    await screen.findByText(/New Person was added/)
    expect(mutationMemory(client)).not.toContain('Secret-temp-77')
    expect(JSON.stringify(client.getQueryCache().getAll().map((q) => q.state.data))).not.toContain('Secret-temp-77')
    expect(Array.from(document.querySelectorAll('input')).every((i) => !i.value.includes('Secret'))).toBe(true)
  })

  it('after a refused new user, no password is in the mutation cache and the fields are empty', async () => {
    setup({ 'POST /api/v1/users': jsonResponse(422, { detail: 'Something is wrong.' }) })
    const { client } = renderApp('/users')
    await user.click(await screen.findByRole('button', { name: 'Add user' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'New Person')
    await user.type(within(dialog).getByLabelText('Email'), 'new@example.com')
    await user.type(within(dialog).getByLabelText('Temporary password'), 'Secret-temp-77')
    await user.type(within(dialog).getByLabelText('Repeat the temporary password'), 'Secret-temp-77')
    await user.click(within(dialog).getByRole('button', { name: 'Add user' }))
    await within(dialog).findByText('Something is wrong.')
    expect(mutationMemory(client)).not.toContain('Secret-temp-77')
    expect((within(dialog).getByLabelText('Temporary password') as HTMLInputElement).value).toBe('')
    expect((within(dialog).getByLabelText('Repeat the temporary password') as HTMLInputElement).value).toBe('')
  })

  it('after a reset, saved or refused, no password is kept; a refused one says to type it again', async () => {
    let refuse = true
    setup({
      'POST /api/v1/users/2/reset-password': () => (refuse ? jsonResponse(404, { detail: 'User not found.' }) : jsonResponse(200, ravi)),
    })
    const { client } = renderApp('/users')
    const fill = async () => {
      await user.click(await screen.findByRole('button', { name: /Reset password: Ravi Employee/ }))
      const dialog = screen.getByRole('dialog')
      await user.type(within(dialog).getByLabelText('New temporary password'), 'Reset-secret-55')
      await user.type(within(dialog).getByLabelText('Repeat the temporary password'), 'Reset-secret-55')
      await user.click(within(dialog).getByRole('button', { name: 'Reset password' }))
      return dialog
    }
    const dialog = await fill()
    await within(dialog).findByText('User not found.')
    expect(within(dialog).getByText('The password was cleared; type it again.')).toBeTruthy()
    expect((within(dialog).getByLabelText('New temporary password') as HTMLInputElement).value).toBe('')
    expect((within(dialog).getByLabelText('Repeat the temporary password') as HTMLInputElement).value).toBe('')
    expect(mutationMemory(client)).not.toContain('Reset-secret-55')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    refuse = false
    await fill()
    await screen.findByText(/new temporary password is set/)
    expect(mutationMemory(client)).not.toContain('Reset-secret-55')
  })

  it('tells an admin resetting their own password that they will be signed out', async () => {
    setup()
    renderApp('/users')
    const row = (await within(await screen.findByRole('table')).findByText('Asha Admin')).closest('tr') as HTMLElement
    await user.click(within(row).getByRole('button', { name: /Reset password/ }))
    expect(within(screen.getByRole('dialog')).getByText(/You will be signed out now/)).toBeTruthy()
  })
})

describe('users page', () => {
  it('rounds and bounds the page number from the URL', async () => {
    const fn = setup()
    renderApp('/users?page=2.5')
    await screen.findByText('Ravi Employee')
    expect(calls(fn, 'GET', '/api/v1/users')[0].url.searchParams.get('page')).toBe('1')
  })

  it('sends only the name when only the name changed', async () => {
    const fn = setup({ 'PATCH /api/v1/users/2': jsonResponse(200, { ...ravi, name: 'Ravi Renamed' }) })
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: /Edit: Ravi Employee/ }))
    const dialog = screen.getByRole('dialog')
    await user.clear(within(dialog).getByLabelText('Name'))
    await user.type(within(dialog).getByLabelText('Name'), 'Ravi Renamed')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls(fn, 'PATCH', '/api/v1/users/2')).toHaveLength(1))
    expect(body(calls(fn, 'PATCH', '/api/v1/users/2')[0])).toEqual({ name: 'Ravi Renamed' })
  })

  it('lists users and keeps role and status filters in the URL, but not the search text', async () => {
    const fn = setup()
    const { router } = renderApp('/users?role=employee&active=true&page=2&bogus=1')
    await screen.findByText('Ravi Employee')
    const first = calls(fn, 'GET', '/api/v1/users')[0].url.searchParams
    expect(first.get('role')).toBe('employee')
    expect(first.get('is_active')).toBe('true')
    expect(first.get('page')).toBe('2')
    await user.type(screen.getByLabelText('Search users'), 'ravi')
    await waitFor(() => expect(calls(fn, 'GET', '/api/v1/users').some((c) => c.url.searchParams.get('search') === 'ravi')).toBe(true))
    expect(router.state.location.search).not.toContain('ravi')
    await user.selectOptions(screen.getByLabelText('Role'), 'admin')
    expect(router.state.location.search).toContain('role=admin')
    expect(router.state.location.search).not.toContain('page=')
  })

  it('ignores invalid values in the URL', async () => {
    const fn = setup()
    renderApp('/users?role=owner&active=maybe&page=-4')
    await screen.findByText('Ravi Employee')
    const q = calls(fn, 'GET', '/api/v1/users')[0].url.searchParams
    expect(q.has('role')).toBe(false)
    expect(q.has('is_active')).toBe(false)
    expect(q.get('page')).toBe('1')
  })

  it('creates a user with the typed temporary password and clears it from the form', async () => {
    const fn = setup({ 'POST /api/v1/users': jsonResponse(201, { ...ravi, id: 9, name: 'New Person', email: 'new@example.com', must_change_password: true }) })
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: 'Add user' }))
    const dialog = screen.getByRole('dialog', { name: 'Add a user' })
    await user.type(within(dialog).getByLabelText('Name'), ' New Person ')
    await user.type(within(dialog).getByLabelText('Email'), 'new@example.com')
    await user.type(within(dialog).getByLabelText('Temporary password'), 'Temp-pass-123')
    expect(within(dialog).getByLabelText('Temporary password').getAttribute('autocomplete')).toBe('new-password')
    expect(within(dialog).getByLabelText('Temporary password').getAttribute('type')).toBe('password')
    await user.type(within(dialog).getByLabelText('Repeat the temporary password'), 'Temp-pass-123')
    await user.click(within(dialog).getByRole('button', { name: 'Add user' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/users')).toHaveLength(1))
    expect(body(calls(fn, 'POST', '/api/v1/users')[0])).toEqual({ name: 'New Person', email: 'new@example.com', role: 'employee', temporary_password: 'Temp-pass-123' })
    const notice = await screen.findByRole('status')
    expect(notice.textContent).toMatch(/New Person was added/)
    expect(document.activeElement).toBe(notice)
    expect(notice.textContent).not.toContain('Temp-pass-123')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('clears the password fields as soon as the form is sent, even when the server refuses it', async () => {
    const fn = setup({ 'POST /api/v1/users': jsonResponse(409, { detail: 'A user with this email already exists.' }) })
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: 'Add user' }))
    await user.type(screen.getByLabelText('Name'), 'Dup')
    await user.type(screen.getByLabelText('Email'), 'ravi@example.com')
    await user.type(screen.getByLabelText('Temporary password'), 'Temp-pass-123')
    await user.type(screen.getByLabelText('Repeat the temporary password'), 'Temp-pass-123')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add user' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/users')).toHaveLength(1))
    expect(await screen.findByText('A user with this email already exists.')).toBeTruthy()
    expect((screen.getByLabelText('Temporary password') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Repeat the temporary password') as HTMLInputElement).value).toBe('')
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true')
  })

  it('checks the password before sending anything', async () => {
    const fn = setup()
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: 'Add user' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'A')
    await user.type(within(dialog).getByLabelText('Email'), 'a@example.com')
    await user.type(within(dialog).getByLabelText('Temporary password'), 'short')
    await user.click(within(dialog).getByRole('button', { name: 'Add user' }))
    expect(await within(dialog).findByText('Use at least 10 characters.')).toBeTruthy()
    await user.clear(within(dialog).getByLabelText('Temporary password'))
    await user.type(within(dialog).getByLabelText('Temporary password'), 'long-enough-1')
    await user.type(within(dialog).getByLabelText('Repeat the temporary password'), 'different-123')
    await user.click(within(dialog).getByRole('button', { name: 'Add user' }))
    expect(await within(dialog).findByText('The two passwords do not match.')).toBeTruthy()
    expect(calls(fn, 'POST', '/api/v1/users')).toHaveLength(0)
  })

  it('edits only the changed fields', async () => {
    const fn = setup({ 'PATCH /api/v1/users/2': jsonResponse(200, { ...ravi, role: 'admin' }) })
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: /Edit: Ravi Employee/ }))
    const dialog = screen.getByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Role'), 'admin')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls(fn, 'PATCH', '/api/v1/users/2')).toHaveLength(1))
    expect(body(calls(fn, 'PATCH', '/api/v1/users/2')[0])).toEqual({ role: 'admin' })
  })

  it('does not let an admin demote or deactivate themselves', async () => {
    setup()
    renderApp('/users')
    const row = (await within(await screen.findByRole('table')).findByText('Asha Admin')).closest('tr') as HTMLElement
    expect(within(row).queryByRole('button', { name: /Deactivate/ })).toBeNull()
    await user.click(within(row).getByRole('button', { name: /Edit/ }))
    const dialog = screen.getByRole('dialog')
    expect((within(dialog).getByLabelText('Role') as HTMLSelectElement).disabled).toBe(true)
    expect(within(dialog).getByText('You cannot remove your own admin role.')).toBeTruthy()
  })

  it('warns about open jobs before deactivating, then sends it and confirms', async () => {
    const fn = setup({ 'POST /api/v1/users/2/deactivate': jsonResponse(200, { ...ravi, is_active: false }) })
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: /Deactivate: Ravi Employee/ }))
    const dialog = screen.getByRole('alertdialog', { name: 'Deactivate Ravi Employee?' })
    expect(dialog.textContent).toMatch(/removed from all their open jobs/)
    expect(dialog.textContent).toMatch(/left unassigned/)
    expect(calls(fn, 'POST', '/api/v1/users/2/deactivate')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/users/2/deactivate')).toHaveLength(1))
    const notice = await screen.findByRole('status')
    expect(notice.textContent).toMatch(/Ravi Employee is deactivated/)
    expect(document.activeElement).toBe(notice)
  })

  it('shows the server message when deactivation is refused', async () => {
    setup({ 'POST /api/v1/users/2/deactivate': jsonResponse(422, { detail: 'At least one active admin is required.' }) })
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: /Deactivate: Ravi Employee/ }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Deactivate' }))
    expect((await screen.findByRole('alert')).textContent).toBe('At least one active admin is required.')
  })

  it('reactivates an inactive user after confirmation', async () => {
    const fn = setup({ 'POST /api/v1/users/3/reactivate': jsonResponse(200, { ...sita, is_active: true }) })
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: /Reactivate: Sita Staff/ }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Reactivate' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/users/3/reactivate')).toHaveLength(1))
    expect((await screen.findByRole('status')).textContent).toMatch(/Sita Staff is active again/)
  })

  it('resets a password with a new temporary one and does not keep it', async () => {
    const fn = setup({ 'POST /api/v1/users/2/reset-password': jsonResponse(200, { ...ravi, must_change_password: true }) })
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: /Reset password: Ravi Employee/ }))
    const dialog = screen.getByRole('dialog', { name: 'Reset password for Ravi Employee' })
    await user.type(within(dialog).getByLabelText('New temporary password'), 'Another-temp-9')
    await user.type(within(dialog).getByLabelText('Repeat the temporary password'), 'Another-temp-9')
    await user.click(within(dialog).getByRole('button', { name: 'Reset password' }))
    await waitFor(() => expect(calls(fn, 'POST', '/api/v1/users/2/reset-password')).toHaveLength(1))
    expect(body(calls(fn, 'POST', '/api/v1/users/2/reset-password')[0])).toEqual({ temporary_password: 'Another-temp-9' })
    const notice = await screen.findByRole('status')
    expect(notice.textContent).toMatch(/new temporary password is set for Ravi Employee/)
    expect(document.body.textContent).not.toContain('Another-temp-9')
  })
})

describe('sign-in lockout', () => {
  const future = () => new Date(Date.now() + 10 * 60_000).toISOString()
  const past = () => new Date(Date.now() - 10 * 60_000).toISOString()

  it('shows the badge and Unlock button only for a lock that is still in the future', async () => {
    setup({ 'GET /api/v1/users': page([adminUser, { ...ravi, login_locked_until: future() }, { ...sita, login_locked_until: past() }]) })
    renderApp('/users')
    await screen.findByText('Ravi Employee')
    const rows = screen.getAllByRole('row')
    const emails: Record<string, string> = { 'Ravi Employee': 'ravi@example.com', 'Sita Staff': 'sita@example.com', 'Asha Admin': 'asha@example.com' }
    const rowOf = (name: string) => rows.find((r) => within(r).queryByText(emails[name]))!
    expect(within(rowOf('Ravi Employee')).getByText(/Sign-in locked until \d{2}:\d{2}/)).toBeTruthy()
    expect(within(rowOf('Ravi Employee')).getByRole('button', { name: /Unlock sign-in: Ravi Employee/ })).toBeTruthy()
    expect(within(rowOf('Sita Staff')).queryByText(/Sign-in locked/)).toBeNull()
    expect(within(rowOf('Sita Staff')).queryByRole('button', { name: /Unlock sign-in/ })).toBeNull()
    expect(within(rowOf('Asha Admin')).queryByRole('button', { name: /Unlock sign-in/ })).toBeNull()
    expect(screen.getAllByRole('button', { name: /Unlock sign-in/ })).toHaveLength(1)
  })

  it('unlocks, refreshes the list and moves focus to the confirmation', async () => {
    let locked = true
    const fn = setup({
      'GET /api/v1/users': () => jsonResponse(200, page([adminUser, locked ? { ...ravi, login_locked_until: future() } : ravi])),
      'POST /api/v1/users/2/unlock-login': () => {
        locked = false
        return jsonResponse(200, ravi)
      },
    })
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: /Unlock sign-in: Ravi Employee/ }))
    const notice = await screen.findByText('Sign-in unlocked for Ravi Employee.')
    await waitFor(() => expect(document.activeElement).toBe(notice))
    expect(calls(fn, 'POST', '/api/v1/users/2/unlock-login')).toHaveLength(1)
    await waitFor(() => expect(screen.queryByRole('button', { name: /Unlock sign-in/ })).toBeNull())
    expect(screen.queryByText(/Sign-in locked until/)).toBeNull()
    expect(calls(fn, 'GET', '/api/v1/users').length).toBeGreaterThan(1)
  })

  it('says in the reset dialog that a reset also ends a lockout', async () => {
    setup()
    renderApp('/users')
    await user.click(await screen.findByRole('button', { name: /Reset password: Ravi Employee/ }))
    expect(within(screen.getByRole('dialog')).getByText(/also ends any sign-in lockout/)).toBeTruthy()
  })
})
