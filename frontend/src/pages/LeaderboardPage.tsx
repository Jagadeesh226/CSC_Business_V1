import type { CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { useMe } from '../auth/useAuth'
import { bonusRuleText, dayLabel, jobsText, monthLabel, rupees, standingText, useLeaderboard, useTargets, winnersText } from '../lib/performance'
import { useUrlFilters } from '../lib/hooks'
import type { Leaderboard, LeaderboardEntry, LeaderboardPeriod, PaidBonuses } from '../lib/types'
import { Avatar } from '../components/Avatar'
import { HowJobsCount } from '../components/HowJobsCount'
import { Icon } from '../components/Icon'
import { GoldStars, PlaceStar } from '../components/PlaceStar'
import { Empty, ErrorNotice, Loading } from '../components/Status'

const PERIODS: [LeaderboardPeriod, string][] = [
  ['today', 'Today'],
  ['this_month', 'This month'],
  ['last_month', 'Last month'],
]

type Me = ReturnType<typeof useMe>['data']

export function LeaderboardPage() {
  const me = useMe().data
  const { params, update } = useUrlFilters()
  const period = PERIODS.find(([key]) => key === params.get('period'))?.[0] ?? 'today'
  const board = useLeaderboard(period)
  const b = board.data
  return (
    <div className="performance">
      <div className="page-head">
        <div className="title-help">
          <h1>Leaderboard</h1>
          <HowJobsCount />
        </div>
        <div className="seg-tabs" role="group" aria-label="Show">
          {PERIODS.map(([key, label]) => (
            <button key={key} type="button" className="seg-tab" aria-pressed={period === key} onClick={() => update({ period: key === 'today' ? '' : key })}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {board.isPending && <Loading label="Loading the leaderboard..." />}
      {board.isError && <ErrorNotice error={board.error} onRetry={() => void board.refetch()} />}
      {b && (
        <div className="board-page" data-stale={board.isPlaceholderData || undefined}>
          <Board key={b.period} board={b} me={me} />
          <BonusCard latest={b.latest_bonuses} />
        </div>
      )}
    </div>
  )
}

/** More people than this in the first three places (a morning with one job each) do not fit on the podium. */
const MAX_ON_PODIUM = 5
const STEPS = [
  [1, 'gold'],
  [2, 'silver'],
  [3, 'bronze'],
] as const

function Board({ board, me }: { board: Leaderboard; me: Me }) {
  const placed = board.items.filter((i) => i.place !== null && i.place <= 3)
  const podium = placed.length <= MAX_ON_PODIUM ? placed : []
  const rest = board.items.filter((i) => !podium.includes(i))
  return (
    <section className="card race" aria-labelledby="race-heading">
      <header className="race-head">
        <h2 id="race-heading">{standingText(board, me?.id)}</h2>
        <p>{board.period === 'today' ? dayLabel(board.as_of) : monthLabel(board.date_from)}</p>
        {board.items.length > 0 && podium.length === placed.length && <Podium entries={podium} target={board.target} me={me} />}
      </header>
      {board.items.length === 0 && <Empty>No employees yet.</Empty>}
      {rest.length > 0 && <Lanes entries={rest} target={board.target} me={me} />}
      <footer className="race-foot">
        {board.last_winners && <p>{winnersText(board.last_winners, board.as_of)}</p>}
        <p>{board.period === 'last_month' ? 'A gold star for every day finished in first place.' : 'Finish the day in first place to win a gold star.'}</p>
        {me?.role === 'employee' && <Link to="/leaderboard/me">See my jobs and pay</Link>}
      </footer>
    </section>
  )
}

/** The first three places on their steps. People with equal numbers stand on the same one. */
function Podium({ entries, target, me }: { entries: LeaderboardEntry[]; target: number; me: Me }) {
  return (
    <ol className="podium">
      {STEPS.map(([place, medal]) => {
        const people = entries.filter((i) => i.place === place)
        return (
          <li key={place} className="step" data-medal={medal} data-empty={people.length === 0 || undefined} aria-hidden={people.length === 0 || undefined}>
            {people.length > 0 && (
              <div className="step-people">
                {people.map((i) => (
                  <div key={i.user.id} className="winner" data-me={i.user.id === me?.id || undefined}>
                    <span className="winner-face">
                      <Avatar user={i.user} />
                      <PlaceStar place={i.place} />
                    </span>
                    <Who entry={i} me={me} />
                    <BonusChip amount={i.bonus_paid} />
                  </div>
                ))}
              </div>
            )}
            <span className="step-block">
              {people.length > 0 ? (
                <>
                  <strong>{people[0].completed}</strong>
                  <span>
                    <span className="visually-hidden">of {target} </span>
                    {people[0].completed === 1 ? 'job' : 'jobs'}
                  </span>
                  {people[0].target_met && (
                    <span className="step-met">
                      <Icon name="check" />
                      Target reached
                    </span>
                  )}
                </>
              ) : (
                <strong>{place}</strong>
              )}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** The name (a link for whoever may open the page behind it), "You" and the gold stars. */
function Who({ entry, me }: { entry: LeaderboardEntry; me: Me }) {
  const { user, gold_stars } = entry
  const mine = user.id === me?.id
  const page = me?.role === 'admin' ? `/employees/${user.id}` : mine ? '/leaderboard/me' : null
  return (
    <span className="lane-who">
      {page ? <Link to={page}>{user.name}</Link> : <span>{user.name}</span>}
      {mine && <span className="you">You</span>}
      <GoldStars count={gold_stars} />
    </span>
  )
}

/** The bonus paid for the month shown. */
function BonusChip({ amount }: { amount: string | null | undefined }) {
  if (!amount) return null
  return (
    <span className="bonus-chip">
      <Icon name="gift" />
      {rupees(amount)}
      <span className="visually-hidden"> bonus</span>
    </span>
  )
}

/**
 * Everyone after the podium, one lane each, racing to the finish line at the target. All are on one
 * scale: up to the target, or up to the best number here once someone is past it.
 */
function Lanes({ entries, target, me }: { entries: LeaderboardEntry[]; target: number; me: Me }) {
  const scale = Math.max(target, ...entries.map((i) => i.completed))
  const share = (n: number) => `${(n / scale) * 100}%`
  return (
    <div className="lanes" style={{ '--finish': share(target) } as CSSProperties}>
      <div className="lanes-finish" aria-hidden="true">
        <span>
          <Icon name="flag" />
          {target}
        </span>
      </div>
      <ol>
        {entries.map((i) => (
          <li key={i.user.id} className="lane" data-me={i.user.id === me?.id || undefined}>
            <PlaceStar place={i.place} />
            <span className="lane-person">
              <Avatar user={i.user} />
              <Who entry={i} me={me} />
              <BonusChip amount={i.bonus_paid} />
            </span>
            <span className="lane-track" aria-hidden="true">
              <span style={{ width: share(i.completed) }} />
            </span>
            <span className="lane-jobs">
              {i.completed}
              <span className="visually-hidden"> of {target} jobs</span>
              {i.target_met && (
                <span className="lane-met" title="Target reached">
                  <Icon name="check" />
                  <span className="visually-hidden">Target reached</span>
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** What there is to win, and who was paid it last. */
function BonusCard({ latest }: { latest: PaidBonuses | null | undefined }) {
  const targets = useTargets().data?.this_month
  const rule = targets && bonusRuleText(targets)
  if (!rule && !latest) return null
  return (
    <section className="card bonus-card" aria-labelledby="bonus-heading">
      <h2 id="bonus-heading">
        <Icon name="gift" />
        Bonus
      </h2>
      {rule && targets && (
        <p className="bonus-prize">
          <strong>{rupees(targets.bonus_amount)}</strong> for {jobsText(targets.monthly_target)} in a month
          {targets.extra_per_job && `, plus ${rupees(targets.extra_per_job)} for every job above`}
        </p>
      )}
      {latest ? (
        <>
          <h3>Paid for {monthLabel(latest.month)}</h3>
          <ul>
            {latest.items.map((b) => (
              <li key={b.user.id}>
                <Avatar user={b.user} />
                <span>{b.user.name}</span>
                <strong>{rupees(b.amount)}</strong>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="hint">Nobody has got one yet. Who will be the first?</p>
      )}
    </section>
  )
}
