import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { Field } from './Field'

/**
 * Narrows a list to one person. Everyone with an account can be picked, people
 * who have left too, because what they did stays on record. For pages or parts
 * of pages that only admins see: the server gives nobody else the list of users.
 */
export function PersonFilter({ label, value, onChange }: { label: string; value: number | undefined; onChange: (id: string) => void }) {
  const people = useQuery({
    queryKey: ['users', 'admin', 'everyone'],
    queryFn: () => api.get('/api/v1/users', { query: { page_size: 100 } }),
  })
  const items = people.data?.items ?? []
  return (
    <Field label={label}>
      {(p) => (
        <select {...p} value={value ? String(value) : ''} onChange={(e) => onChange(e.target.value)}>
          <option value="">Anyone</option>
          {value && !items.some((u) => u.id === value) && <option value={value}>User {value}</option>}
          {items.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
              {u.is_active ? '' : ' (inactive)'}
            </option>
          ))}
        </select>
      )}
    </Field>
  )
}
