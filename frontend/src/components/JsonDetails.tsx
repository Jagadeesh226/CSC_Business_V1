/**
 * Shows audit details as plain text, exactly as the server sent them. Values the
 * server masked stay masked: there is no way to ask for more from here.
 */
function Value({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="hint">none</span>
  if (typeof value === 'string') return <>{value === '' ? <span className="hint">(empty)</span> : value}</>
  if (typeof value === 'number' || typeof value === 'boolean') return <>{String(value)}</>
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="hint">none</span>
    if (value.every((v) => v === null || typeof v !== 'object')) return <>{value.map((v) => String(v)).join(', ')}</>
    return (
      <ul className="plain-list">
        {value.map((v, i) => (
          <li key={i}>
            <Value value={v} />
          </li>
        ))}
      </ul>
    )
  }
  if (typeof value === 'object') return <Entries data={value as Record<string, unknown>} />
  return <>{String(value)}</>
}

function label(key: string): string {
  return key.replace(/_/g, ' ')
}

function Entries({ data }: { data: Record<string, unknown> }) {
  const keys = Object.keys(data)
  if (keys.length === 0) return <span className="hint">none</span>
  return (
    <dl className="json-details">
      {keys.map((k) => (
        <div key={k}>
          <dt>{label(k)}</dt>
          <dd>
            <Value value={data[k]} />
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function JsonDetails({ data }: { data: Record<string, unknown> | null | undefined }) {
  if (!data || Object.keys(data).length === 0) return <span className="hint">No details</span>
  return <Entries data={data} />
}
