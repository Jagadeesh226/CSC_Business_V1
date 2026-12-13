import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { Logo, type LogoKind } from './Logo'

const MAX_BYTES = 2 * 1024 * 1024
const TYPES = ['image/png', 'image/jpeg', 'image/webp']
const RULE = 'Use a PNG, JPEG or WebP picture up to 2 MB.'

function wording(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 413) return `That picture is too big. ${RULE}`
    if (err.status === 415 || err.status === 422 || err.status === 400) return `That file can't be used as a picture. ${RULE}`
    return err.message
  }
  return 'Something went wrong. Please try again.'
}

/** Show the current picture; choosing a file uploads it at once. Admin screens only. */
export function LogoPicker({ kind, id, name, version }: { kind: LogoKind; id: number; name: string; version: number | null }) {
  const qc = useQueryClient()
  const inputId = useId()
  const [current, setCurrent] = useState(version)
  const [problem, setProblem] = useState('')
  const [done, setDone] = useState('')

  const changed = (v: number | null, text: string) => {
    setCurrent(v)
    setProblem('')
    setDone(text)
    void qc.invalidateQueries({ queryKey: ['service-categories'] })
    void qc.invalidateQueries({ queryKey: ['services'] })
    void qc.invalidateQueries({ queryKey: ['service'] })
  }
  const upload = useMutation<{ logo_version: number | null }, Error, File>({
    mutationFn: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return kind === 'category'
        ? api.putForm('/api/v1/service-categories/{category_id}/logo', { params: { category_id: id }, form })
        : api.putForm('/api/v1/services/{service_id}/logo', { params: { service_id: id }, form })
    },
    onSuccess: (r) => changed(r.logo_version, 'Picture saved.'),
    onError: (err) => {
      setDone('')
      setProblem(wording(err))
    },
  })
  const remove = useMutation({
    mutationFn: () =>
      kind === 'category'
        ? api.delete('/api/v1/service-categories/{category_id}/logo', { params: { category_id: id } })
        : api.delete('/api/v1/services/{service_id}/logo', { params: { service_id: id } }),
    onSuccess: () => changed(null, 'Picture removed.'),
    onError: (err) => {
      setDone('')
      setProblem(wording(err))
    },
  })
  const busy = upload.isPending || remove.isPending

  const choose = (file: File | undefined) => {
    if (!file) return
    setDone('')
    if (!TYPES.includes(file.type)) return setProblem(`That file is not a PNG, JPEG or WebP picture. ${RULE}`)
    if (file.size > MAX_BYTES) return setProblem(`That picture is too big. ${RULE}`)
    setProblem('')
    upload.mutate(file)
  }

  return (
    <div>
      <div className="logo-picker">
        <Logo kind={kind} id={id} version={current} name={name} size="lg" />
        <span className="visually-hidden" role="status">
          {current !== null ? 'Picture set' : 'No picture'}
        </span>
        <div>
          <label htmlFor={inputId}>Picture (optional)</label>
          <br />
          <input
            id={inputId}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={busy}
            onChange={(e) => {
              choose(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <p className="hint" style={{ margin: 0 }}>
            {RULE} Pictures are saved straight away; Cancel does not undo them.
          </p>
        </div>
        {current !== null && (
          <button type="button" className="btn btn-quiet btn-danger" disabled={busy} onClick={() => remove.mutate()}>
            Remove picture
          </button>
        )}
      </div>
      {busy && (
        <p role="status" className="hint">
          {upload.isPending ? 'Uploading...' : 'Removing...'}
        </p>
      )}
      {problem && (
        <div role="alert" className="notice notice-error">
          {problem}
        </div>
      )}
      {done && !busy && !problem && (
        <p role="status" className="hint">
          {done}
        </p>
      )}
    </div>
  )
}
