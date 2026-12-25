import { Link } from 'react-router-dom'
import { useMe } from '../auth/useAuth'
import { bonusRuleText, jobsText, monthName, nobodyText, rupees, standingText, useLeaderboard, useMyPerformance } from '../lib/performance'
import type { BonusState, MyPerformance } from '../lib/types'
import { Icon } from './Icon'
import { PlaceStar } from './PlaceStar'
import { ErrorNotice, Loading } from './Status'
import { TargetProgress } from './TargetMeter'

/** Home, employees: today's target job by job, the month and its bonus, and who is next to catch. */
export function MyTargetCard() {
  const me = useMe().data
  const mine = useMyPerformance()
  const board = useLeaderboard('today')
  const d = mine.data
  // A new month starts at 0, but last month's bonus may still be on its way.
  const lastMonth = d && bonusNews(d.last_month.bonus)
  return (
    <section className="card my-target" aria-labelledby="my-target-heading">
      <div>
        <h2 id="my-target-heading">My target today</h2>
        {mine.isPending && <Loading label="Loading your target..." />}
        {mine.isError && <ErrorNotice error={mine.error} onRetry={() => void mine.refetch()} />}
        {d && (
          <TargetProgress done={d.completed_today} target={d.targets.daily_target} marks>
            {board.data && (
              <p className="target-note">
                {standingText(board.data, me?.id)} <Link to="/leaderboard">Leaderboard</Link>
              </p>
            )}
          </TargetProgress>
        )}
      </div>
      {d && (
        <div>
          <h2>{monthName(d.targets.month)}</h2>
          <TargetProgress done={d.completed_this_month} target={d.targets.monthly_target}>
            <p className="target-note">
              {monthNote(d)} <Link to="/leaderboard/me">My jobs</Link>
            </p>
            {lastMonth && (
              <p className="target-note">
                {monthName(d.last_month.month)}: {jobsText(d.last_month.completed)}. {lastMonth}
              </p>
            )}
          </TargetProgress>
        </div>
      )}
    </section>
  )
}

/** What became of a month's bonus; null before the target is reached. */
function bonusNews({ bonus, status }: BonusState): string | null {
  if (bonus) return `You got a bonus of ${rupees(bonus.amount)}.`
  return status === 'due' ? 'You earned the bonus. It comes with your pay.' : null
}

/** The bonus this month: that it was earned or given, else what it is. */
function monthNote(d: MyPerformance): string {
  const news = bonusNews(d.bonus)
  if (news) return news
  const rule = bonusRuleText(d.targets)
  return rule ? `Bonus: ${rule}.` : `${d.bonus.jobs_to_go} more to reach the target.`
}

/** Rows shown on Home; the page has everyone. */
const TOP = 5

/** Home, everyone: who has finished the most jobs today. */
export function LeaderboardCard() {
  const me = useMe().data
  const board = useLeaderboard('today')
  const placed = board.data?.items.filter((i) => i.place !== null) ?? []
  const mine = placed.find((i) => i.user.id === me?.id)
  const top = placed.slice(0, TOP)
  // My own row is always there once I have a place.
  const rows = mine && !top.includes(mine) ? [...top.slice(0, TOP - 1), mine] : top
  return (
    <section className="card home-card home-card-flush" aria-labelledby="leaderboard-heading">
      <div className="home-card-head">
        <h2 id="leaderboard-heading">Leaderboard today</h2>
        <Link className="link-arrow" to="/leaderboard">
          See all<span className="visually-hidden"> of the leaderboard</span>
          <Icon name="arrow-right" />
        </Link>
      </div>
      {board.isPending && <Loading label="Loading the leaderboard..." />}
      {board.isError && <ErrorNotice error={board.error} onRetry={() => void board.refetch()} />}
      {board.data && rows.length === 0 && <p className="home-card-empty">{nobodyText(board.data)}</p>}
      {rows.length > 0 && (
        <ol className="board-short">
          {rows.map((i) => (
            <li key={i.user.id} data-me={i.user.id === me?.id || undefined}>
              <PlaceStar place={i.place} />
              <span className="board-name">
                {i.user.name}
                {i.user.id === me?.id && <span className="you">You</span>}
              </span>
              <span className="board-jobs">
                {i.completed}
                <span className="visually-hidden"> of {board.data?.target} jobs</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
