"""Finished jobs per person, targets and pay (25 Dec 2026). Days and
months are the centre's calendar (India); a period is ``first <= day <
after``. Who a finished job counts for is decided once, in
``credit_service``; everything here only counts those credits."""

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import ColumnElement, and_, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import (
    AuditLog,
    EmployeePay,
    EmployeeSalary,
    Job,
    JobAssignment,
    JobCredit,
    Payment,
    PerformanceJobAmount,
    PerformanceTarget,
    Service,
    ServiceCategory,
    User,
)
from app.repositories.job_repository import (
    follow_up_due_condition,
    money_columns,
    visible_to,
)
from app.repositories.readiness_repository import day_start, local_date
from app.schemas.job import FINAL_STATUSES

# ---------- credits ----------


def credit_of(db: Session, job_id: int) -> JobCredit | None:
    return db.scalar(
        select(JobCredit)
        .where(JobCredit.job_id == job_id)
        .execution_options(populate_existing=True)
    )


def first_employee_on(db: Session, job_id: int) -> User | None:
    """The employee assigned to the job first, among those on it now."""
    return db.scalar(
        select(User)
        .join(JobAssignment, JobAssignment.user_id == User.id)
        .where(
            JobAssignment.job_id == job_id,
            JobAssignment.unassigned_at.is_(None),
            User.role == "employee",
        )
        .order_by(JobAssignment.assigned_at, JobAssignment.id)
        .limit(1)
    )


def _in_period(first: date, after: date) -> ColumnElement[bool]:
    return and_(
        JobCredit.counted_at >= day_start(first),
        JobCredit.counted_at < day_start(after),
    )


def _employees_finished(first: date, after: date) -> list[ColumnElement[bool]]:
    return [
        JobCredit.reopened_at.is_(None),
        JobCredit.as_employee.is_(True),
        _in_period(first, after),
    ]


def daily_counts(
    db: Session, first: date, after: date, user_id: int | None = None
) -> list[tuple[int, date, int, datetime]]:
    """(employee, day, jobs, last finished at) for days with any."""
    day = local_date(JobCredit.counted_at)
    conditions = _employees_finished(first, after)
    if user_id is not None:
        conditions.append(JobCredit.user_id == user_id)
    rows = db.execute(
        select(
            JobCredit.user_id,
            day,
            func.count(),
            func.max(JobCredit.counted_at),
        )
        .where(*conditions)
        .group_by(JobCredit.user_id, day)
    )
    return [tuple(r) for r in rows]


def jobs_by_department(
    db: Session, first: date, after: date, user_id: int | None = None
) -> list[tuple[int, date, int | None, int]]:
    """(employee, day, department, jobs): the same jobs as ``daily_counts``,
    split by the department of their service (null: a job without one)."""
    day = local_date(JobCredit.counted_at)
    conditions = _employees_finished(first, after)
    if user_id is not None:
        conditions.append(JobCredit.user_id == user_id)
    rows = db.execute(
        select(JobCredit.user_id, day, Service.category_id, func.count())
        .join(Job, Job.id == JobCredit.job_id)
        .outerjoin(Service, Service.id == Job.service_id)
        .where(*conditions)
        .group_by(JobCredit.user_id, day, Service.category_id)
    )
    return [tuple(r) for r in rows]


def completed_in(db: Session, user_id: int, first: date, after: date) -> int:
    return int(
        db.scalar(
            select(func.count())
            .select_from(JobCredit)
            .where(JobCredit.user_id == user_id, *_employees_finished(first, after))
        )
        or 0
    )


def open_again(db: Session, user_id: int, first: date, after: date) -> int:
    """Finished jobs of the period that were opened again and are not
    finished now, so they do not count."""
    return int(
        db.scalar(
            select(func.count())
            .select_from(JobCredit)
            .where(
                JobCredit.user_id == user_id,
                JobCredit.as_employee.is_(True),
                JobCredit.reopened_at.is_not(None),
                _in_period(first, after),
            )
        )
        or 0
    )


def last_day_with_jobs(db: Session, first: date, before: date) -> date | None:
    """The latest day before ``before`` (not earlier than ``first``) on
    which an employee finished a job."""
    return db.scalar(
        select(local_date(func.max(JobCredit.counted_at))).where(
            *_employees_finished(first, before)
        )
    )


def was_employee(db: Session, user_id: int) -> bool:
    """Whether any finished job ever counted for them as an employee."""
    return (
        db.scalar(
            select(JobCredit.id)
            .where(JobCredit.user_id == user_id, JobCredit.as_employee.is_(True))
            .limit(1)
        )
        is not None
    )


# ---------- people ----------


def employees(db: Session, joined_before: date, also: set[int]) -> list[User]:
    """Active employees whose account was made before the given day, and
    ``also`` (people who finished jobs in the period but have left or are
    admins now), by name."""
    return list(
        db.scalars(
            select(User)
            .where(
                or_(
                    and_(
                        User.role == "employee",
                        User.is_active.is_(True),
                        User.created_at < day_start(joined_before),
                    ),
                    User.id.in_(also),
                )
            )
            .order_by(func.lower(User.name), User.id)
        )
    )


def everyone(db: Session) -> list[User]:
    """Every account, also of people who left, by name."""
    return list(db.scalars(select(User).order_by(func.lower(User.name), User.id)))


def staff_changes(db: Session) -> list[tuple[int, datetime, str, str | None]]:
    """(person, when, action, details) of everyone made inactive, active
    again, or changed, oldest first."""
    rows = db.execute(
        select(
            AuditLog.entity_id, AuditLog.created_at, AuditLog.action, AuditLog.details
        )
        .where(
            AuditLog.entity_type == "user",
            AuditLog.action.in_(
                ("user_deactivated", "user_reactivated", "user_updated")
            ),
        )
        .order_by(AuditLog.id)
    )
    return [tuple(r) for r in rows]


def active_admin_ids(db: Session) -> list[int]:
    return list(
        db.scalars(
            select(User.id)
            .where(User.role == "admin", User.is_active.is_(True))
            .order_by(User.id)
        )
    )


def open_work(
    db: Session, today: date, now: datetime, user_id: int | None = None
) -> dict[int, tuple[int, int, int]]:
    """Per person: (pending jobs, of those overdue, follow-ups due)."""
    conditions = [
        JobAssignment.unassigned_at.is_(None),
        Job.status.not_in(FINAL_STATUSES),
    ]
    if user_id is not None:
        conditions.append(JobAssignment.user_id == user_id)
    rows = db.execute(
        select(
            JobAssignment.user_id,
            func.count(),
            func.count().filter(Job.due_date < today),
            func.count().filter(follow_up_due_condition(now)),
        )
        .join(Job, Job.id == JobAssignment.job_id)
        .where(*conditions)
        .group_by(JobAssignment.user_id)
    )
    return {who: (pending, late, calls) for who, pending, late, calls in rows}


def collected(db: Session, user_id: int, first: date, after: date) -> Decimal:
    """Payments this person recorded in the period (voided ones left out)."""
    return Decimal(
        db.scalar(
            select(func.coalesce(func.sum(Payment.amount), 0)).where(
                Payment.recorded_by == user_id,
                Payment.status == "received",
                Payment.received_at >= day_start(first),
                Payment.received_at < day_start(after),
            )
        )
    ).quantize(Decimal("0.01"))


# ---------- one person's counted jobs ----------


def _counted(user_id: int, first: date, after: date):
    """The person's counted jobs of the period. ``repeated``: the same
    service (and type and option of it) for the same customer more than once in it; for
    a customer with several vehicles, more than once for the same vehicle."""
    fees, paid = money_columns()
    same = func.count().over(
        partition_by=(
            Job.customer_id,
            Job.service_id,
            Job.service_type,
            Job.service_option,
            Job.vehicle_id,
        )
    )
    return (
        select(
            Job.id.label("job_id"),
            JobCredit.counted_at.label("counted_at"),
            Job.customer_id.label("customer_id"),
            Job.service_id.label("service_id"),
            Job.service_type.label("service_type"),
            Job.service_option.label("service_option"),
            Job.vehicle_id.label("vehicle_id"),
            (same > 1).label("repeated"),
            and_(fees == 0, paid == 0).label("no_fees"),
        )
        .join(Job, Job.id == JobCredit.job_id)
        .where(JobCredit.user_id == user_id, *_employees_finished(first, after))
        .subquery()
    )


def counted_jobs(
    db: Session,
    user_id: int,
    first: date,
    after: date,
    *,
    on: tuple[date, date] | None = None,
    repeated: bool = False,
    no_fees: bool = False,
    only_visible: bool = False,
    offset: int = 0,
    limit: int = 20,
) -> tuple[list[tuple[int, datetime, bool]], int]:
    """(job, counted at, repeated) newest first, and how many there are.
    ``on``: only this part of the period. ``only_visible``: only jobs the
    person may still open."""
    jobs = _counted(user_id, first, after)
    conditions = []
    if on is not None:
        conditions += [
            jobs.c.counted_at >= day_start(on[0]),
            jobs.c.counted_at < day_start(on[1]),
        ]
    if repeated:
        conditions.append(jobs.c.repeated)
    if no_fees:
        conditions.append(jobs.c.no_fees)
    if only_visible:
        conditions.append(
            select(Job.id).where(Job.id == jobs.c.job_id, visible_to(user_id)).exists()
        )
    total = db.scalar(select(func.count()).select_from(jobs).where(*conditions)) or 0
    # Repeats side by side, so they are easy to compare.
    order = (
        [
            jobs.c.customer_id,
            jobs.c.service_id,
            jobs.c.service_type,
            jobs.c.service_option,
            jobs.c.vehicle_id,
            jobs.c.counted_at,
            jobs.c.job_id,
        ]
        if repeated
        else [jobs.c.counted_at.desc(), jobs.c.job_id.desc()]
    )
    rows = db.execute(
        select(jobs.c.job_id, jobs.c.counted_at, jobs.c.repeated)
        .where(*conditions)
        .order_by(*order)
        .offset(offset)
        .limit(limit)
    )
    return [tuple(r) for r in rows], int(total)


def worth_checking(
    db: Session, user_id: int, first: date, after: date
) -> tuple[int, int]:
    """How many counted jobs are (repeated, without any fee)."""
    jobs = _counted(user_id, first, after)
    repeated, no_fees = db.execute(
        select(
            func.count().filter(jobs.c.repeated), func.count().filter(jobs.c.no_fees)
        ).select_from(jobs)
    ).one()
    return int(repeated), int(no_fees)


# ---------- targets ----------


def target_row(db: Session, month: date) -> PerformanceTarget | None:
    """The row in force in a month: its own, or the latest before it."""
    return db.scalar(
        select(PerformanceTarget)
        .where(PerformanceTarget.month <= month)
        .order_by(PerformanceTarget.month.desc())
        .limit(1)
        .execution_options(populate_existing=True)
    )


def own_target_row(db: Session, month: date) -> PerformanceTarget | None:
    return db.get(PerformanceTarget, month, populate_existing=True)


def save_targets(db: Session, month: date, values: dict, user_id: int) -> None:
    changed = {**values, "updated_by": user_id}
    db.execute(
        insert(PerformanceTarget)
        .values(month=month, **changed)
        .on_conflict_do_update(
            index_elements=[PerformanceTarget.month],
            set_={**changed, "updated_at": func.now()},
        )
    )


def remove_targets(db: Session, month: date) -> None:
    """With the amounts per job of that month (ON DELETE CASCADE)."""
    db.execute(delete(PerformanceTarget).where(PerformanceTarget.month == month))


def job_amounts(db: Session, month: date) -> dict[int, Decimal]:
    """Department -> amount per job, of the row of exactly this month."""
    rows = db.execute(
        select(PerformanceJobAmount.category_id, PerformanceJobAmount.amount).where(
            PerformanceJobAmount.month == month
        )
    )
    return {category_id: amount for category_id, amount in rows}


def save_job_amounts(db: Session, month: date, amounts: dict[int, Decimal]) -> None:
    """Replaces the list of a month that has a row of targets."""
    db.execute(delete(PerformanceJobAmount).where(PerformanceJobAmount.month == month))
    if amounts:
        db.execute(
            insert(PerformanceJobAmount),
            [
                {"month": month, "category_id": category_id, "amount": amount}
                for category_id, amount in amounts.items()
            ],
        )


def departments(db: Session) -> list[ServiceCategory]:
    """Every department, in the order of the services page."""
    return list(
        db.scalars(
            select(ServiceCategory).order_by(
                ServiceCategory.sort_order, ServiceCategory.name, ServiceCategory.id
            )
        )
    )


# ---------- salaries ----------


def salaries(db: Session, month: date) -> dict[int, Decimal]:
    """The salary in force in a month, per person who has one."""
    rows = db.execute(
        select(EmployeeSalary.user_id, EmployeeSalary.amount)
        .where(EmployeeSalary.month <= month)
        .order_by(EmployeeSalary.user_id, EmployeeSalary.month)
    )
    # The latest month of each person comes last, so it wins.
    return {user_id: amount for user_id, amount in rows}


def salary(db: Session, user_id: int, month: date) -> Decimal | None:
    return db.scalar(
        select(EmployeeSalary.amount)
        .where(EmployeeSalary.user_id == user_id, EmployeeSalary.month <= month)
        .order_by(EmployeeSalary.month.desc())
        .limit(1)
    )


def salary_rows(db: Session, until: date) -> dict[int, list[tuple[date, Decimal]]]:
    """Per person: (the month it counts from, the salary), oldest first."""
    rows = db.execute(
        select(EmployeeSalary.user_id, EmployeeSalary.month, EmployeeSalary.amount)
        .where(EmployeeSalary.month <= until)
        .order_by(EmployeeSalary.user_id, EmployeeSalary.month)
    )
    found: dict[int, list[tuple[date, Decimal]]] = {}
    for user_id, month, amount in rows:
        found.setdefault(user_id, []).append((month, amount))
    return found


def save_salary(
    db: Session, user_id: int, month: date, amount: Decimal, set_by: int
) -> None:
    changed = {"amount": amount, "set_by": set_by}
    db.execute(
        insert(EmployeeSalary)
        .values(user_id=user_id, month=month, **changed)
        .on_conflict_do_update(
            constraint="uq_employee_salaries_month",
            set_={**changed, "set_at": func.now()},
        )
    )


# ---------- pays ----------


def standing_pay(db: Session, user_id: int, month: date) -> EmployeePay | None:
    return db.scalar(
        select(EmployeePay).where(
            EmployeePay.user_id == user_id,
            EmployeePay.month == month,
            EmployeePay.cancelled_at.is_(None),
        )
    )


def paid_bonus(db: Session, user_id: int, month: date) -> EmployeePay | None:
    """The month's pay, if an incentive for its finished jobs is in it."""
    pay = standing_pay(db, user_id, month)
    return pay if pay is not None and pay.bonus > 0 else None


def standing_pays(db: Session, month: date) -> dict[int, EmployeePay]:
    """What was paid for this month and not undone, per person."""
    return {
        p.user_id: p
        for p in db.scalars(
            select(EmployeePay).where(
                EmployeePay.month == month, EmployeePay.cancelled_at.is_(None)
            )
        )
    }


def standing_pays_between(
    db: Session, first_month: date, last_month: date
) -> dict[tuple[int, date], EmployeePay]:
    """(Person, month) -> what was paid for it and not undone."""
    return {
        (p.user_id, p.month): p
        for p in db.scalars(
            select(EmployeePay).where(
                EmployeePay.month.between(first_month, last_month),
                EmployeePay.cancelled_at.is_(None),
            )
        )
    }


def last_pays(db: Session, user_id: int, limit: int) -> list[EmployeePay]:
    return list(
        db.scalars(
            select(EmployeePay)
            .where(EmployeePay.user_id == user_id, EmployeePay.cancelled_at.is_(None))
            .order_by(EmployeePay.month.desc())
            .limit(limit)
        )
    )


def pay_for_update(db: Session, pay_id: int) -> EmployeePay | None:
    return db.scalar(
        select(EmployeePay)
        .where(EmployeePay.id == pay_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
