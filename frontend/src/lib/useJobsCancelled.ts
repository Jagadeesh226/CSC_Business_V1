import { useQueries } from '@tanstack/react-query'
import { api } from './api'
import { isCancelled } from './jobs'

/**
 * Whether every job using a document was cancelled (so the document is read-only).
 * `loading` is true until each job has answered, so edit controls never flash.
 * A job that cannot be read (for example not assigned to this employee) leaves
 * `allCancelled` false: the server's refusal is then shown instead.
 */
export function useJobsCancelled(jobIds: number[]): { loading: boolean; allCancelled: boolean } {
  const queries = useQueries({
    queries: jobIds.map((jid) => ({
      queryKey: ['job', jid],
      queryFn: () => api.get('/api/v1/jobs/{job_id}', { params: { job_id: jid } }),
    })),
  })
  return {
    loading: queries.some((q) => q.isPending),
    allCancelled: jobIds.length > 0 && queries.every((q) => q.isSuccess && isCancelled(q.data)),
  }
}
