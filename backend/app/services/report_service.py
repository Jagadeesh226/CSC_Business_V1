"""Reports for admins. Collections are money received, never "profit";
billing is what jobs opened in a period cost and how much of it is paid.
The profit is worked out in ``profit_service``."""

from collections import defaultdict
from datetime import date
from decimal import Decimal

from sqlalchemy.orm import Session

from app.repositories import report_repository
from app.repositories.document_repository import users_by_id
from app.repositories.readiness_repository import business_today
from app.schemas.job import AssigneeRef
from app.schemas.payment import PaymentMethod
from app.schemas.report import (
    BILLING_NOTE,
    COLLECTIONS_NOTE,
    BillingDay,
    BillingReport,
    CollectionsDay,
    CollectionsMethodTotal,
    CollectionsReceiverTotal,
    CollectionsReport,
    CollectionsVoided,
)
from app.services.errors import BusinessRuleError

MAX_DAYS = 366
# Dates outside this range are refused (and cannot overflow date maths).
EARLIEST, LATEST = date(2000, 1, 1), date(2099, 12, 31)
ZERO = Decimal("0.00")


def _methods(totals: dict[str, list]) -> list[CollectionsMethodTotal]:
    # Fixed order (as in PaymentMethod), only methods that were used.
    return [
        CollectionsMethodTotal(
            method=m, count=totals[m.value][0], total=totals[m.value][1]
        )
        for m in PaymentMethod
        if m.value in totals
    ]


def period(
    db: Session, date_from: date | None, date_to: date | None
) -> tuple[date, date]:
    """The inclusive period in the centre's calendar; date_to defaults to
    today and date_from to date_to."""
    date_to = date_to or business_today(db)
    date_from = date_from or date_to
    for day in (date_from, date_to):
        if not EARLIEST <= day <= LATEST:
            raise BusinessRuleError(
                f"Dates must be between {EARLIEST.isoformat()} and {LATEST.isoformat()}."
            )
    if date_from > date_to:
        raise BusinessRuleError("date_from must be on or before date_to.")
    if (date_to - date_from).days + 1 > MAX_DAYS:
        raise BusinessRuleError(f"Choose a period of at most {MAX_DAYS} days.")
    return date_from, date_to


def collections(
    db: Session, date_from: date | None, date_to: date | None
) -> CollectionsReport:
    date_from, date_to = period(db, date_from, date_to)

    count, total = 0, ZERO
    methods: dict[str, list] = defaultdict(lambda: [0, ZERO])
    days: dict[date, list] = defaultdict(
        lambda: [0, ZERO, defaultdict(lambda: [0, ZERO])]
    )
    receivers: dict[int | None, list] = defaultdict(lambda: [0, ZERO])
    voided = [0, ZERO]
    for status, day, method, user_id, n, amount in report_repository.payment_totals(
        db, date_from, date_to
    ):
        amount = Decimal(amount)
        if status != "received":
            voided[0] += n
            voided[1] += amount
            continue
        count += n
        total += amount
        for bucket in (methods[method], receivers[user_id], days[day]):
            bucket[0] += n
            bucket[1] += amount
        days[day][2][method][0] += n
        days[day][2][method][1] += amount

    users = users_by_id(db, {u for u in receivers if u is not None})
    by_receiver = sorted(
        (
            CollectionsReceiverTotal(
                received_by=AssigneeRef.model_validate(users[u])
                if u in users
                else None,
                count=n,
                total=t,
            )
            for u, (n, t) in receivers.items()
        ),
        # Biggest first; ties by name then id, so the order never changes.
        key=lambda r: (
            -r.total,
            r.received_by is None,
            r.received_by.name if r.received_by else "",
            r.received_by.id if r.received_by else 0,
        ),
    )
    void_count, void_total = report_repository.voids_in_period(db, date_from, date_to)
    return CollectionsReport(
        label="Collections",
        note=COLLECTIONS_NOTE,
        date_from=date_from,
        date_to=date_to,
        count=count,
        total=total,
        by_method=_methods(methods),
        by_day=[
            CollectionsDay(date=d, count=n, total=t, by_method=_methods(m))
            for d, (n, t, m) in sorted(days.items())
        ],
        by_receiver=by_receiver,
        voided=CollectionsVoided(count=voided[0], total=voided[1]),
        voids_in_period=CollectionsVoided(count=void_count, total=void_total),
    )


def billing(db: Session, date_from: date | None, date_to: date | None) -> BillingReport:
    """Jobs opened in the period (cancelled left out): their fees, what has
    been paid on them so far, and what is still owed (never below zero per
    job), and what was paid above the fees. Not audited, like the other report views."""
    date_from, date_to = period(db, date_from, date_to)
    rows = report_repository.billing_by_day(db, date_from, date_to)
    days = [
        BillingDay(
            date=r.day,
            billed=r.billed.quantize(ZERO),
            received=r.received.quantize(ZERO),
            pending=r.pending.quantize(ZERO),
            overpaid=r.overpaid.quantize(ZERO),
            job_count=r.job_count,
        )
        for r in rows
    ]
    return BillingReport(
        note=BILLING_NOTE,
        date_from=date_from,
        date_to=date_to,
        billed=sum((d.billed for d in days), ZERO),
        received=sum((d.received for d in days), ZERO),
        pending=sum((d.pending for d in days), ZERO),
        overpaid=sum((d.overpaid for d in days), ZERO),
        job_count=sum(d.job_count for d in days),
        jobs_with_balance=sum(r.jobs_with_balance for r in rows),
        by_day=days,
    )
