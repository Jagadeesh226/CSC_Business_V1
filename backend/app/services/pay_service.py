"""What to pay an employee at the end of a month (owner, 25 Dec 2026):

    the salary + the bonus for reaching the month's target + extra money

- An admin sets a person's salary. It counts from the month chosen until
  another one is set, so months that are over keep theirs.
- The bonus follows from the finished jobs and the rule of that month
  (``performance_rules``); nobody types it.
- Extra money, a compliment and what to improve are the admin's to add.

A pay is a record: the app moves no money. A person is paid once for a
month; a mistake is undone with a reason, and the record stays.

Who sees what: salary, compliment and improvement only admins and the
employee; the bonus and extra money that was paid everybody (leaderboard)."""

from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import EmployeePay, User
from app.repositories import performance_repository as repo
from app.repositories import user_repository
from app.repositories.document_repository import users_by_id
from app.repositories.readiness_repository import business_today
from app.schemas.job import AssigneeRef
from app.schemas.performance import (
    BonusCreate,
    BonusRead,
    PaidBonus,
    PaidBonuses,
    PayCreate,
    PayRead,
    PayState,
    SalaryUpdate,
)
from app.services import audit_service, notification_service
from app.services.errors import BusinessRuleError, ConflictError, NotFoundError
from app.services.performance_rules import bonus_for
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


def bonus_reads(db: Session, pays: list[EmployeePay]) -> dict[int, BonusRead]:
    """The bonus part of each pay that has one."""
    ref = _refs(db, pays)
    return {
        p.id: BonusRead(
            id=p.id,
            user=ref[p.user_id],
            month=month_text(p.month),
            completed_jobs=p.completed_jobs,
            monthly_target=p.monthly_target,
            calculated_amount=p.calculated_bonus,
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


def earned(rule: Rule, completed: int) -> Decimal | None:
    """The bonus the finished jobs of a month earned; null when none."""
    return bonus_for(
        completed, rule.monthly_target, rule.bonus_amount, rule.extra_per_job
    )


def state(
    rule: Rule, completed: int, salary: Decimal | None, paid: PayRead | None
) -> PayState:
    bonus = earned(rule, completed) or ZERO
    return PayState(
        salary=salary, bonus=bonus, total=(salary or ZERO) + bonus, paid=paid
    )


def bonuses_paid(db: Session, month: date) -> dict[int, Decimal]:
    """The bonus and extra money paid for a month, for everybody to see."""
    return {
        user_id: pay.bonus + pay.extra
        for user_id, pay in repo.standing_pays(db, month).items()
        if pay.bonus + pay.extra > 0
    }


def latest_bonuses(db: Session) -> PaidBonuses | None:
    month = repo.last_month_with_bonuses(db)
    if month is None:
        return None
    paid = bonuses_paid(db, month)
    users = users_by_id(db, set(paid))
    return PaidBonuses(
        month=month_text(month),
        items=[
            PaidBonus(user=AssigneeRef.model_validate(users[who]), amount=amount)
            for who, amount in sorted(
                paid.items(), key=lambda item: (-item[1], users[item[0]].name, item[0])
            )
        ],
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
    pay = repo.standing_pay(db, user_id, month)
    return state(
        rule_for(db, month),
        repo.completed_in(db, user_id, month, next_month(month)),
        data.amount,
        reads(db, [pay])[pay.id] if pay else None,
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
    salary: Decimal | None

    @property
    def bonus(self) -> Decimal | None:
        return earned(self.rule, self.completed)


def _due(db: Session, user_id: int, month_chosen: str, *, already: str) -> _Due:
    """``already``: what to say when it was paid, with {name} and {month}."""
    month = chosen_month(month_chosen, business_today(db))
    user = user_repository.get_user_for_update(db, user_id)
    if user is None:
        raise NotFoundError(EMPLOYEE_NOT_FOUND)
    if repo.standing_pay(db, user_id, month) is not None:
        raise ConflictError(already.format(name=user.name, month=month_name(month)))
    return _Due(
        user=user,
        month=month,
        rule=rule_for(db, month),
        completed=repo.completed_in(db, user_id, month, next_month(month)),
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
            "bonus": pay.bonus,
            "extra": pay.extra,
            "total": pay.total,
        },
    )
    parts = [("Salary", salary), ("bonus", bonus), ("extra", extra)]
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
    bonus = due.bonus or ZERO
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


# ---------- the older way: a bonus by itself ----------
#
# Kept for clients of the first version (the routes are deprecated). It
# records the month's pay too, with the bonus amount the admin chose.


def give_bonus(db: Session, user_id: int, data: BonusCreate, actor: User) -> BonusRead:
    due = _due(
        db, user_id, data.month, already="{name} already got the bonus for {month}."
    )
    if due.completed < due.rule.monthly_target:
        raise BusinessRuleError(
            f"The bonus needs {due.rule.monthly_target} completed jobs in a month. "
            f"{due.user.name} completed {due.completed} in {month_name(due.month)}."
        )
    made = _record(db, due, actor, bonus=data.amount, compliment=data.note)
    return bonus_reads(db, [made])[made.id]


def cancel_bonus(db: Session, bonus_id: int, reason: str, actor: User) -> BonusRead:
    found = repo.pay_for_update(db, bonus_id)
    if found is not None and found.bonus == 0:
        raise NotFoundError("Bonus not found.")
    undone = _cancel(db, bonus_id, reason, actor, what="bonus")
    return bonus_reads(db, [undone])[undone.id]
