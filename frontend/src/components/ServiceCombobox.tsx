import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Service } from '../lib/types'
import { groupServices } from '../lib/serviceSearch'
import { Icon } from './Icon'
import { useIsPhone } from '../lib/useMediaQuery'

/**
 * The Service box on New Job: type to search, or open it to browse every service by
 * department. Arrow keys move, Enter picks, Escape closes. A WAI-ARIA combobox with a
 * grouped listbox; the highlighted option is announced through aria-activedescendant.
 */
export function ServiceCombobox({
  services,
  categoryOrder,
  value,
  onChange,
  disabled,
}: {
  services: Service[]
  categoryOrder: Map<number, number>
  value: Service | null
  onChange: (service: Service | null) => void
  disabled?: boolean
}) {
  const id = useId()
  const inputId = `${id}-input`
  const listId = `${id}-list`
  const hintId = `${id}-hint`
  const optionId = (s: Service) => `${id}-opt-${s.id}`
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  // null: not typing, so the box shows the chosen service and the list shows everything.
  const [query, setQuery] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const isPhone = useIsPhone()

  const term = query ?? ''
  const groups = useMemo(() => groupServices(services, categoryOrder, term), [services, categoryOrder, term])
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

  const openList = (startAt?: Service | null) => {
    if (disabled) return
    const list = groupServices(services, categoryOrder, term).flatMap((g) => g.items)
    const at = startAt ? list.findIndex((s) => s.id === startAt.id) : -1
    setActive(at >= 0 ? at : 0)
    setOpen(true)
  }
  const close = () => {
    setOpen(false)
    setQuery(null)
  }
  const choose = (s: Service) => {
    onChange(s)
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

  const resultsText = !open
    ? ''
    : flat.length === 0
      ? `No service matches "${term.trim()}".`
      : browsing
        ? `${flat.length} ${flat.length === 1 ? 'service' : 'services'}, by department.`
        : `${flat.length} ${flat.length === 1 ? 'service matches' : 'services match'}.`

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
        Service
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
          aria-describedby={hintId}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          placeholder={value ? value.name : isPhone ? 'Search services' : 'Search or choose a service'}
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
        {value && !disabled && (
          <button
            type="button"
            className="combo-clear"
            aria-label="Clear service"
            onClick={() => {
              onChange(null)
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
          aria-label={open ? 'Close the service list' : 'Browse all services'}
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
        Type a service, department or code, or open the list to browse.
      </span>
      <span className="visually-hidden" role="status" aria-live="polite">
        {resultsText}
      </span>
      {/* A press anywhere in the list (a department title, the gaps, the scrollbar) keeps it open. */}
      <div className="combo-popup" hidden={!open} onMouseDown={(e) => e.preventDefault()}>
        {open && flat.length === 0 && <p className="combo-empty">{resultsText}</p>}
        <div id={listId} role="listbox" aria-label="Services" className="combo-list">
          {open &&
            groups.map((g) => (
              <div key={g.id} role="group" aria-labelledby={`${id}-g-${g.id}`} className="combo-group">
                <div id={`${id}-g-${g.id}`} role="presentation" className="combo-group-title">
                  {g.name}
                </div>
                {g.items.map((s) => {
                  const isActive = current?.id === s.id
                  const chosen = value?.id === s.id
                  return (
                    <div
                      key={s.id}
                      id={optionId(s)}
                      role="option"
                      aria-selected={isActive}
                      data-active={isActive || undefined}
                      className="combo-option"
                      // Keep focus in the box, so the click is not lost to blur.
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseMove={() => {
                        const at = flat.indexOf(s)
                        if (at !== active) setActive(at)
                      }}
                      onClick={() => choose(s)}
                    >
                      <span className="combo-option-name">{s.name}</span>
                      {chosen && <Icon name="check" />}
                    </div>
                  )
                })}
              </div>
            ))}
        </div>
      </div>
    </div>
  )
}
