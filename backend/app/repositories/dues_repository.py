"""Money still owed on jobs, computed in SQL with the same sums as the job's
payment summary (active fees minus received payments)."""

from collections.abc import Sequence
from decimal import Decimal

from sqlalchemy import ColumnElement, Row, Subquery, func, select
from sqlalchemy.orm import Session

from app.models import Customer, Job, Service
from app.repositories import job_repository


def _due_jobs(
    visible_to: int | None, customer_ids: Sequence[int] | None = None
) -> Subquery:
    """(job_id, customer_id, fees_total, paid, balance) for jobs that are not
    cancelled and still owe money; only jobs ``visible_to`` is actively
    assigned to, when given."""
    fees, paid = job_repository.money_columns()
    jobs = select(
        Job.id.label("job_id"),
        Job.customer_id.label("customer_id"),
        fees.label("fees_total"),
        paid.label("paid"),
    ).where(Job.status != "cancelled")
    if visible_to is not None:
        jobs = jobs.where(job_repository.visible_to(visible_to))
    if customer_ids is not None:
        jobs = jobs.where(Job.customer_id.in_(customer_ids))
    money = jobs.subquery()
    return (
        select(
            money.c.job_id,
            money.c.customer_id,
            money.c.fees_total,
            money.c.paid,
            (money.c.fees_total - money.c.paid).label("balance"),
        )
        .where(money.c.fees_total > money.c.paid)
        .subquery()
    )


def _per_customer(
    visible_to: int | None, customer_ids: Sequence[int] | None = None
) -> Subquery:
    dues = _due_jobs(visible_to, customer_ids)
    return (
        select(
            dues.c.customer_id,
            func.sum(dues.c.balance).label("total_due"),
            func.count().label("job_count"),
        )
        .group_by(dues.c.customer_id)
        .subquery()
    )


def list_debtors(
    db: Session,
    *,
    offset: int,
    limit: int,
    customer_conditions: list[ColumnElement[bool]],
    visible_to: int | None,
) -> tuple[list[Row[tuple[Customer, Decimal, int]]], int, Decimal]:
    """A page of (customer, total_due, job_count), most owed first, plus the
    number of such customers and their total due across all pages."""
    owed = _per_customer(visible_to)
    joined = owed.join(Customer, Customer.id == owed.c.customer_id)
    count, total_due = db.execute(
        select(func.count(), func.coalesce(func.sum(owed.c.total_due), 0))
        .select_from(joined)
        .where(*customer_conditions)
    ).one()
    rows = db.execute(
        select(Customer, owed.c.total_due, owed.c.job_count)
        .select_from(joined)
        .where(*customer_conditions)
        .order_by(owed.c.total_due.desc(), Customer.name, Customer.id)
        .offset(offset)
        .limit(limit)
    ).all()
    return list(rows), int(count), Decimal(total_due)


def due_jobs_for_customers(
    db: Session, customer_ids: Sequence[int], visible_to: int | None
) -> list[Row[tuple[Job, Service | None, Decimal, Decimal]]]:
    """(job, service, fees_total, paid) for every job of these customers that
    still owes money, oldest first."""
    if not customer_ids:
        return []
    dues = _due_jobs(visible_to, customer_ids)
    return list(
        db.execute(
            select(Job, Service, dues.c.fees_total, dues.c.paid)
            .join(dues, dues.c.job_id == Job.id)
            .outerjoin(Service, Service.id == Job.service_id)
            .order_by(Job.created_at, Job.id)
        ).all()
    )


def balances_for_customers(
    db: Session, customer_ids: Sequence[int], visible_to: int | None
) -> dict[int, Decimal]:
    """Total due per customer, in one query; customers owing nothing are
    absent."""
    if not customer_ids:
        return {}
    owed = _per_customer(visible_to, customer_ids)
    return {
        customer_id: Decimal(total)
        for customer_id, total in db.execute(
            select(owed.c.customer_id, owed.c.total_due)
        ).all()
    }
