"""The targets of a month and what a finished job earns (client changes, 25
and 27 Dec 2026).

Every employee should complete at least 20 jobs a day and 500 a month. An
admin may change the numbers, and sets an amount per job for each department:
the app never invents one (how they are used is in ``performance_rules``). A
change applies from this month or from next month on, so a month that is over
keeps its rule. The amounts per job are shown to admins only."""

from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models import PerformanceTarget, ServiceCategory, User
from app.repositories import performance_repository as repo
from app.repositories.readiness_repository import business_today
from app.schemas.catalogue import CategoryRef
from app.schemas.job import AssigneeRef
from app.schemas.performance import (
    JobAmount,
    Targets,
    TargetsFrom,
    TargetsRead,
    TargetsUpdate,
)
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
    # The fixed amount of months before 27 Dec 2026.
    bonus_amount: Decimal | None = None
    extra_per_job: Decimal | None = None
    # Department -> what a finished job of it earns.
    job_amounts: dict[int, Decimal] = field(default_factory=dict)

    @property
    def has_incentive(self) -> bool:
        return bool(self.job_amounts) or self.bonus_amount is not None

    @property
    def numbers(self) -> dict:
        """Everything but the amounts per job."""
        return {
            "daily_target": self.daily_target,
            "monthly_target": self.monthly_target,
            "bonus_amount": self.bonus_amount,
            "extra_per_job": self.extra_per_job,
        }


def _rule(db: Session, row: PerformanceTarget | None) -> Rule:
    if row is None:
        return Rule()
    return Rule(
        daily_target=row.daily_target,
        monthly_target=row.monthly_target,
        bonus_amount=row.bonus_amount,
        extra_per_job=row.extra_per_job,
        job_amounts=repo.job_amounts(db, row.month),
    )


def rule_for(db: Session, month: date) -> Rule:
    return _rule(db, repo.target_row(db, month))


def targets_read(
    month: date, rule: Rule, departments: list[ServiceCategory] | None = None
) -> Targets:
    """``departments``: all of them for an admin, None for an employee, who
    is not shown the amounts per job."""
    return Targets(
        month=month_text(month),
        **rule.numbers,
        job_amounts=None
        if departments is None
        else [
            JobAmount(
                category=CategoryRef.model_validate(d), amount=rule.job_amounts[d.id]
            )
            for d in departments
            if d.id in rule.job_amounts
        ],
    )


def get_targets(db: Session, viewer: User) -> TargetsRead:
    this_month = month_of(business_today(db))
    row = repo.target_row(db, this_month)
    rule = _rule(db, row)
    coming = next_month(this_month)
    planned = _rule(db, repo.own_target_row(db, coming) or row)
    editor = db.get(User, row.updated_by) if row and row.updated_by else None
    departments = repo.departments(db) if viewer.role == "admin" else None
    return TargetsRead(
        this_month=targets_read(this_month, rule, departments),
        # For an employee only when the targets change, not the amounts.
        next_month=targets_read(coming, planned, departments)
        if (
            planned != rule
            if departments is not None
            else planned.numbers != rule.numbers
        )
        else None,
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
    names = {d.id: d.name for d in repo.departments(db)}
    if data.job_amounts is None:
        # An older client does not know them: they stay.
        amounts = before.job_amounts
    else:
        amounts = {a.category_id: a.amount for a in data.job_amounts}
        if not amounts.keys() <= names.keys():
            raise BusinessRuleError("Choose a department from the list.")
    after = Rule(
        **data.model_dump(exclude={"applies_from", "job_amounts"}), job_amounts=amounts
    )
    if month != this_month and after == rule_for(db, this_month):
        # Nothing special from next month on: it follows this month again.
        repo.remove_targets(db, month)
    else:
        repo.save_targets(db, month, after.numbers, actor.id)
        repo.save_job_amounts(db, month, after.job_amounts)
    audit_service.record(
        db,
        action="targets_updated",
        entity_type="performance_targets",
        user_id=actor.id,
        details={
            "month": month_text(month),
            "from": _for_audit(before, names),
            "to": _for_audit(after, names),
        },
    )
    db.flush()
    if month == this_month:
        # A lower target may be reached already.
        _announce(db, month, after)
    db.commit()
    db.expire_all()
    return get_targets(db, actor)


def _for_audit(rule: Rule, names: dict[int, str]) -> dict:
    """In words, as the audit log shows it."""
    details = {
        "daily_target": rule.daily_target,
        "monthly_target": rule.monthly_target,
        "incentive_per_job": {names[d]: n for d, n in rule.job_amounts.items()},
    }
    if rule.bonus_amount is not None:
        details["fixed_incentive"] = rule.bonus_amount
        details["extra_per_job"] = rule.extra_per_job
    return details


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
        with_incentive=rule.has_incentive,
        admin_ids=repo.active_admin_ids(db),
    )
