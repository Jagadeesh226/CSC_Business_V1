import { useQuery } from '@tanstack/react-query'
import { api } from './api'

/** Every department, switched-off ones last: their old jobs can still be looked up. */
export function useDepartments(enabled = true) {
  return useQuery({
    queryKey: ['service-categories', 'every'],
    queryFn: async () => {
      const all = await api.get('/api/v1/service-categories')
      return [...all.filter((d) => d.is_active), ...all.filter((d) => !d.is_active)]
    },
    enabled,
    staleTime: 5 * 60 * 1000,
  })
}

/** A department as a choice: its id and what is shown. */
export const departmentOption = (d: { id: number; name: string; is_active: boolean }): [string, string] => [
  String(d.id),
  d.is_active ? d.name : `${d.name} (inactive)`,
]
