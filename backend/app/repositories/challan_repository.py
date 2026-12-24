"""Database access for e-Challan checks."""

from datetime import timedelta

from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.orm import Session

from app.models import (
    OPEN_CHALLAN_STATUSES,
    ChallanCheck,
    ChallanCheckItem,
    ChallanPayment,
    ChallanPicture,
)

START_LOCK = "challan_checks_start"


def _ago(delta: timedelta):
    return func.clock_timestamp() - delta


def lock_starts(db: Session) -> None:
    """Serialise check starts (the open-checks limit and one check per
    vehicle) until the transaction ends."""
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext(START_LOCK))))


def get(db: Session, check_id: int, *, for_update: bool = False) -> ChallanCheck | None:
    query = select(ChallanCheck).where(ChallanCheck.id == check_id)
    if for_update:
        query = query.with_for_update()
    return db.scalar(query)


def open_for_vehicle(db: Session, vehicle_id: int) -> ChallanCheck | None:
    return db.scalar(
        select(ChallanCheck)
        .where(
            ChallanCheck.vehicle_id == vehicle_id,
            ChallanCheck.status.in_(OPEN_CHALLAN_STATUSES),
        )
        .order_by(ChallanCheck.id.desc())
        .limit(1)
    )


def count_open(db: Session) -> int:
    return db.scalar(
        select(func.count())
        .select_from(ChallanCheck)
        .where(ChallanCheck.status.in_(OPEN_CHALLAN_STATUSES))
    )


def recent_for_vehicle(db: Session, vehicle_id: int, limit: int) -> list[ChallanCheck]:
    return list(
        db.scalars(
            select(ChallanCheck)
            .where(ChallanCheck.vehicle_id == vehicle_id)
            .order_by(ChallanCheck.created_at.desc(), ChallanCheck.id.desc())
            .limit(limit)
        )
    )


def items(db: Session, check_id: int) -> list[ChallanCheckItem]:
    return list(
        db.scalars(
            select(ChallanCheckItem)
            .where(ChallanCheckItem.check_id == check_id)
            .order_by(ChallanCheckItem.position)
        )
    )


def stored_picture_counts(db: Session, item_ids: list[int]) -> dict[int, int]:
    if not item_ids:
        return {}
    rows = db.execute(
        select(ChallanPicture.item_id, func.count())
        .where(ChallanPicture.item_id.in_(item_ids))
        .group_by(ChallanPicture.item_id)
    )
    return {item_id: count for item_id, count in rows}


def get_item(db: Session, check_id: int, item_id: int) -> ChallanCheckItem | None:
    return db.scalar(
        select(ChallanCheckItem).where(
            ChallanCheckItem.id == item_id, ChallanCheckItem.check_id == check_id
        )
    )


def get_picture(db: Session, item_id: int, position: int) -> ChallanPicture | None:
    return db.scalar(
        select(ChallanPicture).where(
            ChallanPicture.item_id == item_id, ChallanPicture.position == position
        )
    )


# ---------- payments ----------


def payment_for(
    db: Session, check: ChallanCheck, item: ChallanCheckItem, reuse: timedelta
) -> ChallanPayment | None:
    """This item's payment; else one that is under way or was made ready a
    moment ago for the same challan in another check of the vehicle."""
    own = db.scalar(select(ChallanPayment).where(ChallanPayment.item_id == item.id))
    if own is not None:
        return own
    return db.scalar(
        select(ChallanPayment)
        .join(ChallanCheckItem, ChallanCheckItem.id == ChallanPayment.item_id)
        .join(ChallanCheck, ChallanCheck.id == ChallanCheckItem.check_id)
        .where(
            ChallanCheck.vehicle_id == check.vehicle_id,
            ChallanCheckItem.challan_no == item.challan_no,
            ChallanPayment.status.in_(("starting", "ready")),
            ChallanPayment.created_at > _ago(reuse),
        )
        .order_by(ChallanPayment.id.desc())
        .limit(1)
    )


def failed_since(db: Session, check: ChallanCheck, item: ChallanCheckItem) -> bool:
    """Whether a payment of this challan was taken to the site and failed
    after this check began: its list may be from before that."""
    return bool(
        db.scalar(
            select(func.count())
            .select_from(ChallanPayment)
            .join(ChallanCheckItem, ChallanCheckItem.id == ChallanPayment.item_id)
            .join(ChallanCheck, ChallanCheck.id == ChallanCheckItem.check_id)
            .where(
                ChallanCheck.vehicle_id == check.vehicle_id,
                ChallanCheckItem.challan_no == item.challan_no,
                ChallanPayment.status == "failed",
                ChallanPayment.taken_at.is_not(None),
                ChallanPayment.finished_at > check.created_at,
            )
        )
    )


def fail_overdue_payments(
    db: Session, deadline: timedelta, not_started: str, interrupted: str
) -> int:
    """Each part has its own time: waiting for the worker, then its steps."""
    changed = 0
    for condition, message in (
        (
            and_(
                ChallanPayment.taken_at.is_(None),
                ChallanPayment.created_at < _ago(deadline),
            ),
            not_started,
        ),
        (ChallanPayment.taken_at < _ago(deadline), interrupted),
    ):
        changed += db.execute(
            update(ChallanPayment)
            .where(ChallanPayment.status == "starting", condition)
            .values(
                status="failed", message=message, finished_at=func.clock_timestamp()
            )
        ).rowcount
    return changed


def waiting_payments(
    db: Session, runner_id: str
) -> list[tuple[ChallanPayment, ChallanCheckItem]]:
    """Not yet taken to the site, oldest first; their rows are locked."""
    return [
        (payment, item)
        for payment, item in db.execute(
            select(ChallanPayment, ChallanCheckItem)
            .join(ChallanCheckItem, ChallanCheckItem.id == ChallanPayment.item_id)
            .join(ChallanCheck, ChallanCheck.id == ChallanCheckItem.check_id)
            .where(
                ChallanPayment.status == "starting",
                ChallanPayment.taken_at.is_(None),
                ChallanCheck.runner_id == runner_id,
            )
            .order_by(ChallanPayment.id)
            .with_for_update(of=ChallanPayment)
        )
    ]


def end_overdue(
    db: Session,
    *,
    captcha_ttl: timedelta,
    start_timeout: timedelta,
    claimed_start_deadline: timedelta,
    checking_deadline: timedelta,
    total_deadline: timedelta,
    expired_message: str,
    unclaimed_message: str,
    interrupted_message: str,
    no_answer_message: str,
    check_id: int | None = None,
) -> int:
    """Close checks nobody can finish any more (only ``check_id`` when
    given). Returns how many.

    Besides the CAPTCHA time limit and lost leases, every open check has an
    absolute deadline, so even a worker that keeps its lease while stuck
    cannot hold a check (and a place under the open-checks limit) for long.
    """
    now = func.clock_timestamp()
    common = {
        "captcha_png": None,
        "captcha_answer": None,
        "refresh_requested": False,
        "finished_at": now,
        "updated_at": now,
    }
    rules = [
        (
            "expired",
            expired_message,
            and_(
                ChallanCheck.status == "waiting_captcha",
                ChallanCheck.captcha_at < _ago(captcha_ttl),
            ),
        ),
        (
            "failed",
            unclaimed_message,
            and_(
                ChallanCheck.status == "starting",
                ChallanCheck.runner_id.is_(None),
                ChallanCheck.created_at < _ago(start_timeout),
            ),
        ),
        (
            "failed",
            interrupted_message,
            and_(
                ChallanCheck.status.in_(OPEN_CHALLAN_STATUSES),
                ChallanCheck.runner_id.is_not(None),
                ChallanCheck.lease_expires_at < now,
            ),
        ),
        (
            "failed",
            no_answer_message,
            or_(
                and_(
                    ChallanCheck.status == "starting",
                    ChallanCheck.runner_id.is_not(None),
                    ChallanCheck.updated_at < _ago(claimed_start_deadline),
                ),
                and_(
                    ChallanCheck.status == "checking",
                    ChallanCheck.updated_at < _ago(checking_deadline),
                ),
                and_(
                    ChallanCheck.status.in_(OPEN_CHALLAN_STATUSES),
                    ChallanCheck.created_at < _ago(total_deadline),
                ),
            ),
        ),
    ]
    changed = 0
    for status, message, condition in rules:
        if check_id is not None:
            condition = and_(condition, ChallanCheck.id == check_id)
        changed += db.execute(
            update(ChallanCheck)
            .where(condition)
            .values(status=status, message=message, **common)
        ).rowcount
    return changed


# ---------- runner ----------


def claim_starting(
    db: Session, runner_id: str, limit: int, lease: timedelta
) -> list[ChallanCheck]:
    rows = list(
        db.scalars(
            select(ChallanCheck)
            .where(ChallanCheck.status == "starting", ChallanCheck.runner_id.is_(None))
            .order_by(ChallanCheck.id)
            .limit(limit)
            .with_for_update(skip_locked=True)
        )
    )
    now = db.scalar(select(func.clock_timestamp()))
    for row in rows:
        row.runner_id = runner_id
        row.lease_expires_at = now + lease
        row.updated_at = now
    return rows


def renew_leases(db: Session, runner_id: str, lease: timedelta) -> int:
    return db.execute(
        update(ChallanCheck)
        .where(
            ChallanCheck.runner_id == runner_id,
            ChallanCheck.status.in_(OPEN_CHALLAN_STATUSES),
        )
        .values(lease_expires_at=func.clock_timestamp() + lease)
    ).rowcount


def owned_open(db: Session, runner_id: str) -> list[ChallanCheck]:
    return list(
        db.scalars(
            select(ChallanCheck)
            .where(
                ChallanCheck.runner_id == runner_id,
                ChallanCheck.status.in_(OPEN_CHALLAN_STATUSES),
            )
            .order_by(ChallanCheck.id)
        )
    )


def needing_work(db: Session, runner_id: str) -> list[ChallanCheck]:
    """Owned checks with an answer to type or a new CAPTCHA to fetch."""
    return list(
        db.scalars(
            select(ChallanCheck)
            .where(
                ChallanCheck.runner_id == runner_id,
                or_(
                    and_(
                        ChallanCheck.status == "checking",
                        ChallanCheck.captcha_answer.is_not(None),
                    ),
                    and_(
                        ChallanCheck.status == "waiting_captcha",
                        ChallanCheck.refresh_requested.is_(True),
                    ),
                ),
            )
            .order_by(ChallanCheck.id)
        )
    )


# ---------- clean-up ----------


def delete_old_pictures(db: Session, days: int, batch: int) -> int:
    old = ChallanPicture.created_at < func.now() - func.make_interval(0, 0, 0, days)
    ids = select(ChallanPicture.id).where(old).order_by(ChallanPicture.id).limit(batch)
    return db.execute(
        delete(ChallanPicture).where(ChallanPicture.id.in_(ids.scalar_subquery()), old)
    ).rowcount


def clear_old_captchas(db: Session, days: int) -> int:
    """CAPTCHA pictures left on finished checks (normally cleared at once)."""
    return db.execute(
        update(ChallanCheck)
        .where(
            ChallanCheck.captcha_png.is_not(None),
            ChallanCheck.status.not_in(OPEN_CHALLAN_STATUSES),
            ChallanCheck.updated_at < func.now() - func.make_interval(0, 0, 0, days),
        )
        .values(captcha_png=None)
    ).rowcount
