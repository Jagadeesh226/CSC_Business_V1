import type { CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { useMe } from '../auth/useAuth'
import { dayLabel, monthLabel, standingText, useLeaderboard, winnersText } from '../lib/performance'
import { useUrlFilters } from '../lib/hooks'
import type { Leaderboard, LeaderboardPeriod } from '../lib/types'
import { HowJobsCount } from '../components/HowJobsCount'
import { Icon } from '../components/Icon'
import { GoldStars, PlaceStar } from '../components/PlaceStar'
import { Empty, ErrorNotice, Loading } from '../components/Status'

const PERIODS: [LeaderboardPeriod, string][] = [
  ['today', 'Today'],
  ['this_month', 'This month'],
  ['last_month', 'Last month'],
]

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
        <section className="card race" aria-labelledby="race-heading" data-stale={board.isPlaceholderData || undefined}>
          <header className="race-head">
            <h2 id="race-heading">{standingText(b, me?.id)}</h2>
            <p>{b.period === 'today' ? dayLabel(b.as_of) : monthLabel(b.date_from)}</p>
          </header>
          {b.items.length === 0 ? <Empty>No employees yet.</Empty> : <Lanes key={b.period} board={b} meId={me?.id} isAdmin={me?.role === 'admin'} />}
          <footer className="race-foot">
            {b.last_winners && <p>{winnersText(b.last_winners, b.as_of)}</p>}
            <p>{b.period === 'last_month' ? 'A gold star for every day finished in first place.' : 'Finish the day in first place to win a gold star.'}</p>
            {me?.role === 'employee' && <Link to="/leaderboard/me">See my jobs and bonus</Link>}
          </footer>
        </section>
      )}
    </div>
  )
}

/**
 * One lane per employee, racing to the finish line at the target. Everyone is on one scale:
 * up to the target, or up to the best number once someone is past it.
 */
function Lanes({ board, meId, isAdmin }: { board: Leaderboard; meId: number | undefined; isAdmin: boolean }) {
  const scale = Math.max(board.target, ...board.items.map((i) => i.completed))
  const share = (n: number) => `${(n / scale) * 100}%`
  return (
    <div className="lanes" style={{ '--finish': share(board.target) } as CSSProperties}>
      <div className="lanes-finish" aria-hidden="true">
        <span>
          <Icon name="flag" />
          {board.target}
        </span>
      </div>
      <ol>
        {board.items.map((i) => {
          const mine = i.user.id === meId
          const page = isAdmin ? `/employees/${i.user.id}` : mine ? '/leaderboard/me' : null
          return (
            <li key={i.user.id} className="lane" data-place={i.place ?? undefined} data-me={mine || undefined}>
              <PlaceStar place={i.place} />
              <span className="lane-who">
                {page ? <Link to={page}>{i.user.name}</Link> : <span>{i.user.name}</span>}
                {mine && <span className="you">You</span>}
                <GoldStars count={i.gold_stars} />
              </span>
              <span className="lane-track" aria-hidden="true">
                <span style={{ width: share(i.completed) }} />
              </span>
              <span className="lane-jobs">
                {i.completed}
                <span className="visually-hidden"> of {board.target} jobs</span>
                {i.target_met && (
                  <span className="lane-met" title="Target reached">
                    <Icon name="check" />
                    <span className="visually-hidden">Target reached</span>
                  </span>
                )}
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
