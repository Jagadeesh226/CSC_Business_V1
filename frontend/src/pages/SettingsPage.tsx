import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { formatDateTime } from '../lib/format'
import { GREETING_MAX, SAMPLE_NAME, greetingPreview, greetingProblem } from '../lib/greeting'
import { Field } from '../components/Field'
import { ErrorNotice, Loading } from '../components/Status'

export function SettingsPage() {
  return (
    <div>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <BirthdayGreeting />
    </div>
  )
}

function BirthdayGreeting() {
  const saved = useQuery({ queryKey: ['settings', 'birthday-greeting'], queryFn: () => api.get('/api/v1/settings/birthday-greeting') })
  if (saved.isPending) return <Loading label="Loading the birthday greeting..." />
  if (saved.isError) return <ErrorNotice error={saved.error} onRetry={() => void saved.refetch()} />
  return <GreetingEditor initial={saved.data} />
}

function GreetingEditor({ initial }: { initial: { template: string; is_default: boolean; updated_at: string | null; updated_by: { name: string } | null } }) {
  const qc = useQueryClient()
  const [text, setText] = useState(initial.template)
  const [touched, setTouched] = useState(false)
  const [done, setDone] = useState(false)
  const problem = greetingProblem(text)
  const save = useMutation({
    mutationFn: () => api.put('/api/v1/settings/birthday-greeting', { body: { template: text } }),
    onSuccess: (data) => {
      qc.setQueryData(['settings', 'birthday-greeting'], data)
      setDone(true)
    },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    setDone(false)
    if (problem || save.isPending) return
    save.mutate()
  }
  const serverError = save.error instanceof ApiError ? save.error.message : save.isError ? 'Something went wrong. Please try again.' : ''
  return (
    <section className="card section" aria-labelledby="greeting-heading">
      <h2 id="greeting-heading">Birthday greeting</h2>
      <p className="hint">
        This is the WhatsApp message sent on a customer&apos;s birthday. Write <code>{'{name}'}</code> where the customer&apos;s name should go.
        {initial.is_default
          ? ' The standard message is in use.'
          : initial.updated_at
            ? ` Last changed ${formatDateTime(initial.updated_at)}${initial.updated_by ? ` by ${initial.updated_by.name}` : ''}.`
            : ''}
      </p>
      <form onSubmit={submit} noValidate aria-label="Birthday greeting">
        <Field label="Message" hint={`Use {name} for the customer's name. ${text.length} of ${GREETING_MAX} characters.`} error={touched ? (problem ?? undefined) : undefined}>
          {(p) => (
            <textarea
              {...p}
              rows={5}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setDone(false)
              }}
            />
          )}
        </Field>
        <h3>Preview for {SAMPLE_NAME}</h3>
        <p className="preview-box" aria-label="Preview">
          {greetingPreview(text)}
        </p>
        {save.isError && (
          <div role="alert" className="notice notice-error">
            {serverError}
          </div>
        )}
        {done && (
          <div role="status" className="notice">
            Birthday greeting saved.
          </div>
        )}
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {save.isPending ? 'Saving...' : 'Save greeting'}
          </button>
        </div>
      </form>
    </section>
  )
}
