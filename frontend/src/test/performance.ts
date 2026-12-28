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
  PayRead,
  PayState,
  Targets,
} from '../lib/types'

/** Made-up staff and numbers for the leaderboard, targets and pay tests. Today is Thursday 24 December 2026. */
export const TODAY = '2026-12-24'
/** 24 December 2026, 15:00 in India. */
export const NOW = new Date('2026-12-24T09:30:00Z')

const POLICE = { id: 4, name: 'Police', code: 'POLICE', tab: 'departments' as const }
const HEALTH = { id: 5, name: 'Health', code: 'HEALTH', tab: 'departments' as const }

export const makeTargets = (o: Partial<Targets> = {}): Targets => ({
  month: '2026-12',
  daily_target: 20,
  monthly_target: 500,
  bonus_amount: null,
  extra_per_job: null,
  job_amounts: [
    { category: POLICE, amount: '5.00' },
    { category: HEALTH, amount: '2.50' },
  ],
  ...o,
})

/** ₹500: 80 jobs of the police at ₹5 and 40 of health at ₹2.50; 12 of a department without an amount. */
export const EARNED = [
  { category: POLICE, jobs: 80, amount: '5.00', total: '400.00' },
  { category: HEALTH, jobs: 40, amount: '2.50', total: '100.00' },
  { category: { id: 6, name: 'Transport', code: 'TRANSPORT', tab: 'departments' as const }, jobs: 12, amount: null, total: '0.00' },
]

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

export const makePay = (o: Partial<PayRead> = {}): PayRead => ({
  id: 7,
  user: { id: 2, name: 'Asha Rao' },
  month: '2026-12',
  completed_jobs: 512,
  monthly_target: 500,
  salary: '15000.00',
  bonus: '500.00',
  extra: '250.00',
  total: '15750.00',
  compliment: 'Very good with customers.',
  improvement: 'Enter the fee on every job.',
  paid_by: { id: 1, name: 'Asha Admin' },
  paid_at: '2026-12-24T06:00:00Z',
  cancelled_at: null,
  cancelled_by: null,
  cancel_reason: null,
  ...o,
})

export const makePayState = (o: Partial<PayState> = {}): PayState => ({
  salary: '15000.00',
  bonus: '0.00',
  total: '15000.00',
  paid: null,
  bonus_items: [],
  bonus_when_paid: null,
  bonus_missing: false,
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
    bonus_paid: null,
  }))
  const dates = {
    today: [TODAY, TODAY],
    this_month: ['2026-12-01', TODAY],
    last_month: ['2026-11-01', '2026-11-30'],
  }[period]
  return { period, as_of: TODAY, date_from: dates[0], date_to: dates[1], target, items, last_winners: null, latest_bonuses: null, ...o }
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
  pay: makePayState(),
  ...o,
})

export const makeOverview = (employees: EmployeeStatus[], o: Partial<EmployeesOverview> = {}): EmployeesOverview => ({
  as_of: TODAY,
  month: '2026-12',
  days_left: 8,
  targets: makeTargets(),
  employees,
  bonuses_due: [],
  pays_due: [],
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
  pays: [],
  ...o,
})
