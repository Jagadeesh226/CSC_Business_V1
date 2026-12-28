"""What to pay an employee at the end of a month (owner, 25 Dec 2026):

    the salary + the additional incentive + extra money

- An admin sets a person's salary. It counts from the month chosen until
  another one is set, so months that are over keep theirs.
- The additional incentive is worked out from the finished jobs and the
  amounts of that month (``performance_rules``). The admin may pay another
  amount; both are kept.
- Extra money, a compliment and what to improve are the admin's to add.

A pay is a record: the app moves no money. A person is paid once for a
month; a mistake is undone with a reason, and the record stays.

Who sees what: only admins and the employee. The employee sees the amounts
once they are paid, and not what had been worked out. In code, and in the
API, the additional incentive is the ``bonus`` it was first called."""

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import EmployeePay, ServiceCategory, User
from app.repositories import performance_repository as repo
from app.repositories import user_repository
from app.repositories.document_repository import users_by_id
from app.repositories.readiness_repository import business_today
from app.schemas.catalogue import CategoryRef
from app.schemas.job import AssigneeRef
from app.schemas.performance import (
    BonusCreate,
    BonusRead,
    EarnedAmount,
    PayCreate,
    PayRead,
    PayState,
    SalaryUpdate,
)
from app.services import audit_service, notification_service
from app.services.errors import BusinessRuleError, ConflictError, NotFoundError
from app.services.performance_rules import bonus_for, jobs_that_earn
from app.services.target_service import (
    Rule,
    chosen_month,
    month_name,
    month_text,
    next_month,
    rule_for,
)

EMPLOYEE = "employee"
EMPLOYEE_NOT_FOUND = "Employee not found."
ZERO = Decimal("0.00")
# How many past pays an employee's page lists.
LAST_PAYS = 12


def is_employee(db: Session, user: User | None) -> bool:
    """Works here as an employee, or did (and is an admin now)."""
    return user is not None and (
        user.role == EMPLOYEE or repo.was_employee(db, user.id)
    )


def rupees(amount: Decimal) -> str:
    """'₹15,000', with paise only when there are any."""
    return f"₹{amount:,.2f}".removesuffix(".00")


# ---------- what the API shows ----------


def _refs(db: Session, pays: list[EmployeePay]) -> dict[int | None, AssigneeRef | None]:
    ids = {i for p in pays for i in (p.user_id, p.paid_by, p.cancelled_by) if i}
    users = users_by_id(db, ids)
    return {None: None, **{i: AssigneeRef.model_validate(users[i]) for i in ids}}


def reads(db: Session, pays: list[EmployeePay]) -> dict[int, PayRead]:
    ref = _refs(db, pays)
    return {
        p.id: PayRead(
            id=p.id,
            user=ref[p.user_id],
            month=month_text(p.month),
            completed_jobs=p.completed_jobs,
            monthly_target=p.monthly_target,
            salary=p.salary,
            bonus=p.bonus,
            extra=p.extra,
            total=p.total,
            compliment=p.compliment,
            improvement=p.improvement,
            paid_by=ref[p.paid_by],
            paid_at=p.paid_at,
            cancelled_at=p.cancelled_at,
            cancelled_by=ref[p.cancelled_by],
            cancel_reason=p.cancel_reason,
        )
        for p in pays
    }


def bonus_reads(
    db: Session, pays: list[EmployeePay], *, for_admin: bool
) -> dict[int, BonusRead]:
    """The additional incentive of each pay that has one."""
    ref = _refs(db, pays)
    return {
        p.id: BonusRead(
            id=p.id,
            user=ref[p.user_id],
            month=month_text(p.month),
            completed_jobs=p.completed_jobs,
            monthly_target=p.monthly_target,
            calculated_amount=p.calculated_bonus if for_admin else None,
            amount=p.bonus,
            note=p.compliment,
            given_by=ref[p.paid_by],
            given_at=p.paid_at,
            cancelled_at=p.cancelled_at,
            cancelled_by=ref[p.cancelled_by],
            cancel_reason=p.cancel_reason,
        )
        for p in pays
        if p.bonus > 0
    }


# ---------- what the finished jobs of a month earned ----------


@dataclass(frozen=True)
class Earned:
    """Of one person in one month."""

    # Department -> the jobs that earn its amount.
    jobs: Counter[int] = field(default_factory=Counter)
    # Null when they earned nothing.
    amount: Decimal | None = None


def earned_in(
    db: Session, month: date, rule: Rule, user_id: int | None = None
) -> dict[int, Earned]:
    """Per person who finished a job in the month (or only ``user_id``)."""
    days: dict[int, dict[date, dict[int | None, int]]] = {}
    for who, day, department, jobs in repo.jobs_by_department(
        db, month, next_month(month), user_id
    ):
        days.setdefault(who, {}).setdefault(day, {})[department] = jobs
    return {who: _earned(rule, worked) for who, worked in days.items()}


def _earned(rule: Rule, days: dict[date, dict[int | None, int]]) -> Earned:
    jobs = jobs_that_earn(days, rule.daily_target, rule.monthly_target)
    completed = sum(sum(of_day.values()) for of_day in days.values())
    amount = sum(
        (rule.job_amounts.get(d, ZERO) * n for d, n in jobs.items()), start=ZERO
    ) + (
        bonus_for(completed, rule.monthly_target, rule.bonus_amount, rule.extra_per_job)
        or ZERO
    )
    return Earned(jobs=jobs, amount=amount or None)


def is_missing(earned: Earned, paid: EmployeePay | None) -> bool:
    """More was earned after the pay than was known then, and than was paid
    (someone paid before the month was over). An amount the admin lowered on
    purpose is not missing."""
    return paid is not None and (earned.amount or ZERO) > max(
        paid.bonus, paid.calculated_bonus or ZERO
    )


def state(
    rule: Rule,
    earned: Earned,
    departments: Iterable[ServiceCategory],
    salary: Decimal | None,
    standing: EmployeePay | None,
    paid: PayRead | None,
) -> PayState:
    """``paid`` is ``standing`` as the API shows it."""
    bonus = earned.amount or ZERO
    return PayState(
        salary=salary,
        bonus=bonus,
        total=(salary or ZERO) + bonus,
        paid=paid,
        bonus_items=[
            EarnedAmount(
                category=CategoryRef.model_validate(d),
                jobs=earned.jobs[d.id],
                amount=rule.job_amounts.get(d.id),
                total=rule.job_amounts.get(d.id, ZERO) * earned.jobs[d.id],
            )
            for d in departments
            if earned.jobs[d.id]
        ]
        if rule.job_amounts
        else [],
        bonus_when_paid=standing.calculated_bonus if standing else None,
        bonus_missing=is_missing(earned, standing),
    )


# ---------- the salary ----------


def set_salary(db: Session, user_id: int, data: SalaryUpdate, actor: User) -> PayState:
    """From a month on (admins only, checked by the route); audited. A month
    that was paid already keeps what was paid."""
    month = chosen_month(data.month, business_today(db))
    user = user_repository.get_user_for_update(db, user_id)
    if not is_employee(db, user):
        raise NotFoundError(EMPLOYEE_NOT_FOUND)
    before = repo.salary(db, user_id, month)
    if before != data.amount:
        repo.save_salary(db, user_id, month, data.amount, actor.id)
        audit_service.record(
            db,
            action="salary_changed",
            entity_type="user",
            entity_id=user_id,
            user_id=actor.id,
            details={"month": data.month, "from": before, "to": data.amount},
        )
        db.commit()
    return state_of(db, user_id, month, rule_for(db, month))


def state_of(db: Session, user_id: int, month: date, rule: Rule) -> PayState:
    """What to pay one person for a month."""
    standing = repo.standing_pay(db, user_id, month)
    return state(
        rule,
        earned_in(db, month, rule, user_id).get(user_id, Earned()),
        repo.departments(db),
        repo.salary(db, user_id, month),
        standing,
        reads(db, [standing])[standing.id] if standing else None,
    )


# ---------- paying ----------


@dataclass(frozen=True)
class _Due:
    """A person's month, with their row locked so two admins cannot pay it
    at the same moment."""

    user: User
    month: date
    rule: Rule
    completed: int
    # What the finished jobs earned; null when nothing.
    bonus: Decimal | None
    salary: Decimal | None


def _due(db: Session, user_id: int, month_chosen: str, *, already: str) -> _Due:
    """``already``: what to say when it was paid, with {name} and {month}."""
    month = chosen_month(month_chosen, business_today(db))
    user = user_repository.get_user_for_update(db, user_id)
    if user is None:
        raise NotFoundError(EMPLOYEE_NOT_FOUND)
    if repo.standing_pay(db, user_id, month) is not None:
        raise ConflictError(already.format(name=user.name, month=month_name(month)))
    rule = rule_for(db, month)
    return _Due(
        user=user,
        month=month,
        rule=rule,
        completed=repo.completed_in(db, user_id, month, next_month(month)),
        bonus=earned_in(db, month, rule, user_id).get(user_id, Earned()).amount,
        salary=repo.salary(db, user_id, month),
    )


def _record(
    db: Session,
    due: _Due,
    actor: User,
    *,
    bonus: Decimal,
    extra: Decimal = ZERO,
    compliment: str | None = None,
    improvement: str | None = None,
) -> EmployeePay:
    salary = due.salary or ZERO
    pay = EmployeePay(
        user_id=due.user.id,
        month=due.month,
        completed_jobs=due.completed,
        monthly_target=due.rule.monthly_target,
        salary=salary,
        calculated_bonus=due.bonus,
        bonus=bonus,
        extra=extra,
        total=salary + bonus + extra,
        compliment=compliment or None,
        improvement=improvement or None,
        paid_by=actor.id,
    )
    name, month = due.user.name, month_name(due.month)
    try:
        db.add(pay)
        db.flush()
    except IntegrityError:
        db.rollback()
        raise ConflictError(f"{name} was already paid for {month}.") from None
    audit_service.record(
        db,
        action="employee_paid",
        entity_type="employee_pay",
        entity_id=pay.id,
        user_id=actor.id,
        details={
            "user_id": pay.user_id,
            "month": month_text(due.month),
            "completed_jobs": pay.completed_jobs,
            "monthly_target": pay.monthly_target,
            "salary": pay.salary,
            "incentive_worked_out": pay.calculated_bonus or ZERO,
            "additional_incentive": pay.bonus,
            "extra": pay.extra,
            "total": pay.total,
        },
    )
    parts = [("Salary", salary), ("additional incentive", bonus), ("extra", extra)]
    text = " + ".join(f"{word} {rupees(n)}" for word, n in parts if n > 0)
    notification_service.paid(
        db,
        pay_id=pay.id,
        user_id=pay.user_id,
        month=month_text(due.month),
        month_name=month,
        total=rupees(pay.total),
        parts=f"{text[0].upper()}{text[1:]}.",
        compliment=pay.compliment,
        improvement=pay.improvement,
    )
    db.commit()
    db.refresh(pay)
    return pay


def pay(db: Session, user_id: int, data: PayCreate, actor: User) -> PayRead:
    """Record that an employee was paid for a month: once, and only the
    amount the admin saw (admins only, checked by the route)."""
    due = _due(db, user_id, data.month, already="{name} was already paid for {month}.")
    if not is_employee(db, due.user):
        raise NotFoundError(EMPLOYEE_NOT_FOUND)
    if due.salary is None:
        raise BusinessRuleError(f"Set the salary of {due.user.name} first.")
    bonus = (due.bonus or ZERO) if data.bonus is None else data.bonus
    total = due.salary + bonus + data.extra
    if total != data.total:
        raise ConflictError(
            f"The amount changed to {rupees(total)} in the meantime. Check it again."
        )
    made = _record(
        db,
        due,
        actor,
        bonus=bonus,
        extra=data.extra,
        compliment=data.compliment,
        improvement=data.improvement,
    )
    return reads(db, [made])[made.id]


def cancel_pay(db: Session, pay_id: int, reason: str, actor: User) -> PayRead:
    """Undo a pay recorded by mistake (admins only, checked by the route).
    The record stays, with who undid it and why; the month can be paid
    again."""
    undone = _cancel(db, pay_id, reason, actor, what="pay")
    return reads(db, [undone])[undone.id]


def _cancel(
    db: Session, pay_id: int, reason: str, actor: User, *, what: str
) -> EmployeePay:
    pay = repo.pay_for_update(db, pay_id)
    if pay is None:
        raise NotFoundError(f"{what.capitalize()} not found.")
    if pay.cancelled_at is not None:
        raise ConflictError(f"This {what} was already undone.")
    pay.cancelled_at = datetime.now(UTC)
    pay.cancelled_by = actor.id
    pay.cancel_reason = reason
    audit_service.record(
        db,
        action="pay_cancelled",
        entity_type="employee_pay",
        entity_id=pay.id,
        user_id=actor.id,
        details={
            "user_id": pay.user_id,
            "month": month_text(pay.month),
            "total": pay.total,
            "reason": reason,
        },
    )
    notification_service.pay_cancelled(db, pay.id)
    db.commit()
    db.refresh(pay)
    return pay


# ---------- the older way: the incentive by itself ----------
#
# Kept for clients of the first version (the routes are deprecated). It
# records the month's pay too, with the amount the admin chose, and only for
# a month whose target was reached.


def give_bonus(db: Session, user_id: int, data: BonusCreate, actor: User) -> BonusRead:
    due = _due(
        db,
        user_id,
        data.month,
        already="{name} already got the additional incentive for {month}.",
    )
    if due.completed < due.rule.monthly_target:
        raise BusinessRuleError(
            "The additional incentive needs "
            f"{due.rule.monthly_target} completed jobs in a month. "
            f"{due.user.name} completed {due.completed} in {month_name(due.month)}."
        )
    made = _record(db, due, actor, bonus=data.amount, compliment=data.note)
    return bonus_reads(db, [made], for_admin=True)[made.id]


def cancel_bonus(db: Session, bonus_id: int, reason: str, actor: User) -> BonusRead:
    found = repo.pay_for_update(db, bonus_id)
    if found is not None and found.bonus == 0:
        raise NotFoundError("Additional incentive not found.")
    undone = _cancel(db, bonus_id, reason, actor, what="additional incentive")
    return bonus_reads(db, [undone], for_admin=True)[undone.id]
