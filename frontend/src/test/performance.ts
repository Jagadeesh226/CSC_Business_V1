import type {
  BonusRead,
  BonusState,
  EmployeePerformance,
  EmployeesOverview,
  EmployeeStatus,
  Leaderboard,
  LeaderboardEntry,
  LeaderboardPeriod,
  MyPerformance,
  Targets,
} from '../lib/types'

/** Made-up staff and numbers for the leaderboard, targets and bonus tests. Today is Thursday 24 December 2026. */
export const TODAY = '2026-12-24'
/** 24 December 2026, 15:00 in India. */
export const NOW = new Date('2026-12-24T09:30:00Z')

export const makeTargets = (o: Partial<Targets> = {}): Targets => ({
  month: '2026-12',
  daily_target: 20,
  monthly_target: 500,
  bonus_amount: '2000.00',
  extra_per_job: '10.00',
  ...o,
})

export const makeBonusState = (o: Partial<BonusState> = {}): BonusState => ({
  status: 'not_reached',
  jobs_to_go: 88,
  calculated_amount: null,
  bonus: null,
  ...o,
})

export const makeBonus = (o: Partial<BonusRead> = {}): BonusRead => ({
  id: 9,
  user: { id: 2, name: 'Asha Rao' },
  month: '2026-12',
  completed_jobs: 512,
  monthly_target: 500,
  calculated_amount: '2120.00',
  amount: '2120.00',
  note: null,
  given_by: { id: 1, name: 'Asha Admin' },
  given_at: '2026-12-24T06:00:00Z',
  cancelled_at: null,
  cancelled_by: null,
  cancel_reason: null,
  ...o,
})

/** [id, name, completed, place, gold stars] */
type Row = [number, string, number, number | null, number?]

export function makeBoard(rows: Row[], period: LeaderboardPeriod = 'today', o: Partial<Leaderboard> = {}): Leaderboard {
  const target = period === 'today' ? 20 : 500
  const items: LeaderboardEntry[] = rows.map(([id, name, completed, place, gold_stars = 0]) => ({
    user: { id, name },
    completed,
    place,
    target_met: completed >= target,
    gold_stars,
  }))
  const dates = {
    today: [TODAY, TODAY],
    this_month: ['2026-12-01', TODAY],
    last_month: ['2026-11-01', '2026-11-30'],
  }[period]
  return { period, as_of: TODAY, date_from: dates[0], date_to: dates[1], target, items, last_winners: null, ...o }
}

export const makeMine = (o: Partial<MyPerformance> = {}): MyPerformance => ({
  as_of: TODAY,
  days_left: 8,
  targets: makeTargets(),
  completed_today: 13,
  completed_this_month: 412,
  target_days: 9,
  gold_stars: 2,
  bonus: makeBonusState(),
  last_month: { month: '2026-11', completed: 430, monthly_target: 500, bonus: makeBonusState({ jobs_to_go: 70 }) },
  ...o,
})

export const makeStatus = (o: Partial<EmployeeStatus> = {}): EmployeeStatus => ({
  user: { id: 2, name: 'Asha Rao' },
  is_active: true,
  completed_today: 13,
  completed: 412,
  place: 1,
  target_days: 9,
  days_worked: 20,
  gold_stars: 2,
  last_finished_at: '2026-12-24T08:15:00Z',
  pending: 4,
  overdue: 1,
  follow_ups_due: 2,
  bonus: makeBonusState(),
  ...o,
})

export const makeOverview = (employees: EmployeeStatus[], o: Partial<EmployeesOverview> = {}): EmployeesOverview => ({
  as_of: TODAY,
  month: '2026-12',
  days_left: 8,
  targets: makeTargets(),
  employees,
  bonuses_due: [],
  ...o,
})

export const makePerformance = (o: Partial<EmployeePerformance> = {}): EmployeePerformance => ({
  ...makeStatus(),
  as_of: TODAY,
  month: '2026-12',
  days_left: 8,
  targets: makeTargets(),
  days: Array.from({ length: 24 }, (_, i) => ({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, completed: i === 11 ? 23 : i % 7 === 5 ? 0 : 15 })),
  open_again: 0,
  admin: { collected: '48350.00', repeated_jobs: 0, jobs_without_fees: 0 },
  ...o,
})
