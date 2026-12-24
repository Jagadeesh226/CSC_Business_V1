"""e-Challan checks: the API side (View challan on a vehicle).

Flow: staff start a check on a vehicle (``start_check``); a background
worker's challan runner (app/workers/challan_runner.py) opens the
government site and saves the CAPTCHA picture; the person reads it
(``captcha_image``) and sends what they read (``answer``); the runner types
it in and saves the result. CAPTCHAs are always answered by a person.

Access: exactly as viewing the vehicle (vehicle_service.get_visible); a
check on a vehicle the user cannot see is 404.

Limits: at most CHALLAN_MAX_OPEN (default 3) checks open at once (others
get 429 and try again shortly); one open check per vehicle (starting again
returns it); a CAPTCHA not answered within 5 minutes expires the check; 3
wrong answers end it.
"""

from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import ChallanCheck, ChallanCheckItem, ChallanPayment, User
from app.repositories import challan_repository as repo
from app.repositories.document_repository import users_by_id
from app.schemas.challan import (
    ChallanCheckRead,
    ChallanCheckSummary,
    ChallanItemRead,
    ChallanPaymentRead,
)
from app.schemas.job import AssigneeRef
from app.services import audit_service, vehicle_service
from app.services.errors import (
    BusinessRuleError,
    ConflictError,
    NotFoundError,
    TooManyAttemptsError,
)

MAX_TRIES = 3
CAPTCHA_TTL = timedelta(minutes=5)
START_TIMEOUT = timedelta(minutes=3)  # not picked up by any worker
# Absolute deadlines (a stuck worker cannot hold a check for long):
CLAIMED_START_DEADLINE = timedelta(minutes=3)  # opening the site
CHECKING_DEADLINE = timedelta(minutes=6)  # reading the answer and pictures
TOTAL_DEADLINE = timedelta(minutes=20)  # anything, all tries included
RETRY_AFTER_SECONDS = 30
# The site's page is kept this long after a check, to go on to the payment
# without another CAPTCHA.
PAYMENT_WINDOW = timedelta(minutes=5)
# For waiting for the worker, and again for its steps (at most 2 minutes).
PAYMENT_DEADLINE = timedelta(minutes=4)
PAYMENT_REUSE = timedelta(minutes=30)

PAYMENT_NOT_OFFERED = "The payment page cannot be prepared for this challan."
PAYMENT_TOO_LATE = (
    "This list is too old to go on to the payment. Please check the challans again."
)
PAYMENT_OTHER_AMOUNT = (
    "A payment page for a different amount was prepared for this challan a short "
    "while ago. Please check on the e-Challan site directly."
)
PAYMENT_NOT_PICKED_UP = (
    "The payment was not started: the site's page is no longer open. Please "
    "check the challans again."
)
PAYMENT_INTERRUPTED = (
    "The payment page was not ready in time. The site may have recorded a "
    "payment as started, but nothing was paid. Check the challans again before "
    "trying again."
)
CHECK_NOT_FOUND = "Challan check not found."
EXPIRED_MESSAGE = "The CAPTCHA was not typed within 5 minutes. Please start again."
UNCLAIMED_MESSAGE = (
    "The challan checker did not start. Ask the admin to check that the "
    "background worker is running."
)
INTERRUPTED_MESSAGE = (
    "The check was interrupted (the background worker stopped). Please start again."
)
NO_REGISTRATION = "This vehicle has no registration number to check."
TOO_MANY_OPEN = "{n} challan checks are already open. Please try again in a minute."
NO_CAPTCHA_WAITING = "No CAPTCHA is waiting for this check."
NEW_CAPTCHA_LOADING = "A new picture is loading; type the new letters."
NO_ANSWER_MESSAGE = "The e-Challan site did not respond. Try again."


def end_overdue(db: Session, check_id: int | None = None) -> int:
    """Expire unanswered CAPTCHAs and fail checks nobody can finish (all
    of them, or only ``check_id``: the cheap form for polling)."""
    return repo.end_overdue(
        db,
        captcha_ttl=CAPTCHA_TTL,
        start_timeout=START_TIMEOUT,
        claimed_start_deadline=CLAIMED_START_DEADLINE,
        checking_deadline=CHECKING_DEADLINE,
        total_deadline=TOTAL_DEADLINE,
        expired_message=EXPIRED_MESSAGE,
        unclaimed_message=UNCLAIMED_MESSAGE,
        interrupted_message=INTERRUPTED_MESSAGE,
        no_answer_message=NO_ANSWER_MESSAGE,
        check_id=check_id,
    )


def _now(db: Session):
    return db.scalar(select(func.clock_timestamp()))


# ---------- reading ----------


def _requested_by(check: ChallanCheck, users: dict[int, User]) -> AssigneeRef | None:
    user = users.get(check.requested_by) if check.requested_by else None
    return AssigneeRef(id=user.id, name=user.name) if user else None


def _summary_fields(check: ChallanCheck, users: dict[int, User]) -> dict:
    return {
        "id": check.id,
        "vehicle_id": check.vehicle_id,
        "registration_number": check.registration_key,
        "status": check.status,
        "message": check.message,
        "total_count": check.total_count,
        "total_amount": check.total_amount,
        "checked_at": check.checked_at,
        "created_at": check.created_at,
        "requested_by": _requested_by(check, users),
    }


def can_prepare_payment(item) -> bool:
    """Only Goa's challans: other states use payment pages not seen yet."""
    return (
        item.payment_kind == "payable"
        and (item.state or "").upper() == "GA"
        and item.amount is not None
        and item.amount > 0
    )


def _read(db: Session, check: ChallanCheck) -> ChallanCheckRead:
    users = users_by_id(db, {check.requested_by})
    items = repo.items(db, check.id)
    stored = repo.stored_picture_counts(db, [i.id for i in items])
    waiting = check.status == "waiting_captcha" and check.captcha_png is not None
    return ChallanCheckRead(
        **_summary_fields(check, users),
        tries=check.tries,
        max_tries=MAX_TRIES,
        captcha_waiting=waiting,
        captcha_version=check.captcha_version,
        captcha_expires_at=(
            check.captcha_at + CAPTCHA_TTL if waiting and check.captcha_at else None
        ),
        items=[
            ChallanItemRead(
                id=i.id,
                challan_no=i.challan_no,
                challan_date=i.challan_date,
                state=i.state,
                department=i.department,
                office=i.office,
                amount=i.amount,
                status=i.status,
                picture_count=i.picture_count,
                pictures_available=stored.get(i.id, 0) > 0,
                payment_kind=i.payment_kind,
                payment_text=i.payment_text,
                can_prepare_payment=can_prepare_payment(i),
            )
            for i in items
        ],
    )


def _visible_check(
    db: Session, check_id: int, viewer: User, *, for_update: bool = False
) -> ChallanCheck:
    check = repo.get(db, check_id, for_update=for_update)
    if check is None:
        raise NotFoundError(CHECK_NOT_FOUND)
    try:
        vehicle_service.get_visible(db, check.vehicle_id, viewer)
    except NotFoundError:
        raise NotFoundError(CHECK_NOT_FOUND) from None
    return check


def get_check(db: Session, check_id: int, viewer: User) -> ChallanCheckRead:
    check = _visible_check(db, check_id, viewer)
    if check.status in ("starting", "waiting_captcha", "checking") and end_overdue(
        db, check.id
    ):
        db.commit()
        db.refresh(check)
    return _read(db, check)


def list_for_vehicle(
    db: Session, vehicle_id: int, viewer: User, limit: int
) -> list[ChallanCheckSummary]:
    vehicle_service.get_visible(db, vehicle_id, viewer)
    checks = repo.recent_for_vehicle(db, vehicle_id, limit)
    users = users_by_id(db, {c.requested_by for c in checks})
    return [ChallanCheckSummary(**_summary_fields(c, users)) for c in checks]


def captcha_image(db: Session, check_id: int, viewer: User) -> bytes:
    check = _visible_check(db, check_id, viewer)
    if check.status != "waiting_captcha" or check.captcha_png is None:
        raise NotFoundError(NO_CAPTCHA_WAITING)
    if check.captcha_at is not None and check.captcha_at + CAPTCHA_TTL < _now(db):
        end_overdue(db, check.id)
        db.commit()
        raise NotFoundError(NO_CAPTCHA_WAITING)
    return check.captcha_png


def picture(
    db: Session, check_id: int, item_id: int, position: int, viewer: User
) -> tuple[bytes, str]:
    check = _visible_check(db, check_id, viewer)
    item = repo.get_item(db, check.id, item_id)
    if item is None:
        raise NotFoundError("Challan not found.")
    stored = repo.get_picture(db, item.id, position)
    if stored is None:
        if position <= item.picture_count:
            raise NotFoundError(
                "This picture is no longer kept (pictures are removed after 7 days)."
            )
        raise NotFoundError("Picture not found.")
    audit_service.record(
        db,
        action="challan_picture_viewed",
        entity_type="challan_check",
        entity_id=check.id,
        user_id=viewer.id,
        details={
            "vehicle_id": check.vehicle_id,
            "item_id": item.id,
            "picture": position,
        },
    )
    db.commit()
    return stored.data, stored.content_type


# ---------- changing ----------


def start_check(
    db: Session, vehicle_id: int, actor: User
) -> tuple[ChallanCheckRead, bool]:
    """Returns (check, created). An open check of this vehicle (started by
    anyone) is returned instead of opening a second one."""
    vehicle = vehicle_service.get_visible(db, vehicle_id, actor)
    key = vehicle.registration_key or ""
    if not key:
        raise BusinessRuleError(NO_REGISTRATION)
    repo.lock_starts(db)
    end_overdue(db)
    existing = repo.open_for_vehicle(db, vehicle.id)
    if existing is not None:
        db.commit()
        return _read(db, existing), False
    limit = get_settings().challan_max_open
    if repo.count_open(db) >= limit:
        db.commit()  # keep the overdue checks closed
        raise TooManyAttemptsError(TOO_MANY_OPEN.format(n=limit), RETRY_AFTER_SECONDS)
    check = ChallanCheck(
        vehicle_id=vehicle.id,
        registration_key=key[:20],
        requested_by=actor.id,
        status="starting",
        tries=0,
        captcha_version=0,
        refresh_requested=False,
    )
    db.add(check)
    db.flush()
    audit_service.record(
        db,
        action="challan_check_started",
        entity_type="vehicle",
        entity_id=vehicle.id,
        user_id=actor.id,
        details={"challan_check_id": check.id},
    )
    db.commit()
    db.refresh(check)
    return _read(db, check), True


def answer(db: Session, check_id: int, captcha: str, actor: User) -> ChallanCheckRead:
    _visible_check(db, check_id, actor)
    # Before taking the row lock (lock order: one row at a time).
    if end_overdue(db, check_id):
        db.commit()
    check = repo.get(db, check_id)
    db.refresh(check, with_for_update=True)  # fresh values, row locked
    now = _now(db)
    if check.status != "waiting_captcha" or check.captcha_png is None:
        raise ConflictError(NO_CAPTCHA_WAITING)
    if check.refresh_requested:
        # The answer would be typed into the new picture.
        raise ConflictError(NEW_CAPTCHA_LOADING)
    check.captcha_answer = captcha
    check.tries += 1
    check.status = "checking"
    check.captcha_png = None
    check.message = None
    check.updated_at = now
    db.commit()
    db.refresh(check)
    return _read(db, check)


def request_new_captcha(db: Session, check_id: int, actor: User) -> ChallanCheckRead:
    check = _visible_check(db, check_id, actor, for_update=True)
    if check.status != "waiting_captcha":
        raise ConflictError(NO_CAPTCHA_WAITING)
    check.refresh_requested = True
    check.updated_at = _now(db)
    db.commit()
    db.refresh(check)
    return _read(db, check)


# ---------- going to the payment page ----------


def _payment_read(payment: ChallanPayment, item: ChallanCheckItem):
    return ChallanPaymentRead(
        id=payment.id,
        challan_no=item.challan_no,
        status=payment.status,
        message=payment.message,
        amount=payment.amount,
        echallan_no=payment.echallan_no,
        payment_url=payment.payment_url,
        created_at=payment.created_at,
    )


def _payment_item(
    db: Session, check_id: int, item_id: int, viewer: User
) -> tuple[ChallanCheck, ChallanCheckItem]:
    check = _visible_check(db, check_id, viewer)
    item = repo.get_item(db, check.id, item_id)
    if item is None:
        raise NotFoundError("Challan not found.")
    return check, item


def end_overdue_payments(db: Session) -> int:
    return repo.fail_overdue_payments(
        db, PAYMENT_DEADLINE, PAYMENT_NOT_PICKED_UP, PAYMENT_INTERRUPTED
    )


def start_payment(
    db: Session, check_id: int, item_id: int, actor: User
) -> ChallanPaymentRead:
    """Ask the worker to go to the page where the person pays this challan.
    Asking again gives the same payment: nothing is started twice."""
    check, item = _payment_item(db, check_id, item_id, actor)
    repo.lock_starts(db)
    end_overdue_payments(db)
    existing = repo.payment_for(db, check, item, PAYMENT_REUSE)
    if existing is not None:
        db.commit()
        db.refresh(existing)
        if existing.amount != item.amount:
            raise ConflictError(PAYMENT_OTHER_AMOUNT)
        return _payment_read(existing, item)
    if not can_prepare_payment(item):
        raise ConflictError(PAYMENT_NOT_OFFERED)
    if (
        check.finished_at is None
        or check.finished_at + PAYMENT_WINDOW < _now(db)
        or repo.failed_since(db, check, item)
    ):
        raise ConflictError(PAYMENT_TOO_LATE)
    payment = ChallanPayment(
        item_id=item.id,
        requested_by=actor.id,
        status="starting",
        amount=item.amount,
    )
    db.add(payment)
    db.flush()
    audit_service.record(
        db,
        action="challan_payment_started",
        entity_type="challan_check",
        entity_id=check.id,
        user_id=actor.id,
        details={
            "vehicle_id": check.vehicle_id,
            "item_id": item.id,
            "challan_payment_id": payment.id,
        },
    )
    db.commit()
    db.refresh(payment)
    return _payment_read(payment, item)


def get_payment(
    db: Session, check_id: int, item_id: int, viewer: User
) -> ChallanPaymentRead:
    check, item = _payment_item(db, check_id, item_id, viewer)
    if end_overdue_payments(db):
        db.commit()
    payment = repo.payment_for(db, check, item, PAYMENT_REUSE)
    if payment is None:
        raise NotFoundError("No payment was started for this challan.")
    db.refresh(payment)
    return _payment_read(payment, item)
