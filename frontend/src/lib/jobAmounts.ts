import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { amountProblem, cleanAmount } from './performance'
import type { Targets } from './types'

/** Department -> what was typed as its amount for a job; empty is none. */
export type Amounts = Record<number, string>

/** Departments whose amount cannot be right, with what is wrong. */
export const amountProblems = (amounts: Amounts): [id: number, problem: string][] =>
  Object.entries(amounts).flatMap(([id, typed]) => {
    const problem = cleanAmount(typed) ? amountProblem(typed) : undefined
    return problem ? [[Number(id), problem]] : []
  })

/** The departments to choose from: those in use, and any that has an amount already. */
export function useDepartments(...targets: Targets[]) {
  const query = useQuery({
    queryKey: ['service-categories', 'departments-in-use'],
    queryFn: () => api.get('/api/v1/service-categories', { query: { active: true } }),
  })
  const names = new Map((query.data ?? []).map((c) => [c.id, c.name]))
  for (const t of targets) for (const { category } of t.job_amounts ?? []) if (!names.has(category.id)) names.set(category.id, category.name)
  return { query, names }
}
