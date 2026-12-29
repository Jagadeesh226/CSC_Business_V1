import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMe } from '../auth/useAuth'
import { api, type GetQuery } from '../lib/api'
import { ROLES, pageParam, roleLabel } from '../lib/admin'
import { formatDate, formatTime } from '../lib/format'
import { debounceConfig, useDebounced, useTypedText, useUrlFilters } from '../lib/hooks'
import type { UserRead } from '../lib/types'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Field } from '../components/Field'
import { Pagination } from '../components/Pagination'
import { Empty, ErrorNotice, Loading } from '../components/Status'
import { StatusBadge } from '../components/StatusBadge'
import { activeTone } from '../lib/statusTone'
import { ResetPasswordDialog, UserFormDialog } from '../components/UserDialogs'
import { TableWrap } from '../components/TableWrap'
import { MoreFilters } from '../components/MoreFilters'
import { countActive } from '../lib/filters'

type UserQuery = NonNullable<GetQuery<'/api/v1/users'>>
type Acting = { kind: 'add' } | { kind: 'edit' | 'deactivate' | 'reactivate' | 'reset'; user: UserRead }

const PAGE_SIZE = 20
const ACTIVE: [string, string][] = [
  ['true', 'Active'],
  ['false', 'Inactive'],
]

export function UsersPage() {
  const me = useMe()
  const qc = useQueryClient()
  const { params, update } = useUrlFilters()
  const role = ROLES.some(([v]) => v === params.get('role')) ? (params.get('role') as string) : ''
  const active = ACTIVE.some(([v]) => v === params.get('active')) ? (params.get('active') as string) : ''
  const page = pageParam(params.get('page'))
  // The search text (names and emails) stays out of the address bar.
  const [text, setText] = useTypedText()
  const search = useDebounced(text.trim(), debounceConfig.ms)

  const [acting, setActing] = useState<Acting | null>(null)
  const [notice, setNotice] = useState('')
  const noticeRef = useRef<HTMLDivElement>(null)
  // The pressed button can disappear (the row moves with the filters): focus the confirmation.
  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  const query: UserQuery = {
    page,
    page_size: PAGE_SIZE,
    search: search || undefined,
    role: (role || undefined) as UserQuery['role'],
    is_active: active ? active === 'true' : undefined,
  }
  const list = useQuery({
    queryKey: ['users', 'admin', query],
    queryFn: () => api.get('/api/v1/users', { query }),
    placeholderData: keepPreviousData,
    enabled: me.data?.role === 'admin',
  })

  const finished = (text: string) => {
    setActing(null)
    setNotice(text)
    void qc.invalidateQueries({ queryKey: ['users'] })
  }
  const toggle = useMutation({
    mutationFn: ({ user, to }: { user: UserRead; to: 'deactivate' | 'reactivate' }) =>
      api.post(to === 'deactivate' ? '/api/v1/users/{user_id}/deactivate' : '/api/v1/users/{user_id}/reactivate', { params: { user_id: user.id } }),
    onSuccess: (_d, { user, to }) =>
      finished(to === 'deactivate' ? `${user.name} is deactivated and removed from their open jobs.` : `${user.name} is active again.`),
  })

  const unlock = useMutation({
    mutationFn: (user: UserRead) => api.post('/api/v1/users/{user_id}/unlock-login', { params: { user_id: user.id } }),
    onSuccess: (_d, user) => finished(`Sign-in unlocked for ${user.name}.`),
    onError: () => setNotice(''),
  })
  // A lock that runs out while the page is open stops showing within a few seconds.
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 15_000)
    return () => clearInterval(timer)
  }, [])

  const filtered = search !== '' || role !== '' || active !== ''
  const items = list.data?.items ?? []
  const closeDialog = () => {
    setActing(null)
    toggle.reset()
  }

  return (
    <div>
      <div className="page-head">
        <h1>Users</h1>
        <button type="button" className="btn btn-primary" onClick={() => setActing({ kind: 'add' })}>
          Add user
        </button>
      </div>

      <form className="filters card section" aria-label="Filter users" onSubmit={(e) => e.preventDefault()}>
        <Field label="Search users" hint="Name or email.">
          {(p) => (
            <input
              {...p}
              type="search"
              autoComplete="off"
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                if (params.has('page')) update({})
              }}
            />
          )}
        </Field>
        <MoreFilters
          activeCount={countActive([role, active])}
          onClear={role || active ? () => update({ role: '', active: '' }) : undefined}
          clearOnWideScreens={false}
        >
        <Field label="Role">
          {(p) => (
            <select {...p} value={role} onChange={(e) => update({ role: e.target.value })}>
              <option value="">Any</option>
              {ROLES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Status">
          {(p) => (
            <select {...p} value={active} onChange={(e) => update({ active: e.target.value })}>
              <option value="">Any</option>
              {ACTIVE.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </Field>
        </MoreFilters>
      </form>

      {notice && (
        <div ref={noticeRef} tabIndex={-1} role="status" className="notice">
          {notice}
        </div>
      )}
      {unlock.isError && <ErrorNotice error={unlock.error} />}
      {list.isPending && <Loading label="Loading users..." />}
      {list.isError && <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && items.length === 0 && <Empty>{filtered ? 'No users match these filters.' : 'No users yet.'}</Empty>}
      {items.length > 0 && (
        <TableWrap>
          <table>
            <caption className="visually-hidden">Users</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">Added</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((u) => {
                const self = u.id === me.data?.id
                const lockedUntil = u.login_locked_until && new Date(u.login_locked_until).getTime() > nowMs ? u.login_locked_until : null
                return (
                  <tr key={u.id}>
                    <td>
                      {u.name}
                      {self && <span className="hint"> (you)</span>}
                    </td>
                    <td>{u.email}</td>
                    <td>{roleLabel(u.role)}</td>
                    <td>
                      <StatusBadge tone={activeTone(u.is_active)}>{u.is_active ? 'Active' : 'Inactive'}</StatusBadge>
                      {u.must_change_password && <span className="hint"> Must change password</span>}
                      {lockedUntil && <span className="status-text"> Sign-in locked until {formatTime(lockedUntil)}</span>}
                    </td>
                    <td className="date">{formatDate(u.created_at)}</td>
                    <td>
                      <button type="button" className="btn btn-quiet" onClick={() => setActing({ kind: 'edit', user: u })}>
                        Edit<span className="visually-hidden">: {u.name}</span>
                      </button>{' '}
                      <button type="button" className="btn btn-quiet" onClick={() => setActing({ kind: 'reset', user: u })}>
                        Reset password<span className="visually-hidden">: {u.name}</span>
                      </button>{' '}
                      {lockedUntil && (
                        <>
                          <button type="button" className="btn btn-quiet" disabled={unlock.isPending} onClick={() => unlock.mutate(u)}>
                            Unlock sign-in<span className="visually-hidden">: {u.name}</span>
                          </button>{' '}
                        </>
                      )}
                      {u.is_active ? (
                        // Deactivating yourself is refused by the server: no button.
                        !self && (
                          <button type="button" className="btn btn-quiet btn-danger" onClick={() => setActing({ kind: 'deactivate', user: u })}>
                            Deactivate<span className="visually-hidden">: {u.name}</span>
                          </button>
                        )
                      ) : (
                        <button type="button" className="btn btn-quiet" onClick={() => setActing({ kind: 'reactivate', user: u })}>
                          Reactivate<span className="visually-hidden">: {u.name}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {list.data && (
        <Pagination page={list.data.page} totalPages={list.data.total_pages} total={list.data.total} onPage={(p) => update({ page: String(p) })} label="User pages" />
      )}

      {acting?.kind === 'add' && (
        <UserFormDialog onClose={closeDialog} onSaved={(u) => finished(`${u.name} was added. They must change the temporary password when they first sign in.`)} />
      )}
      {acting?.kind === 'edit' && (
        <UserFormDialog user={acting.user} isSelf={acting.user.id === me.data?.id} onClose={closeDialog} onSaved={(u) => finished(`${u.name} was updated.`)} />
      )}
      {acting?.kind === 'reset' && (
        <ResetPasswordDialog
          user={acting.user}
          isSelf={acting.user.id === me.data?.id}
          onClose={closeDialog}
          onDone={(u) => finished(`A new temporary password is set for ${u.name}. They are signed out and must change it at the next sign-in.`)}
        />
      )}
      {acting?.kind === 'deactivate' && (
        <ConfirmDialog
          title={`Deactivate ${acting.user.name}?`}
          confirmLabel="Deactivate"
          pendingLabel="Deactivating..."
          danger
          pending={toggle.isPending}
          error={toggle.error}
          onConfirm={() => toggle.mutate({ user: acting.user, to: 'deactivate' })}
          onClose={closeDialog}
        >
          <p style={{ margin: 0 }}>
            {acting.user.name} will be signed out and can no longer sign in. They will also be removed from all their open jobs, which are then left unassigned. You can
            reactivate the account later, but the jobs stay unassigned. Reminders for vehicles they are responsible for go to the admins until you choose
            someone else.
          </p>
        </ConfirmDialog>
      )}
      {acting?.kind === 'reactivate' && (
        <ConfirmDialog
          title={`Reactivate ${acting.user.name}?`}
          confirmLabel="Reactivate"
          pendingLabel="Reactivating..."
          pending={toggle.isPending}
          error={toggle.error}
          onConfirm={() => toggle.mutate({ user: acting.user, to: 'reactivate' })}
          onClose={closeDialog}
        >
          <p style={{ margin: 0 }}>{acting.user.name} will be able to sign in again with their current password.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
