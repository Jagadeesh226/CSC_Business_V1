import { useEffect, useId, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { safeReturnPath, signOutRequest, useLogin, useMe, type LoginState, type User } from '../auth/useAuth'
import { ApiError } from '../lib/api'
import { CENTRE_NAME } from '../config'
import { Icon } from '../components/Icon'

const schema = z.object({
  email: z.string().trim().min(1, 'Enter your email address.').pipe(z.email('Enter a valid email address.')),
  password: z.string().min(1, 'Enter your password.'),
})
type FormValues = z.infer<typeof schema>

/** Another person signing in does not inherit the previous user's page. */
function returnPathFor(state: LoginState, user: User): string {
  if (state.endedUserId !== undefined && state.endedUserId !== user.id) return '/'
  return safeReturnPath(state.from)
}

/** 299 -> 4:59 */
function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function LoginPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const me = useMe()
  const login = useLogin()
  const state = (location.state ?? {}) as LoginState
  const id = useId()
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema) })

  const [signOutFailed, setSignOutFailed] = useState(state.signOutFailed === true)
  const [retrying, setRetrying] = useState(false)
  // When sign-in is paused (a 429 with Retry-After): the seconds the server asked for, then what is left.
  const [lockSeconds, setLockSeconds] = useState(0)
  const [remaining, setRemaining] = useState<number | null>(null)
  useEffect(() => {
    if (lockSeconds <= 0) return
    const end = Date.now() + lockSeconds * 1000
    const left = () => Math.max(0, Math.ceil((end - Date.now()) / 1000))
    const timer = setInterval(() => {
      const n = left()
      setRemaining(n)
      if (n === 0) {
        clearInterval(timer)
        setRemaining(null)
        setLockSeconds(0)
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [lockSeconds])

  const waitSeconds = lockSeconds > 0 ? (remaining ?? lockSeconds) : 0

  if (me.data) return <Navigate to={returnPathFor(state, me.data)} replace />

  const retrySignOut = async () => {
    setRetrying(true)
    try {
      await signOutRequest()
      setSignOutFailed(false)
    } catch {
      // Stay on the warning so the person can try again.
    } finally {
      setRetrying(false)
    }
  }

  const onSubmit = async (values: FormValues) => {
    try {
      const result = await login.mutateAsync(values)
      navigate(returnPathFor(state, result.user), { replace: true })
    } catch (err) {
      // The message is shown from login.error below.
      if (err instanceof ApiError && err.status === 429 && err.retryAfter !== undefined && err.retryAfter > 0) {
        setLockSeconds(err.retryAfter)
      }
    }
  }
  const tooMany = login.error instanceof ApiError && login.error.status === 429

  return (
    <div className="centered-page">
      <main className="card login-card">
        <span className="brand-mark login-mark" aria-hidden="true">
          <Icon name="layers" />
        </span>
        <h1>{CENTRE_NAME}</h1>
        <h2>Sign in</h2>
        {state.message && (
          <div role="status" className="notice notice-warning">
            {state.message}
          </div>
        )}
        {signOutFailed && (
          <div role="alert" className="notice notice-warning">
            <p style={{ margin: 0 }}>
              Sign-out did not reach the server, so your session may still be open. Try again, or
              close the browser before leaving this computer.
            </p>
            <button type="button" className="btn" onClick={() => void retrySignOut()} disabled={retrying} style={{ marginTop: 8 }}>
              {retrying ? 'Signing out...' : 'Try signing out again'}
            </button>
          </div>
        )}
        {login.error && (
          <div role="alert" className={tooMany ? 'notice notice-warning' : 'notice notice-error'}>
            {login.error instanceof ApiError ? login.error.message : 'Could not sign in. Please try again.'}
          </div>
        )}
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <div className="field">
            <label htmlFor={`${id}-email`}>Email</label>
            <input
              id={`${id}-email`}
              type="email"
              autoComplete="username"
              aria-invalid={errors.email ? 'true' : undefined}
              aria-describedby={errors.email ? `${id}-email-error` : undefined}
              {...register('email')}
            />
            {errors.email && (
              <span id={`${id}-email-error`} className="field-error" role="alert">
                {errors.email.message}
              </span>
            )}
          </div>
          <div className="field">
            <label htmlFor={`${id}-password`}>Password</label>
            <input
              id={`${id}-password`}
              type="password"
              autoComplete="current-password"
              aria-invalid={errors.password ? 'true' : undefined}
              aria-describedby={errors.password ? `${id}-password-error` : undefined}
              {...register('password')}
            />
            {errors.password && (
              <span id={`${id}-password-error`} className="field-error" role="alert">
                {errors.password.message}
              </span>
            )}
          </div>
          <button type="submit" className="btn btn-primary btn-block" disabled={isSubmitting || waitSeconds > 0}>
            {isSubmitting ? 'Signing in...' : 'Sign in'}
          </button>
          {waitSeconds > 0 && (
            // Plain text, not a live region: the alert above is announced once.
            <p className="hint" data-testid="login-countdown">
              You can try again in {clock(waitSeconds)}
            </p>
          )}
        </form>
      </main>
    </div>
  )
}
