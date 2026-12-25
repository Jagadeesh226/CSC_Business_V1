import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from './Icon'
import { useIsPhone } from '../lib/useMediaQuery'

interface Option {
  id: number
  name: string
}
export interface ComboGroup<T extends Option> {
  id: number
  /** No title: a plain list. */
  name: string | null
  items: T[]
}
interface Words {
  /** What is chosen, for "1 service matches" and "3 services match". */
  one: string
  many: string
  /** Added when everything is shown, such as ", by department". */
  order?: string
  /** Read out by screen readers. */
  help: string
  open: string
  close: string
  list: string
  clear?: string
  placeholder: string
  phonePlaceholder: string
}

/**
 * A box to type in and search, or to open and browse everything. Arrow keys move, Enter picks,
 * Escape closes. A WAI-ARIA combobox with a listbox, in groups when they have names; the
 * highlighted option is announced through aria-activedescendant.
 */
export function Combobox<T extends Option>({
  label,
  words,
  find,
  value,
  onChange,
  onClear,
  disabled,
  describedBy,
}: {
  label: string
  words: Words
  /** What to show for the typed text ('' shows everything). Keep it stable between renders. */
  find: (term: string) => ComboGroup<T>[]
  value: Option | null
  onChange: (option: T) => void
  /** Without it there is no Clear button. */
  onClear?: () => void
  disabled?: boolean
  /** The id of a visible hint. */
  describedBy?: string
}) {
  const id = useId()
  const inputId = `${id}-input`
  const listId = `${id}-list`
  const hintId = `${id}-hint`
  const optionId = (o: Option) => `${id}-opt-${o.id}`
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  // null: not typing, so the box shows the chosen option and the list shows everything.
  const [query, setQuery] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const isPhone = useIsPhone()

  const term = query ?? ''
  const groups = useMemo(() => find(term), [find, term])
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups])
  const current = open && flat.length > 0 ? flat[Math.min(active, flat.length - 1)] : undefined
  const browsing = term.trim() === ''

  // Keep the highlighted option in view while moving with the keys.
  useLayoutEffect(() => {
    if (!current) return
    document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' })
    // optionId depends only on the stable id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current])

  const openList = (startAt?: Option | null) => {
    if (disabled) return
    const at = startAt ? flat.findIndex((o) => o.id === startAt.id) : -1
    setActive(at >= 0 ? at : 0)
    setOpen(true)
  }
  const close = () => {
    setOpen(false)
    setQuery(null)
  }
  const choose = (o: T) => {
    onChange(o)
    setOpen(false)
    setQuery(null)
    inputRef.current?.focus()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) return openList(value)
      if (flat.length === 0) return
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((i) => (Math.min(i, flat.length - 1) + step + flat.length) % flat.length)
    } else if (e.key === 'Enter') {
      // While the list is open or a search is typed, Enter picks (or does nothing) and never submits
      // the form; with the list closed and nothing typed it submits, like any other text field.
      if (open || query !== null) e.preventDefault()
      if (open && current) choose(current)
    } else if (e.key === 'Escape') {
      if (open || query !== null) {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    } else if (e.key === 'Home' && open && flat.length > 0 && query === null) {
      e.preventDefault()
      setActive(0)
    } else if (e.key === 'End' && open && flat.length > 0 && query === null) {
      e.preventDefault()
      setActive(flat.length - 1)
    }
  }

  const count = `${flat.length} ${flat.length === 1 ? words.one : words.many}`
  const resultsText = !open
    ? ''
    : flat.length === 0
      ? browsing
        ? `No ${words.many} to choose from.`
        : `No ${words.one} matches "${term.trim()}".`
      : browsing
        ? `${count}${words.order ?? ''}.`
        : `${count} ${flat.length === 1 ? 'matches' : 'match'}.`

  return (
    <div
      className="combo"
      data-open={open || undefined}
      onBlur={(e) => {
        // Focus left the whole box (not just moved to the list or the buttons): close it.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) close()
      }}
    >
      <label htmlFor={inputId} className="combo-label">
        {label}
      </label>
      <div className="combo-control">
        <Icon name="search" />
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current ? optionId(current) : undefined}
          aria-describedby={describedBy ? `${hintId} ${describedBy}` : hintId}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          placeholder={value ? value.name : isPhone ? words.phonePlaceholder : words.placeholder}
          enterKeyHint="search"
          value={query ?? value?.name ?? ''}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
            setOpen(true)
          }}
          onClick={(e) => {
            // Typing then replaces the chosen name instead of adding to it.
            if (query === null) e.currentTarget.select()
            if (!open) openList(value)
          }}
          onFocus={(e) => {
            if (query === null) e.currentTarget.select()
            // Phones: bring the box to the top, so the list fits above the on-screen keyboard.
            if (isPhone) {
              const box = e.currentTarget
              window.setTimeout(() => box.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 250)
            }
          }}
          onKeyDown={onKeyDown}
        />
        {onClear && value && !disabled && (
          <button
            type="button"
            className="combo-clear"
            aria-label={words.clear}
            onClick={() => {
              onClear()
              setQuery(null)
              inputRef.current?.focus()
            }}
          >
            <Icon name="close" />
          </button>
        )}
        <button
          type="button"
          className="combo-toggle"
          aria-label={open ? words.close : words.open}
          aria-expanded={open}
          aria-controls={listId}
          tabIndex={-1}
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (open) close()
            else {
              setQuery(null)
              openList(value)
              inputRef.current?.focus()
            }
          }}
        >
          <Icon name="chevron-down" />
        </button>
      </div>
      <span id={hintId} className="visually-hidden">
        {words.help}
      </span>
      <span className="visually-hidden" role="status" aria-live="polite">
        {resultsText}
      </span>
      {/* A press anywhere in the list (a group's title, the gaps, the scrollbar) keeps it open. */}
      <div className="combo-popup" hidden={!open} onMouseDown={(e) => e.preventDefault()}>
        {open && flat.length === 0 && <p className="combo-empty">{resultsText}</p>}
        <div id={listId} role="listbox" aria-label={words.list} className="combo-list">
          {open &&
            groups.map((g) => {
              const options = g.items.map((o) => {
                const isActive = current?.id === o.id
                return (
                  <div
                    key={o.id}
                    id={optionId(o)}
                    role="option"
                    aria-selected={isActive}
                    data-active={isActive || undefined}
                    className="combo-option"
                    // Keep focus in the box, so the click is not lost to blur.
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => {
                      const at = flat.indexOf(o)
                      if (at !== active) setActive(at)
                    }}
                    onClick={() => choose(o)}
                  >
                    <span className="combo-option-name">{o.name}</span>
                    {value?.id === o.id && <Icon name="check" />}
                  </div>
                )
              })
              if (g.name === null) return options
              return (
                <div key={g.id} role="group" aria-labelledby={`${id}-g-${g.id}`} className="combo-group">
                  <div id={`${id}-g-${g.id}`} role="presentation" className="combo-group-title">
                    {g.name}
                  </div>
                  {options}
                </div>
              )
            })}
        </div>
      </div>
    </div>
  )
}
