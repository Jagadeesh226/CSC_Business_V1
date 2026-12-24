"""Leaderboard, own progress, every employee's status, and giving the bonus
(client change, 25 Dec 2026).

Every number of finished jobs here is a count of job credits (see
``credit_service`` for whom a job counts for and when); places, gold stars
and the bonus are worked out by the plain rules in ``performance_rules``.

Who sees what: the leaderboard (names and numbers of jobs) is for all staff;
an employee sees their own page and bonus; admins see everybody's, and only
admins give or undo a bonus and set targets."""

import calendar
import math
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import EmployeeBonus, User
from app.repositories import performance_repository as repo
from app.repositories import user_repository
from app.repositories.document_repository import users_by_id
from app.repositories.readiness_repository import business_today
from app.schemas.job import AssigneeRef
from app.schemas.performance import (
    BonusCreate,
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
)
from app.services import audit_service, job_service, notification_service
from app.services.errors import (
    BusinessRuleError,
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
)
from app.services.performance_rules import (
    Score,
    bonus_for,
    day_winners,
    gold_stars,
    places,
    scores_from,
)
from app.services.target_service import (
    Rule,
    month_name,
    month_of,
    month_text,
    next_month,
    previous_month,
    rule_for,
    targets_read,
)

EMPLOYEE = "employee"
EMPLOYEE_NOT_FOUND = "Employee not found."
# How far back the last gold star is looked for (holidays, a long weekend).
LAST_STAR_DAYS = 14


# ---------- a month and everyone's numbers in it ----------


def _first_day(month: str | None, today: date) -> date:
    """'2026-12' as its first day; this month's when not given."""
    if month is None:
        return month_of(today)
    first = date(int(month[:4]), int(month[5:]), 1)
    if first > today:
        raise BusinessRuleError("Choose this month or an earlier one.")
    return first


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


# ---------- bonus ----------


def _bonus_reads(db: Session, bonuses: list[EmployeeBonus]) -> dict[int, BonusRead]:
    users = users_by_id(
        db,
        {i for b in bonuses for i in (b.user_id, b.given_by, b.cancelled_by)},
    )

    def ref(user_id: int | None) -> AssigneeRef | None:
        return AssigneeRef.model_validate(users[user_id]) if user_id else None

    return {
        b.id: BonusRead(
            id=b.id,
            user=ref(b.user_id),
            month=month_text(b.month),
            completed_jobs=b.completed_jobs,
            monthly_target=b.monthly_target,
            calculated_amount=b.calculated_amount,
            amount=b.amount,
            note=b.note,
            given_by=ref(b.given_by),
            given_at=b.given_at,
            cancelled_at=b.cancelled_at,
            cancelled_by=ref(b.cancelled_by),
            cancel_reason=b.cancel_reason,
        )
        for b in bonuses
    }


def _bonus_state(rule: Rule, completed: int, given: BonusRead | None) -> BonusState:
    if given is not None:
        status = BonusStatus.GIVEN
    elif completed >= rule.monthly_target:
        status = BonusStatus.DUE
    else:
        status = BonusStatus.NOT_REACHED
    return BonusState(
        status=status,
        jobs_to_go=max(0, rule.monthly_target - completed),
        calculated_amount=_calculated(rule, completed),
        bonus=given,
    )


def _calculated(rule: Rule, completed: int):
    return bonus_for(
        completed, rule.monthly_target, rule.bonus_amount, rule.extra_per_job
    )


def _own_bonus(db: Session, user_id: int, month: date) -> BonusRead | None:
    bonus = repo.standing_bonus(db, user_id, month)
    return _bonus_reads(db, [bonus])[bonus.id] if bonus else None


def give_bonus(db: Session, user_id: int, data: BonusCreate, actor: User) -> BonusRead:
    """Record the bonus of one employee for one month (admins only, checked
    by the route). Only for a month whose target was reached, and once."""
    month = _first_day(data.month, business_today(db))
    # The person's row is locked, so two admins cannot give it at once.
    user = user_repository.get_user_for_update(db, user_id)
    if user is None:
        raise NotFoundError(EMPLOYEE_NOT_FOUND)
    name = month_name(month)
    already = f"{user.name} already got the bonus for {name}."
    if repo.standing_bonus(db, user_id, month) is not None:
        raise ConflictError(already)
    rule = rule_for(db, month)
    completed = repo.completed_in(db, user_id, month, next_month(month))
    if completed < rule.monthly_target:
        raise BusinessRuleError(
            f"The bonus needs {rule.monthly_target} completed jobs in a month. "
            f"{user.name} completed {completed} in {name}."
        )
    bonus = EmployeeBonus(
        user_id=user_id,
        month=month,
        completed_jobs=completed,
        monthly_target=rule.monthly_target,
        calculated_amount=_calculated(rule, completed),
        amount=data.amount,
        note=data.note or None,
        given_by=actor.id,
    )
    try:
        db.add(bonus)
        db.flush()
    except IntegrityError:
        db.rollback()
        raise ConflictError(already) from None
    audit_service.record(
        db,
        action="bonus_given",
        entity_type="employee_bonus",
        entity_id=bonus.id,
        user_id=actor.id,
        details={
            "user_id": user_id,
            "month": data.month,
            "completed_jobs": completed,
            "monthly_target": rule.monthly_target,
            "calculated_amount": bonus.calculated_amount,
            "amount": data.amount,
        },
    )
    notification_service.bonus_given(
        db,
        bonus_id=bonus.id,
        user_id=user_id,
        month=data.month,
        month_name=name,
        completed=completed,
        amount=f"₹{data.amount:,.2f}",
        note=bonus.note,
    )
    db.commit()
    db.refresh(bonus)
    return _bonus_reads(db, [bonus])[bonus.id]


def cancel_bonus(db: Session, bonus_id: int, reason: str, actor: User) -> BonusRead:
    """Undo a bonus given by mistake (admins only, checked by the route).
    The record stays, with who undid it and why; it can be given again."""
    bonus = repo.bonus_for_update(db, bonus_id)
    if bonus is None:
        raise NotFoundError("Bonus not found.")
    if bonus.cancelled_at is not None:
        raise ConflictError("This bonus was already undone.")
    bonus.cancelled_at = datetime.now(UTC)
    bonus.cancelled_by = actor.id
    bonus.cancel_reason = reason
    audit_service.record(
        db,
        action="bonus_cancelled",
        entity_type="employee_bonus",
        entity_id=bonus.id,
        user_id=actor.id,
        details={
            "user_id": bonus.user_id,
            "month": month_text(bonus.month),
            "amount": bonus.amount,
            "reason": reason,
        },
    )
    notification_service.bonus_cancelled(db, bonus.id)
    db.commit()
    db.refresh(bonus)
    return _bonus_reads(db, [bonus])[bonus.id]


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
        bonus=_bonus_state(m.rule, score.completed, _own_bonus(db, user.id, m.month)),
        last_month=MonthResult(
            month=month_text(last),
            completed=last_completed,
            monthly_target=last_rule.monthly_target,
            bonus=_bonus_state(
                last_rule, last_completed, _own_bonus(db, user.id, last)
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
        bonus=_bonus_state(m.rule, score.completed, given),
    )


def _month_places(m: _Month, people: list[User]) -> dict[int, int]:
    return places({u.id: m.score(u.id).completed for u in _on_board(m, people)})


NO_WORK = (0, 0, 0)


def employees(db: Session, month: str | None) -> EmployeesOverview:
    today = business_today(db)
    m = _load(db, _first_day(month, today), today)
    people = _people(db, m)
    place = _month_places(m, people)
    work = repo.open_work(db, today, datetime.now(UTC))
    standing = repo.standing_bonuses(db, m.month)
    reads = _bonus_reads(db, list(standing.values()))
    return EmployeesOverview(
        as_of=today,
        month=month_text(m.month),
        days_left=_days_left(m.month, today),
        targets=targets_read(m.month, m.rule),
        employees=[
            _status(
                m,
                user,
                place.get(user.id),
                work.get(user.id, NO_WORK),
                reads[standing[user.id].id] if user.id in standing else None,
            )
            for user in people
        ],
        bonuses_due=_bonuses_due(db, today),
    )


def _bonuses_due(db: Session, today: date) -> list[BonusDue]:
    """Last month's first: it is waiting longer."""
    due = []
    this_month = month_of(today)
    for month in (previous_month(this_month), this_month):
        rule = rule_for(db, month)
        given = repo.standing_bonuses(db, month)
        scores = scores_from(repo.daily_counts(db, month, next_month(month)))
        reached = {
            who: score.completed
            for who, score in scores.items()
            if score.completed >= rule.monthly_target and who not in given
        }
        users = users_by_id(db, set(reached))
        due += [
            BonusDue(
                user=AssigneeRef.model_validate(users[who]),
                month=month_text(month),
                completed=completed,
                monthly_target=rule.monthly_target,
                calculated_amount=_calculated(rule, completed),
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
    if user is None or (user.role != EMPLOYEE and not repo.was_employee(db, user_id)):
        raise NotFoundError(EMPLOYEE_NOT_FOUND)
    return user


def employee(
    db: Session, viewer: User, user_id: int, month: str | None
) -> EmployeePerformance:
    user = _employee_for(db, viewer, user_id)
    today = business_today(db)
    m = _load(db, _first_day(month, today), today)
    after = next_month(m.month)
    place = _month_places(m, _people(db, m))
    work = repo.open_work(db, today, datetime.now(UTC), user_id)
    status = _status(
        m,
        user,
        place.get(user_id),
        work.get(user_id, NO_WORK),
        _own_bonus(db, user_id, m.month),
    )
    last_day = min(today, after - timedelta(days=1))
    score = m.score(user_id)
    details = None
    if job_service.is_admin(viewer):
        repeated, without_fees = repo.worth_checking(db, user_id, m.month, after)
        details = EmployeeAdminDetails(
            collected=repo.collected(db, user_id, m.month, after),
            repeated_jobs=repeated,
            jobs_without_fees=without_fees,
        )
    return EmployeePerformance(
        **status.model_dump(),
        as_of=today,
        month=month_text(m.month),
        days_left=_days_left(m.month, today),
        targets=targets_read(m.month, m.rule),
        days=[
            DayCount(day=day, completed=score.on(day))
            for day in (
                m.month + timedelta(days=n)
                for n in range((last_day - m.month).days + 1)
            )
        ],
        open_again=repo.open_again(db, user_id, m.month, after),
        admin=details,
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
    first = _first_day(month, business_today(db))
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
