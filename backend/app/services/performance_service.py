"""Leaderboard, own progress, and every employee's status with what to pay
them (client change, 25 Dec 2026; paying itself is in ``pay_service``).

Every number of finished jobs here is a count of job credits (see
``credit_service`` for whom a job counts for and when); places, gold stars
and the additional incentive (``bonus`` in code and in the API) are worked
out by the plain rules in ``performance_rules``.

Who sees what: the leaderboard (names and numbers of jobs) is for all staff;
an employee sees their own page and what they were paid; admins see
everybody's, and only admins set salaries and targets and pay. What a month
earned so far is shown to admins only (owner, 27 Dec 2026)."""

import calendar
import math
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models import User
from app.repositories import performance_repository as repo
from app.repositories import user_repository
from app.repositories.document_repository import users_by_id
from app.repositories.readiness_repository import business_today
from app.schemas.job import AssigneeRef
from app.schemas.performance import (
    BonusDue,
    BonusRead,
    BonusState,
    BonusStatus,
    CountedJob,
    CountedJobPage,
    DayCount,
    DayWinners,
    EmployeeAdminDetails,
    EmployeePerformance,
    EmployeesOverview,
    EmployeeStatus,
    JobCheck,
    Leaderboard,
    LeaderboardEntry,
    LeaderboardPeriod,
    MonthResult,
    MyPerformance,
    PayDue,
    PayState,
)
from app.services import job_service, pay_service
from app.services.errors import (
    BusinessRuleError,
    NotFoundError,
    PermissionDeniedError,
)
from app.services.performance_rules import (
    Score,
    day_winners,
    gold_stars,
    places,
    scores_from,
)
from app.services.target_service import (
    Rule,
    chosen_month,
    month_name,
    month_of,
    month_text,
    next_month,
    previous_month,
    rule_for,
    targets_read,
)

EMPLOYEE = pay_service.EMPLOYEE
# How far back the last gold star is looked for (holidays, a long weekend).
LAST_STAR_DAYS = 14
# How many months that are over are looked through for unpaid ones.
MONTHS_TO_PAY = 3


# ---------- a month and everyone's numbers in it ----------


def _days_left(month: date, today: date) -> int | None:
    """Days left in the month, today included; null when it is over."""
    if month != month_of(today):
        return None
    return calendar.monthrange(today.year, today.month)[1] - today.day + 1


@dataclass
class _Month:
    """One month on the centre's calendar, with every employee's score."""

    month: date
    today: date
    rule: Rule
    scores: dict[int, Score]
    stars: Counter[int]

    @property
    def is_current(self) -> bool:
        return self.month == month_of(self.today)

    def score(self, user_id: int) -> Score:
        return self.scores.get(user_id, Score())


def _load(db: Session, month: date, today: date) -> _Month:
    scores = scores_from(repo.daily_counts(db, month, next_month(month)))
    return _Month(
        month=month,
        today=today,
        rule=rule_for(db, month),
        scores=scores,
        stars=gold_stars(scores, today),
    )


def _is_active_employee(user: User) -> bool:
    return user.is_active and user.role == EMPLOYEE


def _people(db: Session, m: _Month) -> list[User]:
    """The active employees, and anyone else who finished jobs in the month
    as an employee (someone who left, or is an admin now)."""
    return repo.employees(db, next_month(m.month), set(m.scores))


def _on_board(m: _Month, people: list[User]) -> list[User]:
    """The board of a running month is for the people working here now; a
    month that is over keeps everyone who earned a place in it."""
    return [u for u in people if not m.is_current or _is_active_employee(u)]


# ---------- leaderboard ----------


def leaderboard(db: Session, period: LeaderboardPeriod) -> Leaderboard:
    today = business_today(db)
    this_month = month_of(today)
    last = period is LeaderboardPeriod.LAST_MONTH
    m = _load(db, previous_month(this_month) if last else this_month, today)
    daily = period is LeaderboardPeriod.TODAY
    target = m.rule.daily_target if daily else m.rule.monthly_target

    board = _on_board(m, _people(db, m))
    completed = {
        u.id: m.score(u.id).on(today) if daily else m.score(u.id).completed
        for u in board
    }
    place = places(completed)
    # By place; those without a finished job last. Names are in order already.
    no_place = len(board) + 1
    board = sorted(board, key=lambda u: place.get(u.id, no_place))
    return Leaderboard(
        period=period,
        as_of=today,
        date_from=today if daily else m.month,
        date_to=today if m.is_current else next_month(m.month) - timedelta(days=1),
        target=target,
        items=[
            LeaderboardEntry(
                user=AssigneeRef.model_validate(u),
                place=place.get(u.id),
                completed=completed[u.id],
                target_met=completed[u.id] >= target,
                gold_stars=m.stars[u.id],
            )
            for u in board
        ],
        last_winners=_last_winners(db, today) if daily else None,
    )


def _last_winners(db: Session, today: date) -> DayWinners | None:
    """Who won the last gold star: the latest day that is over and on which
    an employee finished a job."""
    earliest = today - timedelta(days=LAST_STAR_DAYS)
    day = repo.last_day_with_jobs(db, earliest, today)
    if day is None:
        return None
    jobs = {
        who: n for who, _, n, _ in repo.daily_counts(db, day, day + timedelta(days=1))
    }
    winners = day_winners(jobs)
    users = sorted(users_by_id(db, winners).values(), key=lambda u: (u.name, u.id))
    return DayWinners(
        day=day,
        completed=max(jobs.values()),
        users=[AssigneeRef.model_validate(u) for u in users],
    )


# ---------- additional incentive ----------


def _bonus_state(
    rule: Rule, completed: int, given: BonusRead | None, earned: Decimal | None
) -> BonusState:
    """``earned``: so far; None for an employee, who is not shown it."""
    if given is not None:
        status = BonusStatus.GIVEN
    elif completed >= rule.monthly_target:
        status = BonusStatus.DUE
    else:
        status = BonusStatus.NOT_REACHED
    return BonusState(
        status=status,
        jobs_to_go=max(0, rule.monthly_target - completed),
        calculated_amount=earned,
        bonus=given,
    )


def _paid_bonus(
    db: Session, user_id: int, month: date, *, for_admin: bool = False
) -> BonusRead | None:
    pay = repo.paid_bonus(db, user_id, month)
    if pay is None:
        return None
    return pay_service.bonus_reads(db, [pay], for_admin=for_admin)[pay.id]


# ---------- own progress ----------


def my_performance(db: Session, user: User) -> MyPerformance:
    today = business_today(db)
    m = _load(db, month_of(today), today)
    score = m.score(user.id)
    last = previous_month(m.month)
    last_rule = rule_for(db, last)
    last_completed = repo.completed_in(db, user.id, last, m.month)
    return MyPerformance(
        as_of=today,
        days_left=_days_left(m.month, today),
        targets=targets_read(m.month, m.rule),
        completed_today=score.on(today),
        completed_this_month=score.completed,
        target_days=score.days_at(m.rule.daily_target),
        gold_stars=m.stars[user.id],
        bonus=_bonus_state(
            m.rule, score.completed, _paid_bonus(db, user.id, m.month), None
        ),
        last_month=MonthResult(
            month=month_text(last),
            completed=last_completed,
            monthly_target=last_rule.monthly_target,
            bonus=_bonus_state(
                last_rule, last_completed, _paid_bonus(db, user.id, last), None
            ),
        ),
    )


# ---------- every employee ----------


def _status(
    m: _Month,
    user: User,
    place: int | None,
    work: tuple[int, int, int],
    given: BonusRead | None,
    pay: PayState | None,
) -> EmployeeStatus:
    score = m.score(user.id)
    pending, overdue, follow_ups_due = work
    return EmployeeStatus(
        user=AssigneeRef.model_validate(user),
        is_active=_is_active_employee(user),
        completed_today=score.on(m.today) if m.is_current else None,
        completed=score.completed,
        place=place,
        target_days=score.days_at(m.rule.daily_target),
        days_worked=score.days_worked,
        gold_stars=m.stars[user.id],
        last_finished_at=score.last_finished_at,
        pending=pending,
        overdue=overdue,
        follow_ups_due=follow_ups_due,
        # ``pay`` is only there for an admin.
        bonus=_bonus_state(
            m.rule, score.completed, given, (pay.bonus or None) if pay else None
        ),
        pay=pay,
    )


def _month_places(m: _Month, people: list[User]) -> dict[int, int]:
    return places({u.id: m.score(u.id).completed for u in _on_board(m, people)})


NO_WORK = (0, 0, 0)


def employees(db: Session, month: str | None) -> EmployeesOverview:
    today = business_today(db)
    m = _load(db, chosen_month(month, today), today)
    people = _people(db, m)
    place = _month_places(m, people)
    work = repo.open_work(db, today, datetime.now(UTC))
    salaries = repo.salaries(db, m.month)
    standing = repo.standing_pays(db, m.month)
    paid = pay_service.reads(db, list(standing.values()))
    given = pay_service.bonus_reads(db, list(standing.values()), for_admin=True)
    earned = pay_service.earned_in(db, m.month, m.rule)
    departments = repo.departments(db)

    def status(user: User) -> EmployeeStatus:
        pay_id = standing[user.id].id if user.id in standing else None
        return _status(
            m,
            user,
            place.get(user.id),
            work.get(user.id, NO_WORK),
            given.get(pay_id),
            pay_service.state(
                m.rule,
                earned.get(user.id, pay_service.Earned()),
                departments,
                salaries.get(user.id),
                standing.get(user.id),
                paid.get(pay_id),
            ),
        )

    return EmployeesOverview(
        as_of=today,
        month=month_text(m.month),
        days_left=_days_left(m.month, today),
        targets=targets_read(m.month, m.rule, departments),
        employees=[status(user) for user in people],
        bonuses_due=_bonuses_due(db, today),
        pays_due=_pays_due(db, today),
    )


def _pays_due(db: Session, today: date) -> list[PayDue]:
    """Months that are over and not fully paid, the longest waiting first."""
    due = []
    month = month_of(today)
    for _ in range(MONTHS_TO_PAY):
        month = previous_month(month)
        m = _load(db, month, today)
        salaries = repo.salaries(db, month)
        standing = repo.standing_pays(db, month)
        earned_by = pay_service.earned_in(db, month, m.rule)
        waiting = []
        for user in _people(db, m):
            earned = earned_by.get(user.id, pay_service.Earned())
            salary, bonus = salaries.get(user.id), earned.amount or pay_service.ZERO
            total = (salary or pay_service.ZERO) + bonus
            paid = standing.get(user.id)
            missing = pay_service.is_missing(earned, paid)
            if total > 0 and (paid is None or missing):
                waiting.append(
                    PayDue(
                        user=AssigneeRef.model_validate(user),
                        month=month_text(month),
                        salary=salary,
                        bonus=bonus,
                        total=total,
                        bonus_missing=missing,
                    )
                )
        due = waiting + due
    return due


def _bonuses_due(db: Session, today: date) -> list[BonusDue]:
    """Last month's first: it is waiting longer."""
    due = []
    this_month = month_of(today)
    for month in (previous_month(this_month), this_month):
        rule = rule_for(db, month)
        given = {
            who for who, pay in repo.standing_pays(db, month).items() if pay.bonus > 0
        }
        scores = scores_from(repo.daily_counts(db, month, next_month(month)))
        reached = {
            who: score.completed
            for who, score in scores.items()
            if score.completed >= rule.monthly_target and who not in given
        }
        users = users_by_id(db, set(reached))
        earned = pay_service.earned_in(db, month, rule) if reached else {}
        due += [
            BonusDue(
                user=AssigneeRef.model_validate(users[who]),
                month=month_text(month),
                completed=completed,
                monthly_target=rule.monthly_target,
                calculated_amount=earned[who].amount,
            )
            for who, completed in sorted(
                reached.items(), key=lambda item: (-item[1], users[item[0]].name)
            )
        ]
    return due


# ---------- one employee ----------


def _employee_for(db: Session, viewer: User, user_id: int) -> User:
    """The employee, for an admin or for themselves."""
    if not job_service.is_admin(viewer) and viewer.id != user_id:
        raise PermissionDeniedError("You can only see your own work.")
    user = user_repository.get_user(db, user_id)
    if not pay_service.is_employee(db, user):
        raise NotFoundError(pay_service.EMPLOYEE_NOT_FOUND)
    return user


def employee(
    db: Session, viewer: User, user_id: int, month: str | None
) -> EmployeePerformance:
    user = _employee_for(db, viewer, user_id)
    today = business_today(db)
    m = _load(db, chosen_month(month, today), today)
    after = next_month(m.month)
    place = _month_places(m, _people(db, m))
    work = repo.open_work(db, today, datetime.now(UTC), user_id)
    last_day = min(today, after - timedelta(days=1))
    score = m.score(user_id)
    pays = repo.last_pays(db, user_id, pay_service.LAST_PAYS)
    paid = pay_service.reads(db, pays)
    details = pay = departments = None
    is_admin = job_service.is_admin(viewer)
    if is_admin:
        departments = repo.departments(db)
        pay = pay_service.state_of(db, user_id, m.month, m.rule)
        repeated, without_fees = repo.worth_checking(db, user_id, m.month, after)
        details = EmployeeAdminDetails(
            collected=repo.collected(db, user_id, m.month, after),
            repeated_jobs=repeated,
            jobs_without_fees=without_fees,
        )
    status = _status(
        m,
        user,
        place.get(user_id),
        work.get(user_id, NO_WORK),
        _paid_bonus(db, user_id, m.month, for_admin=is_admin),
        pay,
    )
    return EmployeePerformance(
        **status.model_dump(),
        as_of=today,
        month=month_text(m.month),
        days_left=_days_left(m.month, today),
        targets=targets_read(m.month, m.rule, departments),
        days=[
            DayCount(day=day, completed=score.on(day))
            for day in (
                m.month + timedelta(days=n)
                for n in range((last_day - m.month).days + 1)
            )
        ],
        open_again=repo.open_again(db, user_id, m.month, after),
        admin=details,
        pays=[paid[p.id] for p in pays],
    )


def employee_jobs(
    db: Session,
    viewer: User,
    user_id: int,
    *,
    month: str | None,
    day: date | None,
    check: JobCheck | None,
    page: int,
    page_size: int,
) -> CountedJobPage:
    """The jobs that count for an employee in a month, newest first. An
    employee sees those they may still open."""
    _employee_for(db, viewer, user_id)
    admin = job_service.is_admin(viewer)
    if check is not None and not admin:
        raise PermissionDeniedError("Admin access required.")
    first = chosen_month(month, business_today(db))
    if day is not None and month_of(day) != first:
        raise BusinessRuleError(f"The day must be in {month_name(first)}.")
    rows, total = repo.counted_jobs(
        db,
        user_id,
        first,
        next_month(first),
        on=(day, day + timedelta(days=1)) if day else None,
        repeated=check is JobCheck.REPEATED,
        no_fees=check is JobCheck.NO_FEES,
        only_visible=not admin,
        offset=(page - 1) * page_size,
        limit=page_size,
    )
    jobs = {
        j.id: j
        for j in job_service.reads_for_ids(db, [job_id for job_id, _, _ in rows])
    }
    return CountedJobPage(
        items=[
            CountedJob(
                job=jobs[job_id],
                counted_at=counted_at,
                repeated=repeated if admin else None,
            )
            for job_id, counted_at, repeated in rows
        ],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=math.ceil(total / page_size) if total else 0,
    )
