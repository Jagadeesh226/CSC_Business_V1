"""Electricity bills (owner, 27 Dec 2026).

An employee uploads the photo of a bill; its contract account number is read
(``document_reads``, kind ``electricity_bill``) or typed. ``request_lookup``
asks the background worker to search the Goa electricity payment site for it
(``integration.electricity``); what the site shows is saved as a bill, listed,
and exported to Excel.

Reminders: every active admin, and everybody who looked the bill up, gets a
notification 10 days and 5 days before the due date (``run_daily``, and at
once when a bill is saved inside those days). Only the stage that applies is
sent, once per person. A bill marked as paid, taken off the list or with
nothing to pay has none.

Access: admins see every bill; an employee those they looked up themselves
(404 otherwise, audited). The app pays nothing: "paid" is a person's word.
"""

import math
from datetime import date, timedelta

from sqlalchemy import (
    and_,
    delete,
    exists,
    func,
    literal_column,
    or_,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import (
    BackgroundTask,
    DailyRun,
    ElectricityBill,
    ElectricityLookup,
    Notification,
    User,
)
from app.repositories import electricity_repository as repo
from app.repositories import user_repository
from app.repositories.document_repository import users_by_id
from app.repositories.readiness_repository import business_today, local_date
from app.schemas.electricity import (
    BillDetail,
    BillState,
    ElectricityBillList,
    ElectricityBillRead,
    ElectricityBillSummary,
    ElectricityLookupRead,
    LookupStatus,
)
from app.services import audit_service, task_queue
from app.services.errors import ConflictError, NotFoundError, PermissionDeniedError
from app.services.integration.electricity import (
    FIELDS,
    NOT_RESPONDED,
    FoundBill,
    parse_amount,
    parse_date,
)
from app.services.job_service import is_admin

TASK_TYPE = "electricity_lookup"
KIND = "electricity_bill_due"
DAILY_JOB = "electricity_bills"
STAGES = (10, 5)  # days before the due date
MAX_WAITING = 3
MAX_PER_DAY = 200
KEEP_FAILED_DAYS = 30
BILL_NOT_FOUND = "Electricity bill not found."
LOOKUP_NOT_FOUND = "Search not found."


def _audit(db: Session, action: str, kind: str, id_: int, user_id=None, **details):
    audit_service.record(
        db,
        action=action,
        entity_type=kind,
        entity_id=id_,
        user_id=user_id,
        details=details or None,
    )


# ---------- looking a bill up ----------


def request_lookup(
    db: Session, contract_account: str, actor: User
) -> ElectricityLookupRead:
    # One request at a time per person: a double click finds the first one,
    # and the limits cannot be raced past.
    user_repository.get_user_for_update(db, actor.id)
    mine = ElectricityLookup.requested_by == actor.id
    waiting = db.scalars(
        select(ElectricityLookup).where(
            mine, ElectricityLookup.status == LookupStatus.PENDING.value
        )
    ).all()
    for lookup in waiting:
        if lookup.contract_account == contract_account:
            return _lookup_read(db, lookup, actor)
    if len(waiting) >= MAX_WAITING:
        raise ConflictError(
            f"You already have {len(waiting)} bills being searched; wait for one."
        )
    today = db.scalar(
        select(func.count())
        .select_from(ElectricityLookup)
        .where(mine, local_date(ElectricityLookup.created_at) == business_today(db))
    )
    if today >= MAX_PER_DAY:
        raise ConflictError(
            f"You have searched {MAX_PER_DAY} times today; try again tomorrow."
        )
    lookup = ElectricityLookup(
        contract_account=contract_account,
        status=LookupStatus.PENDING.value,
        requested_by=actor.id,
    )
    db.add(lookup)
    db.flush()
    task_queue.enqueue(
        db,
        TASK_TYPE,
        idempotency_key(lookup.id),
        {"lookup_id": lookup.id},
        created_by=actor.id,
    )
    _audit(db, "electricity_bill_searched", "electricity_lookup", lookup.id, actor.id)
    db.commit()
    return _lookup_read(db, lookup, actor)


def idempotency_key(lookup_id: int) -> str:
    return f"{TASK_TYPE}:{lookup_id}"


def get_lookup(db: Session, lookup_id: int, viewer: User) -> ElectricityLookupRead:
    lookup = db.get(ElectricityLookup, lookup_id)
    if lookup is None or (lookup.requested_by != viewer.id and not is_admin(viewer)):
        raise NotFoundError(LOOKUP_NOT_FOUND)
    return _lookup_read(db, lookup, viewer)


def _lookup_read(
    db: Session, lookup: ElectricityLookup, viewer: User
) -> ElectricityLookupRead:
    bill = db.get(ElectricityBill, lookup.bill_id) if lookup.bill_id else None
    if bill is not None and bill.removed_at is not None:
        bill = None
    return ElectricityLookupRead(
        id=lookup.id,
        status=LookupStatus(lookup.status),
        contract_account=lookup.contract_account,
        failure_reason=lookup.failure_reason,
        bill=_read(db, bill, viewer) if bill else None,
    )


# ---------- the worker's side (no commits) ----------


def save_found(db: Session, lookup: ElectricityLookup, found: FoundBill) -> int:
    """Save what the site showed (a new bill, or the same one brought up to
    date), finish the search and remind whoever is due a reminder."""
    # A site answer without a bill number still tells one month from the next,
    # so a new bill never takes the place of an old one (and its "paid").
    key = found.bill_no or found.details.get("bill_period") or str(found.due_date or "")
    values = {
        "name": found.name,
        "bill_no": found.bill_no[:100] if found.bill_no else None,
        "bill_date": found.bill_date,
        "due_date": found.due_date,
        "amount": found.amount,
        "details": found.details,
        "checked_at": func.now(),
    }
    row = db.execute(
        insert(ElectricityBill)
        .values(
            contract_account=lookup.contract_account,
            bill_key=key[:100],
            created_by=lookup.requested_by,
            **values,
        )
        .on_conflict_do_update(
            index_elements=["contract_account", "bill_key"],
            index_where=text("removed_at IS NULL"),
            set_=values,
        )
        .returning(ElectricityBill.id, literal_column("xmax = 0").label("is_new"))
    ).one()
    lookup.status = LookupStatus.DONE.value
    lookup.bill_id = row.id
    lookup.failure_reason = None
    lookup.finished_at = func.now()
    db.flush()
    _audit(
        db,
        "electricity_bill_added" if row.is_new else "electricity_bill_updated",
        "electricity_bill",
        row.id,
        lookup.requested_by,
    )
    remind(db, repo.lock(db, row.id), business_today(db))
    return row.id


def mark_failed(db: Session, lookup_id: int, reason: str) -> bool:
    lookup = repo.lock_lookup(db, lookup_id)
    if lookup is None or lookup.status != LookupStatus.PENDING.value:
        return False
    lookup.status = LookupStatus.FAILED.value
    lookup.failure_reason = reason[:300]
    lookup.finished_at = func.now()
    return True


def recover_stuck(db: Session) -> int:
    """Maintenance: a search still waiting whose task finished or vanished
    would wait for ever; it fails."""
    key = func.concat(f"{TASK_TYPE}:", ElectricityLookup.id)
    ids = db.scalars(
        select(ElectricityLookup.id)
        .where(
            ElectricityLookup.status == LookupStatus.PENDING.value,
            ElectricityLookup.created_at < func.now() - text("interval '2 minutes'"),
            ~exists().where(
                BackgroundTask.idempotency_key == key,
                BackgroundTask.status.in_(("queued", "running")),
            ),
        )
        .limit(50)
    ).all()
    return sum(mark_failed(db, id_, NOT_RESPONDED) for id_ in ids)


# ---------- the list ----------


def _summary(bill: ElectricityBill, users: dict, today: date) -> dict:
    return {
        "id": bill.id,
        "contract_account": bill.contract_account,
        "name": bill.name,
        "bill_no": bill.bill_no,
        "amount": bill.amount,
        "bill_date": bill.bill_date,
        "due_date": bill.due_date,
        "days_left": (bill.due_date - today).days if bill.due_date else None,
        "paid_at": bill.paid_at,
        "created_by_name": users[bill.created_by].name,
        "created_at": bill.created_at,
        "checked_at": bill.checked_at,
    }


def details_of(bill: ElectricityBill) -> list[BillDetail]:
    out = []
    for f in FIELDS:
        value = bill.details.get(f.key)
        if value is None:
            continue
        kind, shown = "text", value
        if f.kind == "amount" and (amount := parse_amount(value)) is not None:
            kind, shown = "amount", str(amount)
        elif f.kind == "date" and (day := parse_date(value)) is not None:
            kind, shown = "date", day.isoformat()
        out.append(BillDetail(key=f.key, label=f.label, kind=kind, value=shown))
    return out


def _can_remove(bill: ElectricityBill, viewer: User) -> bool:
    return is_admin(viewer) or bill.created_by == viewer.id


def _read(db: Session, bill: ElectricityBill, viewer: User) -> ElectricityBillRead:
    users = users_by_id(db, {bill.created_by, bill.paid_by})
    return ElectricityBillRead(
        **_summary(bill, users, business_today(db)),
        details=details_of(bill),
        paid_by_name=users[bill.paid_by].name if bill.paid_by else None,
        can_remove=_can_remove(bill, viewer),
    )


def list_bills(
    db: Session,
    viewer: User,
    *,
    state: BillState,
    search: str | None,
    page: int,
    page_size: int,
) -> ElectricityBillList:
    where = repo.conditions(viewer, is_admin(viewer), state=state.value, search=search)
    total = repo.count(db, where)
    rows = repo.page(
        db, where, state.value, offset=(page - 1) * page_size, limit=page_size
    )
    users = users_by_id(db, {b.created_by for b in rows})
    today = business_today(db)
    return ElectricityBillList(
        items=[ElectricityBillSummary(**_summary(b, users, today)) for b in rows],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=math.ceil(total / page_size) if total else 0,
    )


def _visible(db: Session, bill: ElectricityBill | None, viewer: User, id_: int):
    if bill is None or bill.removed_at is not None:
        raise NotFoundError(BILL_NOT_FOUND)
    if is_admin(viewer) or db.scalar(
        select(ElectricityBill.id).where(
            ElectricityBill.id == bill.id, repo.visible_to(viewer.id)
        )
    ):
        return bill
    db.rollback()
    _audit(db, "electricity_bill_access_denied", "electricity_bill", id_, viewer.id)
    db.commit()
    raise NotFoundError(BILL_NOT_FOUND)


def get_bill(db: Session, bill_id: int, viewer: User) -> ElectricityBillRead:
    bill = _visible(db, db.get(ElectricityBill, bill_id), viewer, bill_id)
    return _read(db, bill, viewer)


def set_paid(db: Session, bill_id: int, paid: bool, actor: User) -> ElectricityBillRead:
    bill = _visible(db, repo.lock(db, bill_id), actor, bill_id)
    if paid != (bill.paid_at is not None):
        bill.paid_at = func.now() if paid else None
        bill.paid_by = actor.id if paid else None
        db.flush()
        db.refresh(bill)
        action = "electricity_bill_paid" if paid else "electricity_bill_unpaid"
        _audit(db, action, "electricity_bill", bill.id, actor.id)
        remind(db, bill, business_today(db), again=not paid)
    db.commit()
    return _read(db, bill, actor)


def remove(db: Session, bill_id: int, actor: User) -> None:
    bill = _visible(db, repo.lock(db, bill_id), actor, bill_id)
    if not _can_remove(bill, actor):
        raise PermissionDeniedError(
            "Only the person who added this bill, or an admin, can remove it."
        )
    bill.removed_at = func.now()
    bill.removed_by = actor.id
    db.flush()
    _audit(db, "electricity_bill_removed", "electricity_bill", bill.id, actor.id)
    _settle(db, bill.id)
    db.commit()


# ---------- reminders ----------


def stage_for(days_left: int) -> int | None:
    """10 from ten days before, 5 from five days before to the due date
    itself; None earlier, and once the date has passed."""
    if days_left < 0:
        return None
    return min((s for s in STAGES if days_left <= s), default=None)


def _settle(db: Session, bill_id: int, keep_key: str | None = None) -> None:
    """Unread reminders that no longer say how things are become read."""
    conditions = [
        Notification.electricity_bill_id == bill_id,
        Notification.read_at.is_(None),
    ]
    if keep_key is not None:
        conditions.append(Notification.event_key != keep_key)
    db.execute(update(Notification).where(*conditions).values(read_at=func.now()))


def _words(days: int) -> str:
    if days == 0:
        return "today"
    return "tomorrow" if days == 1 else f"in {days} days"


def remind(
    db: Session, bill: ElectricityBill | None, today: date, *, again: bool = False
) -> int:
    """The notifications this bill's stage asks for, for the people who do
    not have them yet; earlier ones are settled. ``again`` (not paid after
    all): those settled meanwhile become unread. Call with the bill locked.
    Returns how many were made."""
    if bill is None:
        return 0
    days = (bill.due_date - today).days if bill.due_date else None
    stage = stage_for(days) if days is not None else None
    nothing_to_pay = bill.amount is not None and bill.amount <= 0
    if bill.paid_at is not None or bill.removed_at or stage is None or nothing_to_pay:
        _settle(db, bill.id)
        return 0
    key = f"electricity_bill:{bill.id}:{bill.due_date}:{stage}"
    _settle(db, bill.id, keep_key=key)
    who = bill.name or f"account {bill.contract_account}"
    amount = f"Rs {bill.amount:,.2f}. " if bill.amount is not None else ""
    made = 0
    for user_id in repo.people_of(db, bill.id):
        made += (
            db.scalar(
                insert(Notification)
                .values(
                    user_id=user_id,
                    kind=KIND,
                    event_key=key,
                    electricity_bill_id=bill.id,
                    title=f"Electricity bill due {_words(days)}: {who}"[:200],
                    body=(
                        f"{amount}Due on {bill.due_date.strftime('%d-%m-%Y')}. "
                        f"Contract account {bill.contract_account}."
                    ),
                )
                .on_conflict_do_nothing(constraint="uq_notifications_event")
                .returning(Notification.id)
            )
            is not None
        )
    if again:
        db.execute(
            update(Notification)
            .where(
                Notification.electricity_bill_id == bill.id,
                Notification.event_key == key,
            )
            .values(read_at=None)
        )
    return made


def run_daily(db: Session) -> int:
    """Maintenance job: once per business day, the reminders now due.
    Returns how many were made (0 if today's run already happened)."""
    today = business_today(db)
    if not db.scalar(select(func.pg_try_advisory_xact_lock(func.hashtext(DAILY_JOB)))):
        return 0  # another worker is doing it right now
    claimed = db.scalar(
        insert(DailyRun)
        .values(name=DAILY_JOB, business_date=today)
        .on_conflict_do_nothing()
        .returning(DailyRun.name)
    )
    if claimed is None:
        return 0
    # Those due within the days, and those with a reminder still unread (the
    # due date has passed meanwhile).
    waiting = exists().where(
        Notification.electricity_bill_id == ElectricityBill.id,
        Notification.read_at.is_(None),
    )
    bills = db.scalars(
        select(ElectricityBill)
        .where(
            ElectricityBill.removed_at.is_(None),
            ElectricityBill.paid_at.is_(None),
            or_(
                ElectricityBill.due_date.between(
                    today, today + timedelta(days=max(STAGES))
                ),
                and_(ElectricityBill.due_date < today, waiting),
            ),
        )
        .order_by(ElectricityBill.id)
        .with_for_update()
    ).all()
    made = sum(remind(db, bill, today) for bill in bills)
    # Searches that found nothing: only the number that was typed is in them.
    db.execute(
        delete(ElectricityLookup).where(
            ElectricityLookup.status == LookupStatus.FAILED.value,
            ElectricityLookup.created_at
            < func.now() - func.make_interval(0, 0, 0, KEEP_FAILED_DAYS),
        )
    )
    return made
