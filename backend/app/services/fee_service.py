from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models import JobFee, User
from app.repositories import fee_repository as repo
from app.repositories import job_repository
from app.schemas.fee import (
    FeeCreate,
    FeeListResponse,
    FeeRead,
    FeeTotals,
    FeeType,
    FeeUpdate,
)
from app.schemas.job import FINAL_STATUSES, AssigneeRef
from app.services import audit_service, job_service
from app.services.errors import BusinessRuleError, NotFoundError

# Rules (owner decisions, docs/contracts/decisions.md section 7):
# - Admins add, edit and remove fees on any job, including completed ones, to
#   correct mistakes. A cancelled job is read-only for everyone (owner rule,
#   6 Dec 2026).
# - Employees add fees only to open jobs they are assigned to, and only until
#   the job has a payment with status 'received'. They never edit or remove.
# - Removing a fee marks it; rows are never erased.
#
# Every write locks the job row first (the same lock order as the rest of
# job_service). Phase 3 payment recording must take the same job lock, so
# "no payment received yet" cannot change between this check and the insert.

FEE_NOT_FOUND = "Fee not found."
# job_fees.amount is NUMERIC(12, 2).
MAX_AMOUNT = Decimal("9999999999.99")


def _audit_value(value: object) -> str:
    return f"{value:.2f}" if isinstance(value, Decimal) else str(value)


def _locked_job(db: Session, job_id: int, actor: User):
    job = job_repository.get_job_for_update(db, job_id)
    if job is None:
        raise NotFoundError(job_service.JOB_NOT_FOUND)
    job_service.ensure_job_access(db, job_id, actor)
    # Every fee write (add, edit, remove) goes through here.
    job_service.ensure_not_cancelled(job)
    return job


def _fee_read(fee: JobFee, creator: User | None, remover: User | None) -> FeeRead:
    return FeeRead(
        id=fee.id,
        fee_type=fee.fee_type,
        description=fee.description,
        amount=fee.amount,
        created_by=AssigneeRef.model_validate(creator) if creator else None,
        created_at=fee.created_at,
        deleted_by=AssigneeRef.model_validate(remover) if remover else None,
        deleted_at=fee.deleted_at,
    )


def _read_one(db: Session, job_id: int, fee_id: int) -> FeeRead:
    for fee, creator, remover in repo.list_fees(db, job_id, include_removed=True):
        if fee.id == fee_id:
            return _fee_read(fee, creator, remover)
    raise NotFoundError(FEE_NOT_FOUND)


def list_fees(
    db: Session, job_id: int, viewer: User | None, include_removed: bool = False
) -> FeeListResponse:
    if job_repository.get_job(db, job_id) is None:
        raise NotFoundError(job_service.JOB_NOT_FOUND)
    job_service.ensure_job_access(db, job_id, viewer)
    totals = repo.active_totals(db, job_id)
    by_type = {t.value: totals.get(t.value, Decimal("0.00")) for t in FeeType}
    return FeeListResponse(
        items=[
            _fee_read(fee, creator, remover)
            for fee, creator, remover in repo.list_fees(db, job_id, include_removed)
        ],
        totals=FeeTotals(**by_type, total=sum(by_type.values(), Decimal("0.00"))),
    )


def add_fee(db: Session, job_id: int, data: FeeCreate, actor: User) -> FeeRead:
    job = _locked_job(db, job_id, actor)
    if not job_service.is_admin(actor):
        if job.status in FINAL_STATUSES:
            raise BusinessRuleError(f"Fees cannot be added to a {job.status} job.")
        if repo.has_received_payment(db, job_id):
            raise BusinessRuleError(
                "Fees can no longer be added: a payment has been received for "
                "this job. Ask an admin."
            )
    fee = _add(db, job_id, data.fee_type, data.description, data.amount, actor.id)
    db.commit()
    return _read_one(db, job_id, fee.id)


def _add(
    db: Session,
    job_id: int,
    fee_type: FeeType,
    description: str,
    amount: Decimal,
    actor_id: int | None,
    reason: str | None = None,
) -> JobFee:
    fee = repo.add_fee(
        db,
        JobFee(
            job_id=job_id,
            fee_type=fee_type.value,
            description=description,
            amount=amount,
            created_by=actor_id,
        ),
    )
    details: dict[str, object] = {
        "fee_id": fee.id,
        "fee_type": fee.fee_type,
        "amount": _audit_value(fee.amount),
    }
    if reason:
        details["reason"] = reason
    audit_service.record(
        db,
        action="fee_added",
        entity_type="job",
        entity_id=job_id,
        user_id=actor_id,
        details=details,
    )
    return fee


def _default_service_fee(service, people: int | None) -> Decimal | None:
    """What a new job starts with; None when it starts without a fee."""
    default = service.default_service_fee
    # A zero default means "no charge": fees are always positive amounts.
    if service.fee_type != "fixed" or default is None or default <= 0:
        return None
    return default * (people or 1)


def check_default_service_fee(service, people: int | None) -> None:
    """Before a job is made: many people must not take the fee past what a
    fee can hold."""
    amount = _default_service_fee(service, people)
    if amount is not None and amount > MAX_AMOUNT:
        raise BusinessRuleError("The fee for this many people is too large.")


def _fee_name(service_name: str, each: Decimal, people: int | None) -> str:
    """The line on the job and the receipt: "<service> (3 people x 150)"."""
    if people is None:
        return service_name
    if people == 1:
        return f"{service_name} (1 person)"
    rate = f"{each:.2f}".removesuffix(".00")
    return f"{service_name} ({people} people x {rate})"


def add_default_service_fee(
    db: Session,
    job_id: int,
    service,
    service_name: str,
    actor_id: int | None,
    people: int | None = None,
) -> None:
    """On job creation: a fixed-fee service starts the job with its default
    service fee as an expense line called ``service_name`` (caller commits).
    ``people``: the fee is for each person, so it is that many times the
    default. Variable-fee services add none."""
    amount = _default_service_fee(service, people)
    if amount is not None:
        _add(
            db,
            job_id,
            FeeType.EXPENSE,
            _fee_name(service_name, service.default_service_fee, people),
            amount,
            actor_id,
            reason="service_default",
        )


def update_fee(
    db: Session, job_id: int, fee_id: int, data: FeeUpdate, actor: User
) -> FeeRead:
    """Admin only (enforced by the route)."""
    _locked_job(db, job_id, actor)
    fee = repo.get_active_fee(db, job_id, fee_id)
    if fee is None:
        raise NotFoundError(FEE_NOT_FOUND)
    changes = data.model_dump(exclude_unset=True)
    if "fee_type" in changes:
        changes["fee_type"] = changes["fee_type"].value
    changed = {k: v for k, v in changes.items() if getattr(fee, k) != v}
    if changed:
        audit_service.record(
            db,
            action="fee_updated",
            entity_type="job",
            entity_id=job_id,
            user_id=actor.id,
            details={
                "fee_id": fee.id,
                "changes": {
                    k: {"old": _audit_value(getattr(fee, k)), "new": _audit_value(v)}
                    for k, v in changed.items()
                },
            },
        )
        for field, value in changed.items():
            setattr(fee, field, value)
    db.commit()
    return _read_one(db, job_id, fee_id)


def remove_fee(db: Session, job_id: int, fee_id: int, actor: User) -> None:
    """Admin only (enforced by the route). Marks the fee as removed."""
    _locked_job(db, job_id, actor)
    fee = repo.get_active_fee(db, job_id, fee_id)
    if fee is None:
        raise NotFoundError(FEE_NOT_FOUND)
    fee.deleted_at = datetime.now(UTC)
    fee.deleted_by = actor.id
    audit_service.record(
        db,
        action="fee_removed",
        entity_type="job",
        entity_id=job_id,
        user_id=actor.id,
        details={
            "fee_id": fee.id,
            "fee_type": fee.fee_type,
            "amount": _audit_value(fee.amount),
        },
    )
    db.commit()
