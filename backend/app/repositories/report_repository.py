from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import NamedTuple
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Job, JobFee, Payment
from app.repositories import job_repository
from app.repositories.readiness_repository import BUSINESS_TIMEZONE


def _start(day: date) -> datetime:
    return datetime.combine(day, time.min, tzinfo=ZoneInfo(BUSINESS_TIMEZONE))


def payment_totals(
    db: Session, date_from: date, date_to: date
) -> list[tuple[str, date, str, int | None, int, Decimal]]:
    """(status, business day, method, recorded_by, count, total) for
    payments received in the period. Whole days in the centre's calendar,
    compared as instants so the received_at index can be used."""
    day = func.date(func.timezone(BUSINESS_TIMEZONE, Payment.received_at))
    rows = db.execute(
        select(
            Payment.status,
            day,
            Payment.payment_method,
            Payment.recorded_by,
            func.count(),
            func.sum(Payment.amount),
        )
        .where(
            Payment.received_at >= _start(date_from),
            Payment.received_at < _start(date_to + timedelta(days=1)),
        )
        .group_by(Payment.status, day, Payment.payment_method, Payment.recorded_by)
    ).all()
    return [tuple(r) for r in rows]


def voids_in_period(db: Session, date_from: date, date_to: date) -> tuple[int, Decimal]:
    """Payments voided during the period (by voided_at)."""
    count, total = db.execute(
        select(func.count(), func.coalesce(func.sum(Payment.amount), 0)).where(
            Payment.status == "voided",
            Payment.voided_at >= _start(date_from),
            Payment.voided_at < _start(date_to + timedelta(days=1)),
        )
    ).one()
    return int(count), Decimal(total).quantize(Decimal("0.01"))


def received_by_day(
    db: Session, date_from: date, date_to: date
) -> dict[date, tuple[int, Decimal, Decimal]]:
    """Business day -> (payments, received, the departments' part of it).

    A job's payments cover its department fee first, in the order they were
    received: of 1,000 in fees with 300 for the department, the first 300
    received are the department's. So the days of a job always add up to its
    department fee, never more, however it was paid."""
    start, end = _start(date_from), _start(date_to + timedelta(days=1))
    received = Payment.status == "received"
    in_period = (Payment.received_at >= start, Payment.received_at < end)
    department = (
        select(JobFee.job_id, func.sum(JobFee.amount).label("fee"))
        .where(JobFee.fee_type == "department", JobFee.deleted_at.is_(None))
        .group_by(JobFee.job_id)
        .subquery()
    )
    # Every payment of the jobs paid in the period, also the earlier ones:
    # they may have covered the department fee already.
    paid = (
        select(
            Payment.received_at,
            Payment.job_id,
            Payment.amount,
            func.sum(Payment.amount)
            .over(
                partition_by=Payment.job_id,
                order_by=(Payment.received_at, Payment.id),
                rows=(None, 0),
            )
            .label("so_far"),
        )
        .where(
            received,
            Payment.received_at < end,
            Payment.job_id.in_(select(Payment.job_id).where(received, *in_period)),
        )
        .subquery()
    )
    fee = func.coalesce(department.c.fee, 0)
    covered = func.least(paid.c.so_far, fee) - func.least(
        paid.c.so_far - paid.c.amount, fee
    )
    day = func.date(func.timezone(BUSINESS_TIMEZONE, paid.c.received_at))
    rows = db.execute(
        select(day, func.count(), func.sum(paid.c.amount), func.sum(covered))
        .outerjoin(department, department.c.job_id == paid.c.job_id)
        .where(paid.c.received_at >= start)
        .group_by(day)
    )
    return {d: (int(n), Decimal(total), Decimal(part)) for d, n, total, part in rows}


class BillingDayTotals(NamedTuple):
    day: date
    job_count: int
    billed: Decimal
    received: Decimal
    pending: Decimal
    overpaid: Decimal
    jobs_with_balance: int


def billing_by_day(
    db: Session, date_from: date, date_to: date
) -> list[BillingDayTotals]:
    """Per business day, for jobs created in the period (cancelled jobs left
    out): fees billed, payments received, pending (each job's balance, never
    below zero) and overpaid (each job's payments above its fees, never below
    zero). So billed = received + pending - overpaid on every day."""
    fees, paid = job_repository.money_columns()
    jobs = (
        select(
            func.date(func.timezone(BUSINESS_TIMEZONE, Job.created_at)).label("day"),
            fees.label("fees_total"),
            paid.label("paid"),
        )
        .where(
            Job.status != "cancelled",
            Job.created_at >= _start(date_from),
            Job.created_at < _start(date_to + timedelta(days=1)),
        )
        .subquery()
    )
    balance = jobs.c.fees_total - jobs.c.paid
    rows = db.execute(
        select(
            jobs.c.day,
            func.count(),
            func.coalesce(func.sum(jobs.c.fees_total), 0),
            func.coalesce(func.sum(jobs.c.paid), 0),
            func.coalesce(func.sum(func.greatest(balance, 0)), 0),
            func.coalesce(func.sum(func.greatest(-balance, 0)), 0),
            func.count().filter(balance > 0),
        )
        .group_by(jobs.c.day)
        .order_by(jobs.c.day)
    ).all()
    return [
        BillingDayTotals(
            day=day,
            job_count=int(n),
            billed=Decimal(billed),
            received=Decimal(received),
            pending=Decimal(pending),
            overpaid=Decimal(overpaid),
            jobs_with_balance=int(owing),
        )
        for day, n, billed, received, pending, overpaid, owing in rows
    ]
