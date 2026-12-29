"""Registration certificate → vehicle, automatically (Phase 4.1).

When OCR has read a document whose type is the registration certificate,
``process`` runs in the same transaction as saving the OCR result:

- Confident, valid readings are applied with no person involved: a new
  vehicle is created for the document's customer (assigned to the employee
  who uploaded it), or empty fields of the existing vehicle are filled.
- A reading that is low-confidence, missing or invalid (e.g. a chassis
  number that is not 17 characters) is not applied; it waits for a person
  (``check_fields``), and only that field.
- A reading that differs from a value already on the vehicle is never
  applied on its own (AGENTS.md: OCR must not silently overwrite verified
  data); it waits for one "accept" from a person (``pending_changes``).
- A registration already used by another customer's vehicle is a
  ``conflict`` for a person (an admin can move the vehicle).

Every step is audited by field name only; OCR's reading is kept encrypted.

Client Phase 5 (owner decisions, 12 Dec 2026):

- The RC also offers the vehicle class, fuel type and registration date
  (same rules: confident readings fill empty fields, the rest wait).
- A vehicle status screenshot (``kind`` 'vehicle_status_screenshot', a
  phone screenshot of a vehicle-search app) offers registration details
  and validity dates for one existing vehicle: the vehicle of the
  document's job, else the customer's vehicle with the screenshot's
  number. Nothing is applied on its own: every value that differs from the
  vehicle waits for a person to accept it, field by field. If the number on
  the screenshot is not that vehicle's, the reading is a ``mismatch`` and
  nothing can be applied from it. Its owner name is never read. Dates go
  through ``vehicle_service.record_expiry``: history kept, reminders
  follow, audited, exactly like a date typed by hand.

Review fixes (owner decisions, 13 Dec 2026):

- A ``mismatch`` is never a silent dead end (S-1): the uploader is
  notified, it counts in the work queue's readings and is listed in the
  review queue, and its message tells "no vehicle with this number yet"
  apart from "the number belongs to a different vehicle". When the reading
  is opened or resolved and a matching vehicle now exists (e.g. its RC was
  read after the screenshot), it is matched again: ``needs_check``.
- Free text that equals the vehicle's value (spaces and case aside) is no
  change and is not flagged (N-3).
"""

import json
import logging
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, object_session

from app.core.storage import seal, unseal
from app.core.vehicle_numbers import normalize
from app.models import Document, Job, JobDocument, User, Vehicle, VehicleIntake
from app.repositories import vehicle_repository
from app.schemas.job import AssigneeRef, JobStatus
from app.schemas.vehicle import (
    VehicleCategory,
    clean_identifier,
    clean_registration,
)
from app.schemas.vehicle_intake import (
    IntakeCheckField,
    IntakeKind,
    IntakePendingChange,
    IntakeRead,
    IntakeResolve,
    IntakeStatus,
    IntakeVehicleRef,
)
from app.services import (
    audit_service,
    document_service,
    job_service,
    notification_service,
)
from app.services import vehicle_service as vehicles
from app.services.errors import (
    BusinessRuleError,
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
)
from app.services.integration.ocr_fields import is_masked
from app.services.integration.ocr_validators import clean_date

log = logging.getLogger("app.vehicle_intake")

LOW_CONFIDENCE = 0.80
CHASSIS_LENGTH = 17  # VIN length on vehicles made since 2001
IDENTIFIERS = ("chassis_number", "engine_number")
# OCR keys used, in the order shown to people.
FIELDS = (
    "registration_number",
    "owner_name",
    "chassis_number",
    "engine_number",
    "vehicle_class",
    "fuel_type",
    "registration_date",
)
# Free text, with its column's length.
TEXT_LIMITS = {
    "owner_name": 200,
    "vehicle_class": 100,
    "fuel_type": 50,
    "registering_authority": 150,
    "emission_norm": 50,
    "vehicle_status": 50,
}
DATE_FIELDS = ("registration_date",)
BOOL_FIELDS = ("hypothecated",)
# Screenshot keys -> expiry types.
EXPIRY_FIELDS = {
    "fitness_valid_until": "fitness",
    "tax_valid_until": "tax",
    "insurance_valid_until": "insurance",
    "pucc_valid_until": "pucc",
    "permit_valid_until": "permit",
    "national_permit_valid_until": "national_permit",
}
SCREENSHOT_FIELDS = (
    "registration_number",
    "registering_authority",
    "vehicle_class",
    "fuel_type",
    "emission_norm",
    "hypothecated",
    "vehicle_status",
    "registration_date",
    *EXPIRY_FIELDS,
)
RC = IntakeKind.REGISTRATION_CERTIFICATE.value
SCREENSHOT = IntakeKind.VEHICLE_STATUS_SCREENSHOT.value
# Readings that only propose (nothing applied without a person), with the
# fields each offers.
PROPOSAL_FIELDS: dict[str, tuple[str, ...]] = {
    SCREENSHOT: SCREENSHOT_FIELDS,
    IntakeKind.INSURANCE.value: ("registration_number", "insurance_valid_until"),
    IntakeKind.PUC.value: ("registration_number", "pucc_valid_until"),
    IntakeKind.PERMIT.value: (
        "registration_number",
        "permit_valid_until",
        "national_permit_valid_until",
    ),
    IntakeKind.FITNESS.value: ("registration_number", "fitness_valid_until"),
    IntakeKind.TAX_RECEIPT.value: ("registration_number", "tax_valid_until"),
}
# Vehicle roles with a validity date -> their reader's code. Only a
# catalogue type with one of these roles is such a vehicle document
# (owner decision, 14 Dec 2026): never matched by its code's name.
ROLE_READER_CODES = {
    IntakeKind.INSURANCE.value: "INSURANCE_POLICY",
    IntakeKind.PUC.value: "PUC",
    IntakeKind.PERMIT.value: "PERMIT",
    IntakeKind.FITNESS.value: "FITNESS",
    IntakeKind.TAX_RECEIPT.value: "TAX",
}
# What the document's reader is asked for besides the type's own fields,
# and where the validity date is found: the readers give these documents'
# date as "valid_until" (a permit's as its own keys).
EXTRA_SPECS: dict[str, tuple[tuple[str, str], ...]] = {
    kind: (("registration_number", "Registration number"),)
    + (
        (
            ("permit_valid_until", "Permit valid until"),
            ("national_permit_valid_until", "National permit valid until"),
        )
        if kind == IntakeKind.PERMIT.value
        else (("valid_until", "Valid until"),)
    )
    for kind in ROLE_READER_CODES
}


def noun(kind: str) -> str:
    return "screenshot" if kind == SCREENSHOT else "document"


def kind_for_type(doc_type) -> str | None:
    """The vehicle reading a document of this type gets: its vehicle role
    (none without one)."""
    if doc_type is None:
        return None
    return doc_type.vehicle_role or None


def extra_specs(kind: str | None) -> tuple[tuple[str, str], ...]:
    return EXTRA_SPECS.get(kind or "", ())


def _proposal_values(kind: str, values: dict, confidences: dict):
    """The reading under the reading's own keys: a document's
    "valid_until" is its kind's validity date."""
    values, confidences = dict(values), dict(confidences)
    for field in PROPOSAL_FIELDS[kind]:
        if (
            field in EXPIRY_FIELDS
            and not values.get(field)
            and values.get("valid_until")
        ):
            values[field] = values["valid_until"]
            confidences[field] = confidences.get("valid_until")
    return values, confidences


CATEGORY_WORDS = (
    (VehicleCategory.TWO_WHEELER, ("CYCLE", "SCOOTER", "MOPED", "2W", "TWO WHEELER")),
    (
        VehicleCategory.COMMERCIAL,
        (
            "GOODS",
            "TRANSPORT",
            "TAXI",
            "CAB",
            "BUS",
            "TRUCK",
            "LGV",
            "MGV",
            "HGV",
            "3W",
        ),
    ),
    (
        VehicleCategory.PRIVATE_FOUR_WHEELER,
        ("MOTOR CAR", "LMV", "CAR", "JEEP", "SUV", "4W"),
    ),
)


def category_from_class(text: str | None) -> VehicleCategory | None:
    """The RC's 'vehicle class' (e.g. 'M-CYCLE/SCOOTER', 'MOTOR CAR (LMV)')."""
    if not text:
        return None
    upper = text.upper()
    for category, words in CATEGORY_WORDS:
        if any(word in upper for word in words):
            return category
    return VehicleCategory.OTHER


def _clean(key: str, value: str) -> str:
    """A value as stored in the reading (always text): dates ISO,
    hypothecation "yes"/"no"."""
    if key == "registration_number":
        return clean_registration(value)
    if key in IDENTIFIERS:
        return clean_identifier(value)
    if key in DATE_FIELDS or key in EXPIRY_FIELDS:
        iso = clean_date(value)
        if iso is None:
            raise ValueError("Use a real date, e.g. 29-07-2028.")
        return iso
    if key in BOOL_FIELDS:
        word = value.strip().lower()
        if word in ("yes", "y", "true"):
            return "yes"
        if word in ("no", "n", "false"):
            return "no"
        raise ValueError("Use yes or no.")
    text = " ".join(value.split())
    limit = TEXT_LIMITS.get(key, 200)
    if not 1 <= len(text) <= limit:
        raise ValueError(f"Use 1 to {limit} characters.")
    return text


def assess(
    values: dict, confidences: dict, fields: tuple[str, ...] = FIELDS
) -> tuple[dict[str, str], list[dict]]:
    """Split OCR's reading into values safe to apply and fields for a
    person, with the reason."""
    clean: dict[str, str] = {}
    checks: list[dict] = []
    for key in fields:
        raw = values.get(key)
        if raw is None or not str(raw).strip():
            if key == "registration_number":
                checks.append({"key": key, "reason": "missing"})
            continue
        confidence = confidences.get(key)
        if confidence is None or confidence < LOW_CONFIDENCE:
            checks.append({"key": key, "reason": "low_confidence"})
            continue
        try:
            value = _clean(key, str(raw))
        except ValueError:
            checks.append({"key": key, "reason": "invalid"})
            continue
        if key == "chassis_number" and len(value) != CHASSIS_LENGTH:
            checks.append({"key": key, "reason": "unusual_length"})
            continue
        clean[key] = value
    if fields is FIELDS and "vehicle_class" in clean:
        clean["category"] = category_from_class(clean["vehicle_class"]).value
    return clean, checks


def _context(document_id: int, version: int) -> str:
    return f"vehicle_intake:{document_id}:v{version}"


def _proposal(intake: VehicleIntake) -> dict[str, str]:
    return json.loads(
        unseal(
            intake.proposal_sealed,
            _context(intake.document_id, intake.document_version),
        )
    )


def _audit(db: Session, action: str, entity_type: str, entity_id: int, user_id, **d):
    audit_service.record(
        db,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        user_id=user_id,
        details={k: v for k, v in d.items() if v is not None} or None,
    )


def _current(vehicle: Vehicle, field: str) -> str | None:
    """The vehicle's value in the reading's form (text)."""
    if field in IDENTIFIERS:
        return vehicles.identifier_value(vehicle, field.removesuffix("_number"))
    if field in EXPIRY_FIELDS:
        current = vehicle_repository.current_expiry(
            object_session(vehicle), vehicle.id, EXPIRY_FIELDS[field]
        )
        if current is None or current.valid_until is None:
            return None
        return current.valid_until.isoformat()
    value = getattr(vehicle, field)
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, date):
        return value.isoformat()
    return value


def _same(field: str, current: str | None, new: str | None) -> bool:
    """Free text is the same value whatever its spacing and case (review
    N-3); everything else (numbers, dates, yes/no) must be equal."""
    if current is None or new is None or field not in TEXT_LIMITS:
        return current == new
    return " ".join(current.split()).casefold() == " ".join(new.split()).casefold()


def _set(vehicle: Vehicle, field: str, value: str | None) -> None:
    """Vehicle columns only (dates go through ``_apply_screenshot``)."""
    if field in IDENTIFIERS:
        vehicles.set_identifier(vehicle, field.removesuffix("_number"), value)
    elif field in DATE_FIELDS:
        setattr(vehicle, field, date.fromisoformat(value) if value else None)
    elif field in BOOL_FIELDS:
        setattr(vehicle, field, None if value is None else value == "yes")
    else:
        setattr(vehicle, field, value)


def _create_vehicle(
    db: Session,
    document: Document,
    values: dict[str, str],
    owner: User | None,
    actor_id: int | None,
) -> Vehicle:
    """``owner`` follows up (an active employee); ``actor_id`` is who did it
    for the audit (None when the worker did it on its own)."""
    follow_up = (
        owner.id
        if owner is not None and owner.is_active and not job_service.is_admin(owner)
        else None
    )
    vehicle = vehicle_repository.add(
        db,
        Vehicle(
            customer_id=document.customer_id,
            registration_number=values["registration_number"],
            registration_key=normalize(values["registration_number"]),
            category=values.get("category", VehicleCategory.OTHER.value),
            owner_name=values.get("owner_name"),
            assigned_to=follow_up,
            created_by=actor_id,
        ),
    )
    for field in (*IDENTIFIERS, *RC_DETAILS):
        _set(vehicle, field, values.get(field))
    _audit(
        db,
        "vehicle_created",
        "vehicle",
        vehicle.id,
        actor_id,
        registration_number=vehicle.registration_number,
        customer_id=vehicle.customer_id,
        source="document",
        document_id=document.id,
    )
    return vehicle


def _empty(field: str, current: str | None) -> bool:
    return current is None or (
        field == "category" and current == VehicleCategory.OTHER.value
    )


# RC fields kept on the vehicle besides the name and identifiers.
RC_DETAILS = ("vehicle_class", "fuel_type", "registration_date")


def _fill(vehicle: Vehicle, values: dict[str, str]) -> tuple[list[str], list[str]]:
    """Fill empty fields; list fields whose reading differs (not applied)."""
    filled, differs = [], []
    for field in ("owner_name", *IDENTIFIERS, *RC_DETAILS, "category"):
        new = values.get(field)
        if new is None or (field == "category" and new == VehicleCategory.OTHER.value):
            continue
        current = _current(vehicle, field)
        if _empty(field, current):
            _set(vehicle, field, new)
            filled.append(field)
        elif current != new:
            differs.append(field)
    return filled, differs


def _touch(db: Session, vehicle: Vehicle, fields: list[str], actor_id, document):
    vehicle.updated_at = db.scalar(select(func.clock_timestamp()))
    _audit(
        db,
        "vehicle_updated",
        "vehicle",
        vehicle.id,
        actor_id,
        fields=sorted(fields),
        source="document",
        document_id=document.id,
    )


def _apply(
    db: Session,
    document: Document,
    intake: VehicleIntake,
    clean: dict[str, str],
    checks: list[dict],
    owner: User | None,
) -> None:
    registration = clean.get("registration_number")
    if registration is None:
        intake.status = IntakeStatus.NEEDS_CHECK.value
        return
    vehicle = db.scalar(
        select(Vehicle)
        .where(Vehicle.registration_key == normalize(registration))
        .with_for_update()
    )
    if vehicle is None:
        vehicle = _create_vehicle(db, document, clean, owner, None)
        intake.status = (
            IntakeStatus.NEEDS_CHECK if checks else IntakeStatus.APPLIED
        ).value
    elif vehicle.customer_id != document.customer_id:
        intake.status = IntakeStatus.CONFLICT.value
    else:
        filled, differs = _fill(vehicle, clean)
        if filled:
            _touch(db, vehicle, filled, None, document)
        intake.pending_changes = sorted(differs)
        if checks or differs:
            intake.status = IntakeStatus.NEEDS_CHECK.value
        else:
            intake.status = (
                IntakeStatus.APPLIED if filled else IntakeStatus.NO_CHANGES
            ).value
    intake.vehicle_id = vehicle.id


def process(
    db: Session,
    document: Document,
    version: int,
    values: dict,
    confidences: dict,
    uploaded_by: int | None,
    kind: str = RC,
) -> VehicleIntake:
    """Run from the OCR task (inside its transaction). Idempotent.

    ``kind``: the document type's vehicle role. A vehicle status screenshot
    only proposes (``_process_screenshot``).

    Never fails the OCR task: the vehicle work runs in a savepoint. A clash
    with a vehicle created at the same moment (same registration) is
    retried once as an existing vehicle; any other error leaves the reading
    for a person, and the OCR result is kept either way.
    """
    existing = db.scalar(
        select(VehicleIntake).where(
            VehicleIntake.document_id == document.id,
            VehicleIntake.document_version == version,
        )
    )
    if existing is not None:
        return existing
    if kind in PROPOSAL_FIELDS:
        return _process_screenshot(
            db, document, version, values, confidences, uploaded_by, kind
        )
    clean, checks = assess(values, confidences)
    proposal = {
        "read": {k: " ".join(str(values[k]).split()) for k in FIELDS if values.get(k)},
        "clean": clean,
    }
    owner = db.get(User, uploaded_by) if uploaded_by else None
    intake = VehicleIntake(
        document_id=document.id,
        document_version=version,
        check_fields=checks,
        pending_changes=[],
        proposal_sealed=seal(
            json.dumps(proposal).encode(), _context(document.id, version)
        ),
    )
    for attempt in range(2):
        try:
            with db.begin_nested():
                _apply(db, document, intake, clean, checks, owner)
            break
        except IntegrityError:
            intake.vehicle_id, intake.pending_changes = None, []
            if attempt == 0:
                continue  # the other vehicle is visible now: take that path
            intake.status = IntakeStatus.NEEDS_CHECK.value
        except Exception as exc:  # noqa: BLE001 - keep the OCR result
            log.error(
                "Vehicle intake failed (%s); left for a person.", type(exc).__name__
            )
            intake.vehicle_id, intake.pending_changes = None, []
            intake.status = IntakeStatus.NEEDS_CHECK.value
            break
    return _save(db, document, version, intake)


def renew(
    db: Session,
    document: Document,
    version: int,
    values: dict,
    confidences: dict,
    uploaded_by: int | None,
    kind: str,
) -> VehicleIntake | None:
    """The document was read again with better rules: what still waits for a
    person shows the new values. Nothing is created or changed by this: a
    reading that already filled a vehicle, or that a person finished, stays
    as it is, and an RC's number is left for a person to confirm."""
    intake = db.scalar(
        select(VehicleIntake)
        .where(
            VehicleIntake.document_id == document.id,
            VehicleIntake.document_version == version,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if intake is None or intake.kind != kind or intake.resolved_at is not None:
        return None
    if kind in PROPOSAL_FIELDS:
        db.delete(intake)
        db.flush()
        intake = _process_screenshot(
            db, document, version, values, confidences, uploaded_by, kind
        )
        if intake.status != IntakeStatus.MISMATCH:
            notification_service.vehicle_reading_matched(db, document.id)
        return intake
    if intake.status != IntakeStatus.NEEDS_CHECK or intake.vehicle_id is not None:
        return None
    clean, checks = assess(values, confidences)
    if clean.pop("registration_number", None) is not None:
        checks.insert(0, {"key": "registration_number", "reason": "low_confidence"})
    proposal = {
        "read": {k: " ".join(str(values[k]).split()) for k in FIELDS if values.get(k)},
        "clean": clean,
    }
    intake.check_fields = checks
    intake.proposal_sealed = seal(
        json.dumps(proposal).encode(), _context(document.id, version)
    )
    return _save(db, document, version, intake)


def _save(
    db: Session, document: Document, version: int, intake: VehicleIntake
) -> VehicleIntake:
    db.add(intake)
    db.flush()
    _audit(
        db,
        "vehicle_intake",
        "document",
        document.id,
        None,
        version=version,
        kind=None if intake.kind == RC else intake.kind,
        status=intake.status,
        vehicle_id=intake.vehicle_id,
        check_fields=[c["key"] for c in intake.check_fields] or None,
        pending_changes=intake.pending_changes or None,
    )
    return intake


# ---------- vehicle status screenshot ----------


def _job_vehicle_ids(db: Session, document: Document) -> list[int]:
    return sorted(
        set(
            db.scalars(
                select(Job.vehicle_id)
                .join(JobDocument, JobDocument.job_id == Job.id)
                .where(
                    JobDocument.document_id == document.id,
                    Job.vehicle_id.is_not(None),
                )
            )
        )
    )


def _screenshot_vehicle(
    db: Session, document: Document, registration: str, lock: bool = False
) -> Vehicle | None:
    """The vehicle a screenshot may change: one of the document's jobs'
    vehicles, or (when its jobs name none) one of the customer's vehicles,
    whose registration is the screenshot's number."""
    stmt = select(Vehicle).where(
        Vehicle.registration_key == normalize(registration),
        Vehicle.customer_id == document.customer_id,
    )
    job_vehicles = _job_vehicle_ids(db, document)
    if job_vehicles:
        stmt = stmt.where(Vehicle.id.in_(job_vehicles))
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    return db.scalar(stmt)


def _offered(
    vehicle: Vehicle, clean: dict[str, str], fields: tuple[str, ...]
) -> list[str]:
    """Fields whose reading differs from the vehicle (empty ones too), in
    the order shown."""
    return [
        field
        for field in fields
        if field != "registration_number"
        and field in clean
        and not _same(field, _current(vehicle, field), clean[field])
    ]


def _match(intake: VehicleIntake, vehicle: Vehicle, stored: dict) -> None:
    """Compare the reading with its vehicle: what differs is offered; a
    doubtful free-text reading that equals the vehicle's value is no longer
    a question (review N-3)."""
    read = stored["read"]
    intake.vehicle_id = vehicle.id
    intake.check_fields = [
        c
        for c in intake.check_fields
        if not (
            c["key"] in TEXT_LIMITS
            and read.get(c["key"])
            and _same(c["key"], _current(vehicle, c["key"]), read[c["key"]])
        )
    ]
    intake.pending_changes = _offered(
        vehicle, stored["clean"], PROPOSAL_FIELDS[intake.kind]
    )
    intake.status = (
        IntakeStatus.NEEDS_CHECK
        if intake.pending_changes or intake.check_fields
        else IntakeStatus.NO_CHANGES
    ).value


def _process_screenshot(
    db: Session,
    document: Document,
    version: int,
    values: dict,
    confidences: dict,
    uploaded_by: int | None,
    kind: str = SCREENSHOT,
) -> VehicleIntake:
    """Propose only: nothing is applied without a person. The owner name is
    not among the fields, so it is never read into the proposal. Other
    vehicle documents (``kind``) propose their validity date the same way."""
    fields = PROPOSAL_FIELDS[kind]
    values, confidences = _proposal_values(kind, values, confidences)
    clean, checks = assess(values, confidences, fields)
    proposal = {
        "read": {k: " ".join(str(values[k]).split()) for k in fields if values.get(k)},
        "clean": clean,
    }
    intake = VehicleIntake(
        document_id=document.id,
        document_version=version,
        kind=kind,
        check_fields=checks,
        pending_changes=[],
        proposal_sealed=seal(
            json.dumps(proposal).encode(), _context(document.id, version)
        ),
        status=IntakeStatus.NEEDS_CHECK.value,
    )
    registration = clean.get("registration_number")
    if registration is None:
        # The number waits for a person; what was read confidently is
        # offered meanwhile (compared with the vehicle once it is known).
        intake.pending_changes = [
            f for f in fields if f in clean and f != "registration_number"
        ]
    else:
        vehicle = _screenshot_vehicle(db, document, registration)
        if vehicle is None:
            intake.status = IntakeStatus.MISMATCH.value
        else:
            _match(intake, vehicle, proposal)
    intake = _save(db, document, version, intake)
    if intake.status == IntakeStatus.MISMATCH:
        notification_service.vehicle_reading_mismatch(
            db,
            document,
            version,
            uploaded_by,
            _mismatch(db, document, registration, kind),
            noun=noun(kind).capitalize(),
        )
    return intake


def _mismatch(
    db: Session, document: Document, registration: str | None, kind: str = SCREENSHOT
) -> str:
    """Why nothing can be applied (review S-1): no vehicle with this number
    yet (it may still come, e.g. from its RC), or the number belongs to a
    different vehicle than the one for this work. Nothing about another
    customer's vehicle is told."""
    shown = registration or "unknown"
    taken = registration is not None and db.scalar(
        select(
            select(Vehicle.id)
            .where(Vehicle.registration_key == normalize(registration))
            .exists()
        )
    )
    what = noun(kind)
    if taken or _job_vehicle_ids(db, document):
        return (
            f"The vehicle number on this {what} ({shown}) belongs to a "
            "different vehicle, not this customer's vehicle for this work. "
            f"Nothing was applied; upload the {what} of the right vehicle."
        )
    return (
        f"No vehicle with the number on this {what} ({shown}) has been "
        "added for this customer yet. Nothing was applied. Add the vehicle "
        "(for example by uploading its RC); this reading is matched to it "
        "when it is next opened."
    )


def _only_cancelled(db: Session, document: Document) -> bool:
    statuses = list(
        db.scalars(
            select(Job.status)
            .join(JobDocument, JobDocument.job_id == Job.id)
            .where(JobDocument.document_id == document.id)
        )
    )
    return bool(statuses) and all(s == JobStatus.CANCELLED.value for s in statuses)


def _rematch(
    db: Session, document: Document, intake: VehicleIntake, actor_id: int | None
) -> Vehicle | None:
    """A ``mismatch`` screenshot whose vehicle now exists (e.g. its RC was
    read later) is matched to it (review S-1). The number must still be the
    vehicle's number: nothing is overridden. The caller holds the lock on
    the reading and commits."""
    if intake.kind not in PROPOSAL_FIELDS or intake.status != IntakeStatus.MISMATCH:
        return None
    stored = _proposal(intake)
    registration = stored["clean"].get("registration_number")
    if registration is None:
        return None
    vehicle = _screenshot_vehicle(db, document, registration)
    if vehicle is None:
        return None
    _match(intake, vehicle, stored)
    notification_service.vehicle_reading_matched(db, document.id)
    _audit(
        db,
        "vehicle_intake_rematched",
        "document",
        document.id,
        actor_id,
        version=intake.document_version,
        status=intake.status,
        vehicle_id=vehicle.id,
    )
    return vehicle


# ---------- the person's side ----------


def _latest(db: Session, document: Document, lock: bool = False) -> VehicleIntake:
    stmt = select(VehicleIntake).where(
        VehicleIntake.document_id == document.id,
        VehicleIntake.document_version == document.current_version,
    )
    intake = db.scalar(stmt.with_for_update() if lock else stmt)
    if intake is None:
        raise NotFoundError("No vehicle reading for this document version.")
    return intake


def _sees_vehicle(db: Session, vehicle: Vehicle | None, viewer: User) -> bool:
    if vehicle is None:
        return False
    return job_service.is_admin(viewer) or vehicle_repository.is_visible(
        db, vehicle.id, viewer.id
    )


def _shown(field: str, value: str | None, reveal: bool = True) -> str | None:
    """Values are shown in full (owner decision, 12 Dec 2026: nothing is
    masked); ``reveal`` is kept for older callers and changes nothing."""
    return value


def _read(
    db: Session,
    intake: VehicleIntake,
    vehicle: Vehicle | None,
    viewer: User,
    reveal: bool,
) -> IntakeRead:
    stored = _proposal(intake)
    proposal = stored["read"]
    # A screenshot proposes its cleaned values (dates as YYYY-MM-DD).
    proposed = stored["clean"] if intake.kind in PROPOSAL_FIELDS else proposal
    # Another customer's vehicle (a conflict), or one the viewer may not
    # see, is never described to them.
    visible = vehicle if _sees_vehicle(db, vehicle, viewer) else None
    resolver = db.get(User, intake.resolved_by) if intake.resolved_by else None
    return IntakeRead(
        document_id=intake.document_id,
        document_version=intake.document_version,
        kind=intake.kind,
        status=intake.status,
        message=_mismatch(
            db,
            db.get(Document, intake.document_id),
            stored["clean"].get("registration_number")
            or proposal.get("registration_number"),
            intake.kind,
        )
        if intake.status == IntakeStatus.MISMATCH
        else None,
        vehicle=IntakeVehicleRef(
            id=visible.id,
            registration_number=visible.registration_number,
            customer_id=visible.customer_id,
        )
        if visible is not None
        else None,
        check_fields=[
            IntakeCheckField(
                key=c["key"],
                reason=c["reason"],
                read_value=_shown(c["key"], proposal.get(c["key"]), reveal),
            )
            for c in intake.check_fields
        ],
        pending_changes=[
            IntakePendingChange(
                key=field,
                current=_shown(field, _current(visible, field), reveal)
                if visible is not None
                else None,
                proposed=_shown(field, proposed.get(field), reveal),
            )
            for field in intake.pending_changes
        ],
        # Kept for older clients; never masked any more.
        values_masked=False,
        created_at=intake.created_at,
        resolved_by=AssigneeRef.model_validate(resolver) if resolver else None,
        resolved_at=intake.resolved_at,
    )


def get_intake(
    db: Session, document_id: int, viewer: User, reveal: bool = False
) -> IntakeRead:
    document = document_service.get_accessible(db, document_id, viewer)
    intake = _latest(db, document)
    if (
        intake.kind in PROPOSAL_FIELDS
        and intake.status == IntakeStatus.MISMATCH
        and document.archived_at is None
        and document.status != "rejected"
        and not _only_cancelled(db, document)
    ):
        # Its vehicle may exist by now (review S-1).
        intake = _latest(db, document, lock=True)
        if _rematch(db, document, intake, viewer.id) is not None:
            db.commit()
    vehicle = db.get(Vehicle, intake.vehicle_id) if intake.vehicle_id else None
    # ``reveal`` is kept for older clients: values are always shown in full
    # (owner decision, 12 Dec 2026), so it needs no right and no audit entry.
    return _read(db, intake, vehicle, viewer, reveal)


CONFLICT = (
    "This registration belongs to another customer's vehicle. An admin can "
    "move the vehicle to this customer first."
)


def _confirmed(data: IntakeResolve, allowed: set[str]) -> dict[str, str]:
    """The person's values: only for fields that wait for them; a null
    leaves a field as it is."""
    unknown = sorted(str(k) for k in data.values if str(k) not in allowed)
    if unknown:
        raise BusinessRuleError(
            f"These fields do not wait for a person: {', '.join(unknown)}."
        )
    given: dict[str, str] = {}
    for key, value in data.values.items():
        if value is None:
            continue
        try:
            given[str(key)] = _clean(str(key), value)
        except ValueError as exc:
            raise BusinessRuleError(f"{key}: {exc}") from None
    return given


def resolve(
    db: Session, document_id: int, data: IntakeResolve, actor: User
) -> IntakeRead:
    """A person finishes a reading: values for the doubtful fields only,
    and accept (or not) readings that differ from the vehicle. Nothing that
    is already on the vehicle changes without ``accept_changes``."""
    # A write like verifying or rejecting (review 7.2 F2): lock the
    # document's jobs, refuse closed jobs for employees, and require review
    # rights or being the person who uploaded it.
    document, jobs = document_service.lock_for_write(db, document_id, actor)
    if document.uploaded_by != actor.id:
        document_service.ensure_can_review(db, document, actor)
    document_service.ensure_not_only_cancelled(jobs)
    document_service.ensure_open_for_check(db, document, jobs, actor, "change")
    if document.archived_at is not None:
        raise BusinessRuleError("The document is archived.")
    if document.status == "rejected":
        # Review 6.3 M3: a rejected RC is not a source of vehicle details.
        raise BusinessRuleError("The document was rejected.")
    intake = _latest(db, document, lock=True)
    document_service.ensure_version(document, data.document_version)
    if intake.kind in PROPOSAL_FIELDS:
        if _rematch(db, document, intake, actor.id) is not None:
            # Matched only now: the person has not seen what it offers.
            db.commit()
            raise ConflictError(
                "This reading now matches the customer's vehicle. Open it "
                "again and check what it offers."
            )
        return _resolve_screenshot(db, document, intake, data, actor)
    if intake.status not in (IntakeStatus.NEEDS_CHECK, IntakeStatus.CONFLICT):
        raise BusinessRuleError("Nothing in this reading waits for a person.")

    allowed = {c["key"] for c in intake.check_fields}
    if intake.vehicle_id is None:
        allowed.add("registration_number")
    given = _confirmed(data, allowed)
    accepted = _accepted(data, intake)
    _require_values(data, intake, given)
    clean: dict[str, str] = dict(_proposal(intake)["clean"])  # confident reads

    vehicle = (
        vehicle_repository.lock(db, intake.vehicle_id) if intake.vehicle_id else None
    )
    if vehicle is not None and not _sees_vehicle(db, vehicle, actor):
        raise ConflictError(CONFLICT)  # someone else's vehicle, or out of reach
    created = False
    if vehicle is None:
        registration = given.get("registration_number") or clean.get(
            "registration_number"
        )
        if not registration:
            raise BusinessRuleError("Confirm the registration number first.")
        vehicle = db.scalar(
            select(Vehicle)
            .where(Vehicle.registration_key == normalize(registration))
            .with_for_update()
        )
        if vehicle is None:
            values = {**clean, **given, "registration_number": registration}
            if "category" not in values and values.get("vehicle_class"):
                values["category"] = category_from_class(values["vehicle_class"]).value
            vehicle = _create_vehicle(db, document, values, actor, actor.id)
            created = True
        elif vehicle.customer_id != document.customer_id or not _sees_vehicle(
            db, vehicle, actor
        ):
            raise ConflictError(CONFLICT)  # nothing is linked or saved
    if vehicle.customer_id != document.customer_id:
        raise ConflictError(CONFLICT)

    if not created:
        given.pop("registration_number", None)
        changes: dict[str, str] = {}
        # Confident readings held back only because the registration
        # needed a person: fill what is empty.
        for field, value in clean.items():
            if field in ("registration_number", "category") or field in given:
                continue
            if _empty(field, _current(vehicle, field)):
                changes[field] = value
        for field, value in given.items():
            current = _current(vehicle, field)
            if (
                not _empty(field, current)
                and current != value
                and field not in accepted
            ):
                raise BusinessRuleError(
                    f"{field} already has a value on the vehicle; send "
                    "accept_changes (or the field in accept_fields) to replace it."
                )
            changes[field] = value
        for field in intake.pending_changes:
            value = clean.get(field)
            if field in accepted and value is not None and field not in given:
                changes[field] = value
        category = clean.get("category")
        if category is None and given.get("vehicle_class"):
            category = category_from_class(given["vehicle_class"]).value
        if (
            category
            and category != VehicleCategory.OTHER.value
            and (
                _empty("category", vehicle.category)
                or ("category" in intake.pending_changes and "category" in accepted)
            )
        ):
            changes["category"] = category
        if any(f in IDENTIFIERS for f in changes) and not vehicles.can_reveal(
            vehicle, actor
        ):
            raise PermissionDeniedError(
                "Only an admin or the employee responsible for this vehicle can "
                "change its chassis and engine numbers."
            )
        changed = [f for f, v in changes.items() if _current(vehicle, f) != v]
        for field in changed:
            _set(vehicle, field, changes[field])
        if changed:
            _touch(db, vehicle, changed, actor.id, document)
    intake.vehicle_id = vehicle.id
    intake.status = IntakeStatus.RESOLVED.value
    intake.resolved_by = actor.id
    intake.resolved_at = db.scalar(select(func.clock_timestamp()))
    _audit(
        db,
        "vehicle_intake_resolved",
        "document",
        document.id,
        actor.id,
        vehicle_id=vehicle.id,
        accepted_changes=data.accept_changes,
        fields=sorted(given) or None,
    )
    db.commit()
    return _read(db, intake, vehicle, actor, reveal=False)


def _accepted(data: IntakeResolve, intake: VehicleIntake) -> set[str]:
    """Fields whose reading may replace a value on the vehicle: every
    pending change with ``accept_changes``, else the ones listed in
    ``accept_fields`` (pending changes or fields that waited for a value)."""
    waiting = set(intake.pending_changes) | {c["key"] for c in intake.check_fields}
    listed = {str(f) for f in data.accept_fields}
    unknown = sorted(listed - waiting)
    if unknown:
        raise BusinessRuleError(
            f"These fields have nothing to accept: {', '.join(unknown)}."
        )
    if data.accept_changes:
        return waiting
    return listed


def _require_values(data: IntakeResolve, intake: VehicleIntake, given: dict) -> None:
    """A doubtful field listed in ``accept_fields`` needs the person's value
    in ``values`` (review N-4): an uncertain reading is never taken with a
    click."""
    checks = {c["key"] for c in intake.check_fields}
    missing = sorted(({str(f) for f in data.accept_fields} & checks) - set(given))
    if missing:
        raise BusinessRuleError(
            "Give the value in values for these fields: " + ", ".join(missing) + "."
        )


def _resolve_screenshot(
    db: Session,
    document: Document,
    intake: VehicleIntake,
    data: IntakeResolve,
    actor: User,
) -> IntakeRead:
    """Apply what the person accepts from a screenshot, all or nothing.
    The screenshot's number must still be the vehicle's number."""
    clean: dict[str, str] = dict(_proposal(intake)["clean"])
    if intake.status == IntakeStatus.MISMATCH:
        raise BusinessRuleError(
            _mismatch(db, document, clean.get("registration_number"), intake.kind)
        )
    if intake.status != IntakeStatus.NEEDS_CHECK:
        raise BusinessRuleError("Nothing in this reading waits for a person.")
    given = _confirmed(data, {c["key"] for c in intake.check_fields})
    accepted = _accepted(data, intake)
    _require_values(data, intake, given)
    registration = given.pop("registration_number", None) or clean.get(
        "registration_number"
    )
    if not registration:
        raise BusinessRuleError(
            f"Confirm the vehicle number on the {noun(intake.kind)} first."
        )
    # Visibility before the number match (review N-7): the matched vehicle
    # must be one the person may see, and a vehicle they may not see is
    # never told apart from no vehicle at all.
    if intake.vehicle_id is not None and not _sees_vehicle(
        db, db.get(Vehicle, intake.vehicle_id), actor
    ):
        raise PermissionDeniedError("You cannot change this vehicle.")
    vehicle = _screenshot_vehicle(db, document, registration, lock=True)
    if (
        vehicle is None
        or not _sees_vehicle(db, vehicle, actor)
        or (intake.vehicle_id is not None and vehicle.id != intake.vehicle_id)
    ):
        raise BusinessRuleError(_mismatch(db, document, registration, intake.kind))

    changes: dict[str, str] = {}
    for field in intake.pending_changes:
        if field in accepted and field not in given and field in clean:
            changes[field] = clean[field]
    for field, value in given.items():
        current = _current(vehicle, field)
        if (
            current is not None
            and not _same(field, current, value)
            and field not in accepted
        ):
            raise BusinessRuleError(
                f"{field} already has a value on the vehicle; send "
                "accept_changes (or the field in accept_fields) to replace it."
            )
        changes[field] = value
    changed = [f for f, v in changes.items() if not _same(f, _current(vehicle, f), v)]
    details = [f for f in changed if f not in EXPIRY_FIELDS]
    for field in details:
        _set(vehicle, field, changes[field])
    if details:
        _touch(db, vehicle, details, actor.id, document)
    for field in changed:
        if field in EXPIRY_FIELDS:
            # Exactly like a date typed by hand: history, reminders, audit.
            vehicles.record_expiry(
                db,
                vehicle,
                EXPIRY_FIELDS[field],
                date.fromisoformat(changes[field]),
                source="document",
                document_id=document.id,
                actor_id=actor.id,
            )
    intake.vehicle_id = vehicle.id
    intake.status = IntakeStatus.RESOLVED.value
    intake.resolved_by = actor.id
    intake.resolved_at = db.scalar(select(func.clock_timestamp()))
    notification_service.vehicle_reading_matched(db, document.id)
    _audit(
        db,
        "vehicle_intake_resolved",
        "document",
        document.id,
        actor.id,
        vehicle_id=vehicle.id,
        kind=intake.kind,
        accepted_changes=data.accept_changes,
        fields=sorted(changed) or None,
    )
    db.commit()
    return _read(db, intake, vehicle, actor, reveal=False)


# ---------- a vehicle added from a document read ----------


def fill_from_check(
    db: Session, document: Document, confirmed: dict[str, str | None], actor: User
) -> list[str]:
    """A person checked an RC that already has its vehicle (the vehicle was
    added from it, or its reading was finished): a chassis or engine number
    they confirmed fills an empty one on that vehicle. A number already on
    the vehicle is never replaced, and nothing is filled when the RC's
    number is not the vehicle's or the person may not change these numbers.
    Returns the fields filled. The caller commits."""
    intake = db.scalar(
        select(VehicleIntake).where(
            VehicleIntake.document_id == document.id,
            VehicleIntake.document_version == document.current_version,
            VehicleIntake.kind == RC,
            VehicleIntake.status.in_(
                (IntakeStatus.RESOLVED.value, IntakeStatus.APPLIED.value)
            ),
        )
    )
    if intake is None or intake.vehicle_id is None:
        return []
    vehicle = db.scalar(
        select(Vehicle)
        .where(Vehicle.id == intake.vehicle_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    number = confirmed.get("registration_number")
    if (
        vehicle is None
        or vehicle.customer_id != document.customer_id
        or not number
        or normalize(number) != vehicle.registration_key
        or not vehicles.can_reveal(vehicle, actor)
    ):
        return []
    filled = []
    for field in IDENTIFIERS:
        value = confirmed.get(field)
        if not value or not _empty(field, _current(vehicle, field)):
            continue
        try:
            value = clean_identifier(value)
        except ValueError:
            continue  # not a usable number: it stays on the document only
        if is_masked(field, value) or not any(c.isdigit() for c in value):
            continue
        _set(vehicle, field, value)
        filled.append(field)
    if filled:
        _touch(db, vehicle, filled, actor.id, document)
    return filled


def record_from_form(
    db: Session,
    document: Document,
    kind: str,
    values: dict,
    vehicle: Vehicle,
    actor: User,
) -> VehicleIntake:
    """A vehicle document read before the vehicle existed (POST /vehicles
    with ``document_read_id``): the person filled the form from it, so its
    reading is recorded as finished (``resolved``) and links the document
    to the vehicle. Nothing is applied here: the vehicle has exactly what
    the person sent. The caller commits."""
    fields = PROPOSAL_FIELDS.get(kind, FIELDS)
    if kind in PROPOSAL_FIELDS:
        values, _ = _proposal_values(kind, values, {})
    proposal = {
        "read": {k: " ".join(str(values[k]).split()) for k in fields if values.get(k)},
        "clean": {},
    }
    intake = VehicleIntake(
        document_id=document.id,
        document_version=document.current_version,
        kind=kind,
        vehicle_id=vehicle.id,
        status=IntakeStatus.RESOLVED.value,
        check_fields=[],
        pending_changes=[],
        proposal_sealed=seal(
            json.dumps(proposal).encode(),
            _context(document.id, document.current_version),
        ),
        resolved_by=actor.id,
        resolved_at=db.scalar(select(func.clock_timestamp())),
    )
    db.add(intake)
    db.flush()
    _audit(
        db,
        "vehicle_intake_resolved",
        "document",
        document.id,
        actor.id,
        vehicle_id=vehicle.id,
        kind=kind,
        source="document_read",
    )
    return intake
