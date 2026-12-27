import { useId, useRef } from 'react'
import { newDraft, type TypeDraft } from '../lib/serviceTypes'
import { Field } from './Field'

/** The kinds a service comes in, as an admin edits them: each with its own boxes, in the order employees see. */
export function TypesEditor({ value, onChange, error }: { value: TypeDraft[]; onChange: (types: TypeDraft[]) => void; error?: string }) {
  const id = useId()
  const add = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const set = (key: number, change: Partial<TypeDraft>) => onChange(value.map((t) => (t.key === key ? { ...t, ...change } : t)))
  const moveUp = (i: number) => onChange([...value.slice(0, i - 1), value[i], value[i - 1], ...value.slice(i + 1)])
  const addOne = () => {
    onChange([...value, newDraft(value)])
    // The new type's name is the next thing to type.
    setTimeout(() => list.current?.querySelector<HTMLInputElement>('.type-edit:last-of-type input')?.focus(), 0)
  }
  return (
    <fieldset className="field apply-box" aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}>
      <legend>Types (optional)</legend>
      <p id={`${id}-hint`} className="hint">
        Employees choose one on a new job.
      </p>
      <div ref={list}>
        {value.map((t, i) => (
          <div key={t.key} role="group" aria-label={t.name.trim() || `Type ${i + 1}`} className="type-edit">
            <Field label="Name of the type">
              {(p) => <input {...p} type="text" autoComplete="off" maxLength={60} value={t.name} onChange={(e) => set(t.key, { name: e.target.value })} />}
            </Field>
            <Field label="Short note (optional)">
              {(p) => <input {...p} type="text" autoComplete="off" maxLength={100} value={t.note} onChange={(e) => set(t.key, { note: e.target.value })} />}
            </Field>
            <label className="check">
              <input type="checkbox" checked={t.perPerson} onChange={(e) => set(t.key, { perPerson: e.target.checked })} />
              Fee is for each person (asks how many people)
            </label>
            <Field label="Choices inside it (optional)" hint="One on each line, for example Commercial Use.">
              {(p) => <textarea {...p} rows={Math.min(6, Math.max(2, t.options.split('\n').length))} value={t.options} onChange={(e) => set(t.key, { options: e.target.value })} />}
            </Field>
            <div className="actions">
              {i > 0 && (
                <button type="button" className="btn" onClick={() => moveUp(i)}>
                  Move up
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onChange(value.filter((o) => o.key !== t.key))
                  add.current?.focus()
                }}
              >
                Remove{' '}
                <span className="visually-hidden">{t.name.trim() || `type ${i + 1}`}</span>
              </button>
            </div>
          </div>
        ))}
      </div>
      <button ref={add} type="button" className="btn" onClick={addOne}>
        Add a type
      </button>
      {error && (
        <p role="alert" id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </fieldset>
  )
}
