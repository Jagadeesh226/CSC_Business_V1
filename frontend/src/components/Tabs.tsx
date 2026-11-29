import { useRef, type KeyboardEvent } from 'react'

/** Tabs with arrow-key navigation. The panel content is rendered by the caller. */
export function Tabs<K extends string>({
  label,
  tabs,
  active,
  onSelect,
}: {
  label: string
  tabs: { key: K; label: string }[]
  active: K
  onSelect: (key: K) => void
}) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  const onKey = (e: KeyboardEvent, index: number) => {
    let to = -1
    if (e.key === 'ArrowRight') to = (index + 1) % tabs.length
    else if (e.key === 'ArrowLeft') to = (index - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') to = 0
    else if (e.key === 'End') to = tabs.length - 1
    if (to < 0) return
    e.preventDefault()
    onSelect(tabs[to].key)
    refs.current[tabs[to].key]?.focus()
  }
  return (
    <div role="tablist" aria-label={label} className="tabs">
      {tabs.map((t, i) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          id={`tab-${t.key}`}
          aria-selected={active === t.key}
          aria-controls={`panel-${t.key}`}
          tabIndex={active === t.key ? 0 : -1}
          ref={(el) => {
            refs.current[t.key] = el
          }}
          onClick={() => onSelect(t.key)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}
