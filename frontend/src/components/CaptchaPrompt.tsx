import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { api, getBlob } from '../lib/api'
import type { VehicleLookup } from '../lib/types'
import { clock, errorText, toMillis, useNow } from '../lib/vehicles'
import { Field } from './Field'

const MAX_ATTEMPTS = 5

/**
 * A person reads the CAPTCHA and types it. The system never solves it.
 * The image is fetched only while it is needed (the lookup is waiting) and its
 * local address is freed when it is replaced or the page is left.
 * Mount with a key that changes for every new CAPTCHA.
 */
export function CaptchaPrompt({
  lookup,
  onAnswered,
  onExpired,
  retry = false,
}: {
  lookup: VehicleLookup
  onAnswered: (accepted: boolean) => void
  /** This image replaced one the person just answered: the answer was not accepted. */
  retry?: boolean
  /** Called once when the time to answer has run out (the server only records that when asked). */
  onExpired?: () => void
}) {
  const [image, setImage] = useState<string | null>(null)
  const [imageError, setImageError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [answer, setAnswer] = useState('')
  const [fieldError, setFieldError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const now = useNow(1000)

  useEffect(() => {
    const ctl = new AbortController()
    let objectUrl: string | null = null
    getBlob('/api/v1/vehicle-lookups/{lookup_id}/captcha', { params: { lookup_id: lookup.id }, signal: ctl.signal })
      .then((blob) => {
        if (ctl.signal.aborted) return
        objectUrl = URL.createObjectURL(new Blob([blob], { type: 'image/png' }))
        setImage(objectUrl)
        setImageError('')
        input.current?.focus()
      })
      .catch((err: unknown) => {
        if (!ctl.signal.aborted) setImageError(errorText(err))
      })
    return () => {
      ctl.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [lookup.id, attempt])

  const send = useMutation({
    mutationFn: (text: string) =>
      api.post('/api/v1/vehicle-lookups/{lookup_id}/captcha', { params: { lookup_id: lookup.id }, body: { answer: text } }),
    onSuccess: () => {
      setAnswer('')
      onAnswered(true)
    },
    onError: () => onAnswered(false), // the lookup may have expired or moved on: show where it is now
  })

  const expiresAt = lookup.captcha_expires_at ? toMillis(lookup.captcha_expires_at) : null
  const left = expiresAt === null ? null : Math.max(0, (expiresAt - now) / 1000)
  const expired = left !== null && left <= 0

  const expiredRef = useRef(onExpired)
  useEffect(() => {
    expiredRef.current = onExpired
  })
  useEffect(() => {
    if (expired) expiredRef.current?.()
  }, [expired])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (send.isPending || expired) return
    const text = answer.trim()
    if (!text) return setFieldError('Type the characters you see in the image.')
    setFieldError('')
    send.mutate(text)
  }

  return (
    <div className="card section" role="group" aria-label="CAPTCHA needed">
      <h3>Type the CAPTCHA to continue</h3>
      <p>
        The vehicle portal needs a person to read this image. Type exactly what you see.
        {left !== null && !expired && (
          <>
            {' '}
            <strong>Time left: {clock(left)}</strong>
          </>
        )}
      </p>
      {retry && !expired && (
        <p role="status" className="notice notice-warning">
          That answer was not accepted. Here is a new image; try again.
        </p>
      )}
      <p className="hint">A wrong answer gives a new image. After {MAX_ATTEMPTS} attempts the lookup stops and you start a new one.</p>
      {expired && (
        <div role="alert" className="notice notice-warning">
          This CAPTCHA has expired. Start a new lookup.
        </div>
      )}
      {image ? (
        <img src={image} alt="CAPTCHA to type" width={200} style={{ maxWidth: '100%', height: 'auto' }} />
      ) : imageError ? (
        <div role="alert" className="notice notice-error">
          <p style={{ margin: 0 }}>{imageError}</p>
          <button type="button" className="btn" style={{ marginTop: 8 }} onClick={() => setAttempt((a) => a + 1)}>
            Load the image again
          </button>
        </div>
      ) : (
        <p role="status" className="hint">
          Loading the CAPTCHA image...
        </p>
      )}
      <form onSubmit={submit} noValidate>
        <Field label="Characters in the image" error={fieldError || (send.isError ? errorText(send.error) : undefined)}>
          {(p) => (
            <input
              {...p}
              ref={input}
              value={answer}
              maxLength={20}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={expired}
              onChange={(e) => setAnswer(e.target.value)}
            />
          )}
        </Field>
        <button type="submit" className="btn btn-primary" disabled={send.isPending || expired || !image}>
          {send.isPending ? 'Sending...' : 'Send answer'}
        </button>
      </form>
    </div>
  )
}
