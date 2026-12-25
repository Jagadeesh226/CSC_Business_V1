"""The targets and the bonus rule of a month (client change, 25 Dec 2026).

Every employee should complete at least 20 jobs a day and 500 a month;
reaching the month's target earns a bonus. An admin may change the numbers
and sets the bonus amount: the app never invents one. A change applies from
this month or from next month on, so a month that is over keeps its rule."""

from dataclasses import asdict, dataclass
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models import PerformanceTarget, User
from app.repositories import performance_repository as repo
from app.repositories.readiness_repository import business_today
from app.schemas.job import AssigneeRef
from app.schemas.performance import Targets, TargetsFrom, TargetsRead, TargetsUpdate
from app.services import audit_service, notification_service
from app.services.errors import BusinessRuleError

DEFAULT_DAILY_TARGET = 20
DEFAULT_MONTHLY_TARGET = 500


# ---------- months ----------


def month_of(day: date) -> date:
    return day.replace(day=1)


def next_month(month: date) -> date:
    return month_of(month_of(month) + timedelta(days=32))


def previous_month(month: date) -> date:
    return month_of(month_of(month) - timedelta(days=1))


def chosen_month(month: str | None, today: date) -> date:
    """'2026-12' as its first day; this month's when not given."""
    if month is None:
        return month_of(today)
    first = date(int(month[:4]), int(month[5:]), 1)
    if first > today:
        raise BusinessRuleError("Choose this month or an earlier one.")
    return first


def month_text(month: date) -> str:
    """'2026-12', as the API writes a month."""
    return f"{month:%Y-%m}"


def month_name(month: date) -> str:
    """'December 2026', for messages."""
    return f"{month:%B %Y}"


# ---------- the rule of a month ----------


@dataclass(frozen=True)
class Rule:
    daily_target: int = DEFAULT_DAILY_TARGET
    monthly_target: int = DEFAULT_MONTHLY_TARGET
    bonus_amount: Decimal | None = None
    extra_per_job: Decimal | None = None


def _rule(row: PerformanceTarget | None) -> Rule:
    if row is None:
        return Rule()
    return Rule(
        daily_target=row.daily_target,
        monthly_target=row.monthly_target,
        bonus_amount=row.bonus_amount,
        extra_per_job=row.extra_per_job,
    )


def rule_for(db: Session, month: date) -> Rule:
    return _rule(repo.target_row(db, month))


def targets_read(month: date, rule: Rule) -> Targets:
    return Targets(month=month_text(month), **asdict(rule))


def get_targets(db: Session) -> TargetsRead:
    this_month = month_of(business_today(db))
    row = repo.target_row(db, this_month)
    rule = _rule(row)
    coming = next_month(this_month)
    planned = _rule(repo.own_target_row(db, coming) or row)
    editor = db.get(User, row.updated_by) if row and row.updated_by else None
    return TargetsRead(
        this_month=targets_read(this_month, rule),
        next_month=targets_read(coming, planned) if planned != rule else None,
        updated_by=AssigneeRef.model_validate(editor) if editor else None,
        updated_at=row.updated_at if row else None,
    )


def set_targets(db: Session, data: TargetsUpdate, actor: User) -> TargetsRead:
    """Admins only (checked by the route); audited with both values."""
    this_month = month_of(business_today(db))
    month = (
        this_month
        if data.applies_from is TargetsFrom.THIS_MONTH
        else next_month(this_month)
    )
    before = rule_for(db, month)
    after = Rule(**data.model_dump(exclude={"applies_from"}))
    if month != this_month and after == rule_for(db, this_month):
        # Nothing special from next month on: it follows this month again.
        repo.remove_targets(db, month)
    else:
        repo.save_targets(db, month, asdict(after), actor.id)
    audit_service.record(
        db,
        action="targets_updated",
        entity_type="performance_targets",
        user_id=actor.id,
        details={
            "month": month_text(month),
            "from": asdict(before),
            "to": asdict(after),
        },
    )
    db.flush()
    if month == this_month:
        # A lower target may be reached already.
        _announce(db, month, after)
    db.commit()
    db.expire_all()
    return get_targets(db)


# ---------- reaching the month's target ----------


def check_reached(db: Session, user_id: int, day: date) -> None:
    """After a job of ``day`` counted for an employee: tell them and the
    admins, once, when that month's target is reached."""
    month = month_of(day)
    rule = rule_for(db, month)
    done = repo.completed_in(db, user_id, month, next_month(month))
    if done >= rule.monthly_target:
        _tell(db, user_id, month, rule)


def _announce(db: Session, month: date, rule: Rule) -> None:
    done: dict[int, int] = {}
    for user_id, _, jobs, _ in repo.daily_counts(db, month, next_month(month)):
        done[user_id] = done.get(user_id, 0) + jobs
    for user_id in sorted(u for u, n in done.items() if n >= rule.monthly_target):
        _tell(db, user_id, month, rule)


def _tell(db: Session, user_id: int, month: date, rule: Rule) -> None:
    if repo.paid_bonus(db, user_id, month) is not None:
        return
    notification_service.target_reached(
        db,
        db.get(User, user_id),
        month=month_text(month),
        month_name=month_name(month),
        target=rule.monthly_target,
        admin_ids=repo.active_admin_ids(db),
    )
