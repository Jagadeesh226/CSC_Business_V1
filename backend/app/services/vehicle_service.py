"""Vehicles and their validity dates.

Access (permissions.md: vehicles):
- Admins see and change every vehicle.
- Employees see vehicles they are responsible for, and vehicles of
  customers they have an open job for; anything else is 404. They can add
  vehicles (assigned to themselves) and edit the vehicles they see, except
  the owner (customer), the person responsible and active/inactive.
- Chassis and engine numbers are stored encrypted and shown in full to
  everyone who may see the vehicle (owner decision, 12 Dec 2026: nothing
  is masked). ``reveal`` is still accepted but changes nothing. Changing
  them stays limited to an admin or the responsible employee.

Validity dates keep their history: setting a date adds a row and retires
the previous one.
"""

import math
from datetime import date, datetime

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.storage import seal, unseal
from app.core.vehicle_numbers import normalize
from app.models import Customer, User, Vehicle, VehicleExpiry
from app.repositories import vehicle_repository as repo
from app.repositories.document_repository import users_by_id
from app.repositories.readiness_repository import business_today
from app.schemas.job import AssigneeRef
from app.schemas.vehicle import (
    DETAIL_FIELDS,
    ExpiryHistoryResponse,
    ExpiryRead,
    ExpirySet,
    ExpiryType,
    ValueSource,
    VehicleCreate,
    VehicleCustomerRef,
    VehicleListResponse,
    VehicleRead,
    VehicleUpdate,
)
from app.services import (
    audit_service,
    document_service,
    job_service,
    reminder_service,
)
from app.services.errors import (
    BusinessRuleError,
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
)

VEHICLE_NOT_FOUND = "Vehicle not found."
DUPLICATE = "A vehicle with this registration number already exists."
ADMIN_ONLY_FIELDS = ("customer_id", "assigned_to", "is_active")


def _constraint(exc: IntegrityError) -> str | None:
    return getattr(getattr(exc.orig, "diag", None), "constraint_name", None)


def _now(db: Session) -> datetime:
    return db.scalar(select(func.clock_timestamp()))


def _context(vehicle_id: int, part: str) -> str:
    return f"vehicle:{vehicle_id}:{part}"


def _audit(db: Session, action: str, vehicle: Vehicle, actor: User, **details):
    audit_service.record(
        db,
        action=action,
        entity_type="vehicle",
        entity_id=vehicle.id,
        user_id=actor.id,
        details=details or None,
    )


# ---------- access ----------


def _visible(db: Session, vehicle: Vehicle | None, viewer: User) -> Vehicle:
    if vehicle is None:
        raise NotFoundError(VEHICLE_NOT_FOUND)
    if not job_service.is_admin(viewer) and not repo.is_visible(
        db, vehicle.id, viewer.id
    ):
        raise NotFoundError(VEHICLE_NOT_FOUND)
    return vehicle


def get_visible(db: Session, vehicle_id: int, viewer: User) -> Vehicle:
    return _visible(db, repo.get(db, vehicle_id), viewer)


def can_reveal(vehicle: Vehicle, viewer: User) -> bool:
    return job_service.is_admin(viewer) or vehicle.assigned_to == viewer.id


# ---------- reading ----------


def _expiry_reads(
    rows: list[VehicleExpiry], users: dict[int, User], today: date
) -> list[ExpiryRead]:
    return [
        ExpiryRead(
            expiry_type=row.expiry_type,
            valid_until=row.valid_until,
            days_left=(row.valid_until - today).days if row.valid_until else None,
            source=row.source,
            source_document_id=row.source_document_id,
            recorded_by=AssigneeRef.model_validate(users[row.recorded_by])
            if row.recorded_by in users
            else None,
            recorded_at=row.recorded_at,
        )
        for row in rows
    ]


def _identifier(vehicle: Vehicle, part: str, reveal: bool = True) -> str | None:
    """The full number (owner decision, 12 Dec 2026: nothing masked)."""
    sealed = getattr(vehicle, f"{part}_sealed")
    if sealed is None:
        return None
    return unseal(sealed, _context(vehicle.id, part)).decode()


def _reads(
    db: Session,
    rows: list[tuple[Vehicle, Customer]],
    reveal_ids: set[int] = frozenset(),
) -> list[VehicleRead]:
    vehicles = [v for v, _ in rows]
    expiries = repo.current_expiries(db, [v.id for v in vehicles])
    user_ids = {v.assigned_to for v in vehicles}
    user_ids |= {e.recorded_by for rows_ in expiries.values() for e in rows_}
    users = users_by_id(db, user_ids)
    today = business_today(db)
    out = []
    for vehicle, customer in rows:
        out.append(
            VehicleRead(
                id=vehicle.id,
                customer=VehicleCustomerRef(
                    id=customer.id, name=customer.name, phone=customer.phone
                ),
                registration_number=vehicle.registration_number,
                category=vehicle.category,
                owner_name=vehicle.owner_name,
                chassis_number=_identifier(vehicle, "chassis"),
                engine_number=_identifier(vehicle, "engine"),
                # Kept for older clients; never masked any more.
                identifiers_masked=False,
                assigned_to=AssigneeRef.model_validate(users[vehicle.assigned_to])
                if vehicle.assigned_to in users
                else None,
                contact_phone=vehicle.contact_phone,
                contact_phone_source=vehicle.contact_phone_source,
                vehicle_class=vehicle.vehicle_class,
                fuel_type=vehicle.fuel_type,
                registration_date=vehicle.registration_date,
                registering_authority=vehicle.registering_authority,
                emission_norm=vehicle.emission_norm,
                hypothecated=vehicle.hypothecated,
                vehicle_status=vehicle.vehicle_status,
                is_active=vehicle.is_active,
                created_at=vehicle.created_at,
                updated_at=vehicle.updated_at,
                expiries=_expiry_reads(expiries[vehicle.id], users, today),
            )
        )
    return out


def _read(
    db: Session,
    vehicle: Vehicle,
    reveal: bool = False,
    document_number: str | None = None,
) -> VehicleRead:
    customer = db.get(Customer, vehicle.customer_id)
    read = _reads(db, [(vehicle, customer)], {vehicle.id} if reveal else set())[0]
    if document_number is not None:
        read.document_registration_number = document_number
    return read


def get_vehicle(
    db: Session, vehicle_id: int, viewer: User, reveal: bool = False
) -> VehicleRead:
    """``reveal`` is kept for older clients: full numbers are always shown
    (owner decision, 12 Dec 2026), so it no longer needs a right or an
    audit entry."""
    vehicle = get_visible(db, vehicle_id, viewer)
    return _read(db, vehicle)


def list_vehicles(
    db: Session,
    viewer: User,
    *,
    page: int,
    page_size: int,
    search: str | None = None,
    customer_id: int | None = None,
    assigned_to: int | None = None,
    category: str | None = None,
    is_active: bool | None = True,
) -> VehicleListResponse:
    search = (search or "").strip()
    rows, total = repo.search(
        db,
        employee_id=None if job_service.is_admin(viewer) else viewer.id,
        key=normalize(search) or None,
        text=search or None,
        customer_id=customer_id,
        assigned_to=assigned_to,
        category=category,
        is_active=is_active,
        offset=(page - 1) * page_size,
        limit=page_size,
    )
    return VehicleListResponse(
        items=_reads(db, rows),
        total=total,
        page=page,
        page_size=page_size,
        total_pages=math.ceil(total / page_size) if total else 0,
    )


# ---------- writing ----------


def set_identifier(vehicle: Vehicle, part: str, value: str | None) -> None:
    if value is None:
        setattr(vehicle, f"{part}_sealed", None)
        setattr(vehicle, f"{part}_last4", None)
    else:
        setattr(
            vehicle, f"{part}_sealed", seal(value.encode(), _context(vehicle.id, part))
        )
        setattr(vehicle, f"{part}_last4", value[-4:])


def identifier_value(vehicle: Vehicle, part: str) -> str | None:
    return _identifier(vehicle, part)


def _check_user(db: Session, user_id: int) -> None:
    user = db.get(User, user_id)
    if user is None or not user.is_active:
        raise BusinessRuleError("The person responsible must be an active user.")


def _check_customer(db: Session, customer_id: int) -> None:
    if db.get(Customer, customer_id) is None:
        raise NotFoundError("Customer not found.")


def create_vehicle(db: Session, data: VehicleCreate, actor: User) -> VehicleRead:
    """With ``document_read_id`` the read is checked and locked first (404
    if not the actor's, 409 if used for anything else, 422 if not a
    vehicle document); the same request sent again returns the vehicle it
    made. The read becomes the customer's document, linked to the vehicle,
    in the same transaction; nothing read is copied onto the vehicle.

    A number read that differs from the one sent (owner decision B-1, 14
    Dec 2026) is not refused (staff may be correcting a misread), but the
    document is not linked as this vehicle's: its dates are recorded as
    typed ('manual'), its reading is left to the normal matching, the
    difference is audited and the response carries the number read."""
    from app.services import document_read_service

    key = normalize(data.registration_number)
    read = None
    read_number = None
    if data.document_read_id is not None:
        read, made = document_read_service.lock_for_vehicle(
            db, data.document_read_id, actor, key
        )
        read_number = document_read_service.read_registration(read)
        if read_number is not None and normalize(read_number) == key:
            read_number = None  # the same number: nothing to warn about
        if made is not None:
            db.rollback()
            return _read(db, made, document_number=read_number)
    _check_customer(db, data.customer_id)
    admin = job_service.is_admin(actor)
    if data.assigned_to is not None and not admin:
        raise PermissionDeniedError("Only an admin can choose who is responsible.")
    if data.assigned_to is not None:
        _check_user(db, data.assigned_to)
    # Uniqueness means a 409 tells the caller the number is taken somewhere;
    # unavoidable while one vehicle is one record.
    if repo.by_key(db, key) is not None:
        raise ConflictError(DUPLICATE)
    try:
        vehicle = repo.add(
            db,
            Vehicle(
                customer_id=data.customer_id,
                registration_number=data.registration_number,
                registration_key=key,
                category=data.category.value,
                owner_name=data.owner_name,
                **{field: getattr(data, field) for field in DETAIL_FIELDS},
                assigned_to=data.assigned_to if admin else actor.id,
                contact_phone=data.contact_phone,
                contact_phone_source=ValueSource.MANUAL.value
                if data.contact_phone
                else None,
                created_by=actor.id,
            ),
        )
    except IntegrityError as exc:
        db.rollback()
        if _constraint(exc) == "uq_vehicles_registration_key":
            raise ConflictError(DUPLICATE) from None
        raise
    set_identifier(vehicle, "chassis", data.chassis_number)
    set_identifier(vehicle, "engine", data.engine_number)
    _audit(
        db,
        "vehicle_created",
        vehicle,
        actor,
        registration_number=vehicle.registration_number,
        customer_id=vehicle.customer_id,
        **({"document_read_id": read.id} if read is not None else {}),
        **({"registration_differs": True} if read_number else {}),
    )
    differs = read_number is not None
    document = (
        document_read_service.attach_to_vehicle(
            db, read, vehicle, actor, number_differs=differs
        )
        if read is not None
        else None
    )
    if differs:
        _audit(
            db,
            "vehicle_read_number_differs",
            vehicle,
            actor,
            document_read_id=read.id,
            document_id=document.id,
            document_registration_number=read_number,
            registration_number=vehicle.registration_number,
        )
    _record_create_expiries(
        db,
        vehicle,
        data.expiries or {},
        read,
        None if differs else document,
        actor,
    )
    db.commit()
    return _read(db, vehicle, document_number=read_number)


def _record_create_expiries(db, vehicle, expiries, read, document, actor) -> None:
    """The dates sent with a new vehicle: 'document' (with the document)
    when the date is the one read from its document, else 'manual' (always
    'manual' when ``document`` is None, e.g. the document's number is
    another vehicle's)."""
    from app.services import document_read_service
    from app.services.integration.ocr_validators import clean_date

    read_values = (
        document_read_service.extracted_values(read).get("fields", {})
        if read is not None
        else {}
    )
    for expiry_type, valid_until in sorted(
        expiries.items(), key=lambda kv: kv[0].value
    ):
        key = f"{expiry_type.value}_valid_until"  # the reading's key
        from_document = (
            document is not None
            and clean_date(read_values.get(key)) == valid_until.isoformat()
        )
        record_expiry(
            db,
            vehicle,
            expiry_type.value,
            valid_until,
            source=ValueSource.DOCUMENT.value
            if from_document
            else ValueSource.MANUAL.value,
            document_id=document.id if from_document else None,
            actor_id=actor.id,
        )


def update_vehicle(
    db: Session, vehicle_id: int, data: VehicleUpdate, actor: User
) -> VehicleRead:
    _visible(db, repo.get(db, vehicle_id), actor)
    vehicle = repo.lock(db, vehicle_id)
    changes = data.model_dump(exclude_unset=True)
    admin = job_service.is_admin(actor)
    blocked = sorted(f for f in ADMIN_ONLY_FIELDS if f in changes)
    if blocked and not admin:
        raise PermissionDeniedError(f"Only an admin can change: {', '.join(blocked)}.")
    # Changing a number you may not see would let you wipe it, or test
    # guesses against it; only those who may see it can change it.
    if not can_reveal(vehicle, actor) and (
        "chassis_number" in changes or "engine_number" in changes
    ):
        raise PermissionDeniedError(
            "Only an admin or the employee responsible for this vehicle can "
            "change its chassis and engine numbers."
        )
    changed: list[str] = []
    if "registration_number" in changes:
        key = normalize(changes["registration_number"])
        if key != vehicle.registration_key:
            other = repo.by_key(db, key)
            if other is not None and other.id != vehicle.id:
                raise ConflictError(DUPLICATE)
            vehicle.registration_key = key
        if changes["registration_number"] != vehicle.registration_number:
            vehicle.registration_number = changes["registration_number"]
            changed.append("registration_number")
    moves: dict[str, dict] = {}
    if "customer_id" in changes and changes["customer_id"] != vehicle.customer_id:
        _check_customer(db, changes["customer_id"])
        if repo.has_open_jobs(db, vehicle.id):
            raise BusinessRuleError(
                "Finish or unlink the open jobs for this vehicle before "
                "moving it to another customer."
            )
        moves["customer_id"] = {
            "from": vehicle.customer_id,
            "to": changes["customer_id"],
        }
        vehicle.customer_id = changes["customer_id"]
        changed.append("customer_id")
    if "assigned_to" in changes and changes["assigned_to"] != vehicle.assigned_to:
        if changes["assigned_to"] is not None:
            _check_user(db, changes["assigned_to"])
        moves["assigned_to"] = {
            "from": vehicle.assigned_to,
            "to": changes["assigned_to"],
        }
        vehicle.assigned_to = changes["assigned_to"]
        changed.append("assigned_to")
    for field in ("category", "owner_name", "is_active", *DETAIL_FIELDS):
        if field in changes:
            value = changes[field]
            value = value.value if hasattr(value, "value") else value
            if getattr(vehicle, field) != value:
                setattr(vehicle, field, value)
                changed.append(field)
    for part in ("chassis", "engine"):
        field = f"{part}_number"
        if field in changes and changes[field] != identifier_value(vehicle, part):
            set_identifier(vehicle, part, changes[field])
            changed.append(field)
    if "contact_phone" in changes and changes["contact_phone"] != vehicle.contact_phone:
        vehicle.contact_phone = changes["contact_phone"]
        vehicle.contact_phone_source = (
            ValueSource.MANUAL.value if changes["contact_phone"] else None
        )
        changed.append("contact_phone")
    if "assigned_to" in changed:
        db.flush()
        reminder_service.notify_responsible(
            db, vehicle, previous=moves["assigned_to"]["from"]
        )
    if "is_active" in changed:
        # Inactive vehicles have no open reminders; reactivating brings
        # back the ones now due.
        db.flush()
        reminder_service.sync_vehicle(db, vehicle)
    if changed:
        vehicle.updated_at = _now(db)
        # Field names only (plus who/which customer it moved between): no
        # identifier values in the audit trail.
        _audit(db, "vehicle_updated", vehicle, actor, fields=sorted(changed), **moves)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        if _constraint(exc) == "uq_vehicles_registration_key":
            raise ConflictError(DUPLICATE) from None
        raise
    return _read(db, vehicle)


def set_expiry(
    db: Session,
    vehicle_id: int,
    expiry_type: ExpiryType,
    data: ExpirySet,
    actor: User,
) -> VehicleRead:
    _visible(db, repo.get(db, vehicle_id), actor)
    vehicle = repo.lock(db, vehicle_id)
    source = ValueSource.MANUAL.value
    if data.document_id is not None:
        document = document_service.get_accessible(db, data.document_id, actor)
        if document.customer_id != vehicle.customer_id:
            raise BusinessRuleError("That document belongs to another customer.")
        source = ValueSource.DOCUMENT.value
    record_expiry(
        db,
        vehicle,
        expiry_type.value,
        data.valid_until,
        source=source,
        document_id=data.document_id,
        actor_id=actor.id,
    )
    db.commit()
    return _read(db, vehicle)


def record_expiry(
    db: Session,
    vehicle: Vehicle,
    expiry_type: str,
    valid_until: date | None,
    *,
    source: str,
    document_id: int | None = None,
    actor_id: int | None = None,
) -> bool:
    """Record a validity date on a locked vehicle (caller commits): the old
    date stays in the history, reminders follow at once, and it is audited.
    Returns False when nothing changed."""
    current = repo.current_expiry(db, vehicle.id, expiry_type)
    unchanged = (
        current is not None
        and current.valid_until == valid_until
        and current.source_document_id == document_id
    )
    if unchanged or (current is None and valid_until is None):
        return False
    if current is not None:
        current.is_current = False
        db.flush()
    repo.add(
        db,
        VehicleExpiry(
            vehicle_id=vehicle.id,
            expiry_type=expiry_type,
            valid_until=valid_until,
            source=source,
            source_document_id=document_id,
            is_current=True,
            recorded_by=actor_id,
            recorded_at=_now(db),
        ),
    )
    vehicle.updated_at = _now(db)
    # Reminders follow the new date at once (no waiting for the daily check).
    reminder_service.sync_vehicle(db, vehicle, expiry_type)
    audit_service.record(
        db,
        action="vehicle_expiry_set",
        entity_type="vehicle",
        entity_id=vehicle.id,
        user_id=actor_id,
        details={
            "expiry_type": expiry_type,
            "valid_until": valid_until.isoformat() if valid_until else None,
            "previous": current.valid_until.isoformat()
            if current is not None and current.valid_until
            else None,
            "source": source,
        },
    )
    return True


def expiry_history(
    db: Session, vehicle_id: int, expiry_type: ExpiryType, viewer: User
) -> ExpiryHistoryResponse:
    vehicle = get_visible(db, vehicle_id, viewer)
    rows = repo.history(db, vehicle.id, expiry_type.value)
    users = users_by_id(db, {r.recorded_by for r in rows})
    return ExpiryHistoryResponse(
        expiry_type=expiry_type,
        items=_expiry_reads(rows, users, business_today(db)),
    )
