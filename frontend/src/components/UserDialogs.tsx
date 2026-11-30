import { useRef, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { PASSWORD_MAX, ROLES, passwordProblem } from '../lib/admin'
import type { UserRead, UserRole } from '../lib/types'
import { Dialog } from './Dialog'
import { Field } from './Field'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function Failure({ error }: { error: unknown }) {
  if (error == null) return null
  return (
    <div role="alert" className="notice notice-error">
      {error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'}
    </div>
  )
}

/** Where the temporary password is typed twice. Nothing about it is kept once the form is sent. */
function PasswordFields({
  password,
  repeat,
  errors,
  onPassword,
  onRepeat,
  label,
}: {
  password: string
  repeat: string
  errors: { password: string; repeat: string }
  onPassword: (v: string) => void
  onRepeat: (v: string) => void
  label: string
}) {
  return (
    <>
      <Field label={label} hint={`At least 10 characters. They must change it when they first sign in.`} error={errors.password}>
        {(p) => (
          <input {...p} type="password" autoComplete="new-password" maxLength={PASSWORD_MAX} value={password} onChange={(e) => onPassword(e.target.value)} />
        )}
      </Field>
      <Field label="Repeat the temporary password" error={errors.repeat}>
        {(p) => <input {...p} type="password" autoComplete="new-password" maxLength={PASSWORD_MAX} value={repeat} onChange={(e) => onRepeat(e.target.value)} />}
      </Field>
    </>
  )
}

/** Add a person (with a temporary password) or change a person's name, email and role. */
export function UserFormDialog({
  user,
  isSelf,
  onClose,
  onSaved,
}: {
  /** The person being edited; absent when adding. */
  user?: UserRead
  isSelf?: boolean
  onClose: () => void
  onSaved: (user: UserRead) => void
}) {
  const [name, setName] = useState(user?.name ?? '')
  const [email, setEmail] = useState(user?.email ?? '')
  const [role, setRole] = useState<UserRole>(user?.role ?? 'employee')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})

  // The password is handed over in a ref and wiped when the request is built, so it is never a
  // mutation variable (those stay in the query client's memory for minutes).
  const secret = useRef('')
  const save = useMutation({
    gcTime: 0,
    mutationFn: () => {
      const temporaryPassword = secret.current
      secret.current = ''
      if (!user) return api.post('/api/v1/users', { body: { name: name.trim(), email: email.trim(), role, temporary_password: temporaryPassword } })
      const body: { name?: string; email?: string; role?: UserRole } = {}
      if (name.trim() !== user.name) body.name = name.trim()
      if (email.trim().toLowerCase() !== user.email.toLowerCase()) body.email = email.trim()
      if (role !== user.role) body.role = role
      if (Object.keys(body).length === 0) return Promise.resolve(user)
      return api.patch('/api/v1/users/{user_id}', { params: { user_id: user.id }, body })
    },
    onSuccess: onSaved,
    onError: (err) => {
      if (err instanceof ApiError && err.kind === 'validation' && Object.keys(err.fieldErrors).length > 0) {
        setErrors(err.fieldErrors)
      } else if (err instanceof ApiError && err.status === 409) {
        setErrors({ email: err.message })
      } else {
        setErrors({}) // the message is shown from the mutation error
      }
    },
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (save.isPending) return
    const next: Record<string, string> = {}
    if (!name.trim()) next.name = 'Enter a name.'
    if (!email.trim()) next.email = 'Enter an email address.'
    else if (!EMAIL.test(email.trim())) next.email = 'Enter a valid email address.'
    if (!user) {
      const p = passwordProblem(password, repeat)
      if (p.password) next.temporary_password = p.password
      if (p.repeat) next.repeat = p.repeat
    }
    setErrors(next)
    if (Object.keys(next).length > 0) return
    if (!user) {
      // The password goes into the request and is gone from the form at once.
      secret.current = password
      setPassword('')
      setRepeat('')
    }
    save.mutate()
  }

  const pwErrors = { password: errors.temporary_password ?? '', repeat: errors.repeat ?? '' }
  return (
    <Dialog title={user ? `Edit ${user.name}` : 'Add a user'} onClose={() => !save.isPending && onClose()}>
      <form onSubmit={submit} noValidate>
        <Field label="Name" error={errors.name}>
          {(p) => <input {...p} type="text" maxLength={150} autoComplete="off" value={name} data-autofocus onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="Email" error={errors.email}>
          {(p) => <input {...p} type="email" maxLength={254} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field
          label="Role"
          hint={isSelf ? 'You cannot remove your own admin role.' : 'Admins manage users, services and settings. Employees work on jobs.'}
          error={errors.role}
        >
          {(p) => (
            <select {...p} value={role} disabled={isSelf} onChange={(e) => setRole(e.target.value as UserRole)}>
              {ROLES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </Field>
        {!user && (
          <PasswordFields
            label="Temporary password"
            password={password}
            repeat={repeat}
            errors={pwErrors}
            onPassword={setPassword}
            onRepeat={setRepeat}
          />
        )}
        <Failure error={Object.keys(errors).length === 0 ? save.error : null} />
        {!user && save.error != null && <p className="hint">The password was cleared. Type the temporary password again to retry.</p>}
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {save.isPending ? 'Saving...' : user ? 'Save changes' : 'Add user'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** Set a new temporary password; the person is signed out and must change it at the next sign-in. */
export function ResetPasswordDialog({ user, isSelf, onClose, onDone }: { user: UserRead; isSelf?: boolean; onClose: () => void; onDone: (user: UserRead) => void }) {
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [errors, setErrors] = useState({ password: '', repeat: '' })
  const secret = useRef('')
  const reset = useMutation({
    gcTime: 0,
    mutationFn: () => {
      const temporary_password = secret.current
      secret.current = ''
      return api.post('/api/v1/users/{user_id}/reset-password', { params: { user_id: user.id }, body: { temporary_password } })
    },
    onSuccess: onDone,
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (reset.isPending) return
    const problem = passwordProblem(password, repeat)
    setErrors(problem)
    if (problem.password || problem.repeat) return
    secret.current = password
    setPassword('')
    setRepeat('')
    reset.mutate()
  }
  return (
    <Dialog title={`Reset password for ${user.name}`} onClose={() => !reset.isPending && onClose()}>
      <form onSubmit={submit} noValidate>
        <p className="notice">
          {isSelf
            ? 'You will be signed out now and must choose a new password when you sign in with this temporary one.'
            : 'They are signed out now and must choose a new password when they sign in with this temporary one.'}
        </p>
        <p className="hint">A reset also ends any sign-in lockout on this email.</p>
        <PasswordFields
          label="New temporary password"
          password={password}
          repeat={repeat}
          errors={errors}
          onPassword={setPassword}
          onRepeat={setRepeat}
        />
        <Failure error={reset.error} />
        {reset.error != null && <p className="hint">The password was cleared; type it again.</p>}
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={reset.isPending}>
            {reset.isPending ? 'Resetting...' : 'Reset password'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={reset.isPending}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  )
}
