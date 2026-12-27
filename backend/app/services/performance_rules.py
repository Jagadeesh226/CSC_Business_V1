"""The rules of the leaderboard and the additional incentive, as plain
functions (client changes, 25 and 27 Dec 2026). No database here, so each rule is easy to read and to
check:

- place: more finished jobs come first; equal numbers share a place, and
  the next place is skipped (1, 1, 3). Nobody without a finished job has one.
- gold star: won by whoever finished the most jobs on a day that is over.
  When two finish equally many, both win one.
- additional incentive: every finished job is worth the amount an admin set
  for its department. A day's jobs earn it when the daily target was reached
  that day, so the days that were reached count even if the month falls
  short. When the month's target is reached, all jobs of the month earn it.
- fixed amount (months before 27 Dec 2026): for reaching the month's target,
  never before, plus an optional extra for every job above it.
"""

from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal


@dataclass
class Score:
    """One person's finished jobs in a period, by the day they count for."""

    by_day: dict[date, int] = field(default_factory=dict)
    last_finished_at: datetime | None = None

    @property
    def completed(self) -> int:
        return sum(self.by_day.values())

    @property
    def days_worked(self) -> int:
        """Days with at least one finished job."""
        return sum(1 for jobs in self.by_day.values() if jobs > 0)

    def on(self, day: date) -> int:
        return self.by_day.get(day, 0)

    def days_at(self, target: int) -> int:
        """Days on which the daily target was reached."""
        return sum(1 for jobs in self.by_day.values() if jobs >= target)


def places(completed: Mapping[int, int]) -> dict[int, int]:
    """Place by finished jobs, for everyone who finished at least one."""
    counts = sorted((n for n in completed.values() if n > 0), reverse=True)
    return {who: counts.index(n) + 1 for who, n in completed.items() if n > 0}


def day_winners(jobs_by_person: Mapping[int, int]) -> set[int]:
    """Whoever finished the most jobs; several people if they are equal."""
    best = max(jobs_by_person.values(), default=0)
    return {who for who, n in jobs_by_person.items() if n == best} if best else set()


def gold_stars(scores: Mapping[int, Score], today: date) -> Counter[int]:
    """Stars won per person. A day gives its star once it is over."""
    days: dict[date, dict[int, int]] = {}
    for who, score in scores.items():
        for day, jobs in score.by_day.items():
            if day < today:
                days.setdefault(day, {})[who] = jobs
    stars: Counter[int] = Counter()
    for jobs_by_person in days.values():
        stars.update(day_winners(jobs_by_person))
    return stars


def jobs_that_earn(
    days: Mapping[date, Mapping[int | None, int]],
    daily_target: int,
    monthly_target: int,
) -> Counter[int]:
    """Department -> the finished jobs of a month that earn its amount.
    ``days``: the jobs of each day, by department (None: a job without one,
    which helps to reach a target but earns nothing)."""
    per_day = {day: sum(jobs.values()) for day, jobs in days.items()}
    whole_month = sum(per_day.values()) >= monthly_target
    earning: Counter[int] = Counter()
    for day, jobs in days.items():
        if whole_month or per_day[day] >= daily_target:
            earning.update({d: n for d, n in jobs.items() if d is not None})
    return earning


def bonus_for(
    completed: int, target: int, amount: Decimal | None, extra: Decimal | None
) -> Decimal | None:
    """The fixed amount for reaching the target: null below it, or when none
    was set."""
    if completed < target or amount is None:
        return None
    return amount + (extra or Decimal(0)) * (completed - target)


def scores_from(rows: Iterable[tuple[int, date, int, datetime]]) -> dict[int, Score]:
    """(person, day, jobs, last finished at) rows, per person."""
    scores: dict[int, Score] = {}
    for who, day, jobs, last in rows:
        score = scores.setdefault(who, Score())
        score.by_day[day] = jobs
        if score.last_finished_at is None or last > score.last_finished_at:
            score.last_finished_at = last
    return scores
