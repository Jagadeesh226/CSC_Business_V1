"""Database access for e-Challan checks."""

from datetime import timedelta

from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.orm import Session

from app.models import (
    OPEN_CHALLAN_STATUSES,
    ChallanCheck,
    ChallanCheckItem,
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


def end_overdue(
    db: Session,
    *,
    captcha_ttl: timedelta,
    start_timeout: timedelta,
    expired_message: str,
    unclaimed_message: str,
    interrupted_message: str,
) -> int:
    """Close checks nobody can finish any more. Returns how many."""
    now = func.clock_timestamp()
    common = {
        "captcha_png": None,
        "captcha_answer": None,
        "refresh_requested": False,
        "finished_at": now,
        "updated_at": now,
    }
    changed = 0
    changed += db.execute(
        update(ChallanCheck)
        .where(
            ChallanCheck.status == "waiting_captcha",
            ChallanCheck.captcha_at < _ago(captcha_ttl),
        )
        .values(status="expired", message=expired_message, **common)
    ).rowcount
    changed += db.execute(
        update(ChallanCheck)
        .where(
            ChallanCheck.status == "starting",
            ChallanCheck.runner_id.is_(None),
            ChallanCheck.created_at < _ago(start_timeout),
        )
        .values(status="failed", message=unclaimed_message, **common)
    ).rowcount
    changed += db.execute(
        update(ChallanCheck)
        .where(
            ChallanCheck.status.in_(OPEN_CHALLAN_STATUSES),
            ChallanCheck.runner_id.is_not(None),
            ChallanCheck.lease_expires_at < now,
        )
        .values(status="failed", message=interrupted_message, **common)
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
