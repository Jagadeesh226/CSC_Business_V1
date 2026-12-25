import { useCallback } from 'react'
import type { Service } from '../lib/types'
import { groupServices } from '../lib/serviceSearch'
import { Combobox } from './Combobox'

const WORDS = {
  one: 'service',
  many: 'services',
  order: ', by department',
  help: 'Type a service, department or code, or open the list to browse.',
  open: 'Browse all services',
  close: 'Close the service list',
  list: 'Services',
  clear: 'Clear service',
  placeholder: 'Search or choose a service',
  phonePlaceholder: 'Search services',
}

/** The Service box on New Job: type to search, or open it to browse every service by department. */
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
  const find = useCallback((term: string) => groupServices(services, categoryOrder, term), [services, categoryOrder])
  return <Combobox label="Service" words={WORDS} find={find} value={value} onChange={onChange} onClear={() => onChange(null)} disabled={disabled} />
}
