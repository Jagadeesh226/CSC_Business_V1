"""Reading an Aadhaar or PAN before the customer exists (client Phase 2).

Flow: the employee uploads the card (POST /document-reads); it is checked
and stored exactly like any document (same types, size and page limits,
encrypted private storage) and read in the background by the normal OCR
engine and field readers (Aadhaar Secure QR included). The form is filled
from GET /document-reads/{id}; the person checks and corrects the values.
Creating the customer with ``document_read_id`` turns the file into that
customer's document of the chosen type, in the same transaction, with the
OCR result attached (OCR is not run again) and the usual needs-checking
flow; the read is then used up. Only the values the person sent are saved
on the customer: nothing is copied from the reading automatically.

Access: only the uploader, or an admin, sees or uses a read (404 for
anyone else, audited when the read exists). Unused reads, and their
files, are deleted after 24 hours by worker maintenance.

Any document (client request, 14 Dec 2026): ``auto`` (the default)
recognises the document from its text (``integration.document_kind``) and
reads the customer form from it with that document's reader, or the
generic one; ``vehicle`` does the same for a vehicle document and the
add-vehicle form (``POST /vehicles`` with ``document_read_id``). Until
recognised, the read's catalogue type is the 'Other document' type; once
recognised, the catalogue's type for that kind when there is one. The
legacy ``aadhaar`` and ``pan`` reads work exactly as before. A read is
used by the form it was uploaded for only (customer or vehicle).

An electricity bill (owner, 27 Dec 2026): ``electricity_bill`` reads only
the contract account number, to look the bill up. The photo is never kept:
like any unused read it is deleted within a day.

A vehicle's papers on the customer form (owner, 25 Dec 2026: "some people
might come with rc or any vehicle related documents"): they are recognised
there too, and give the owner's name and address. The document is filed
under its own type and gets the same vehicle reading as when uploaded on
the customer's page, so an RC's vehicle is added to the new customer.

Why a separate table (not a customer-less ``documents`` row): documents
always belong to a customer, and every document rule (access, review
queues, checklists, archive) relies on it. A read is a short-lived draft
owned by one person; only when the customer is created does it become a
real document.
"""

import json
import logging
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.storage import get_storage, seal, unseal
from app.models import (
    BackgroundTask,
    Customer,
    Document,
    DocumentRead,
    DocumentType,
    DocumentVersion,
    OcrResult,
    User,
    Vehicle,
)
from app.schemas.document import DocumentStatus
from app.schemas.document_read import (
    BillReadFields,
    DocumentReadCreated,
    DocumentReadResult,
    DocumentReadStatus,
    DocumentReadType,
    ReadField,
    ReadFields,
    VehicleReadFields,
)
from app.services import (
    audit_service,
    customer_photo_service,
    job_service,
    task_queue,
)
from app.services.errors import BusinessRuleError, ConflictError, NotFoundError
from app.services.file_validation import CheckedFile
from app.services.integration import document_kind, ocr_validators
from app.services.integration import ocr as ocr_provider
from app.services.integration.ocr_fields import (
    canonical_type,
    is_masked,
    normalize_gender,
)

TASK_TYPE = "document_read_ocr"
KEEP_HOURS = 24
NOT_FOUND = "Document read not found."
ALREADY_USED = "This document read was already used for a customer."
ALREADY_USED_VEHICLE = "This document read was already used for a vehicle."


def already_used(read: DocumentRead) -> str:
    """The 409 message, naming what the read was used for."""
    return ALREADY_USED_VEHICLE if read.vehicle_id is not None else ALREADY_USED


NO_OCR = "OCR is not set up; fill in the form by hand."
# The values the new-customer form needs, per card, with a label for the
# document's review screen when the document type does not list them.
FORM_FIELDS = {
    DocumentReadType.AADHAAR: (
        ("name", "Name"),
        ("address", "Address"),
        ("date_of_birth", "Date of birth"),
        ("gender", "Gender"),
    ),
    DocumentReadType.PAN: (
        ("name", "Name"),
        ("date_of_birth", "Date of birth"),
    ),
}
CODES = {DocumentReadType.AADHAAR: "AADHAAR", DocumentReadType.PAN: "PAN"}
LEGACY = (DocumentReadType.AADHAAR.value, DocumentReadType.PAN.value)
WRONG_FORM = {
    document_kind.PERSON: (
        "This document read is of a vehicle document; use it when adding the vehicle."
    ),
    document_kind.VEHICLE: (
        "This document read is not of a vehicle document; read it with "
        "document_type 'vehicle' to add a vehicle."
    ),
}
BILL_READ = "This document read is only for looking up an electricity bill."
OTHER_CODE = "OTHER_DOCUMENT"
# Read types -> the kind's canonical type code (None: to be recognised).
KIND_CODES: dict[DocumentReadType, str] = {
    DocumentReadType.AADHAAR: "AADHAAR",
    DocumentReadType.PAN: "PAN",
    DocumentReadType.DRIVING_LICENCE: "DRIVING_LICENCE",
    DocumentReadType.OTHER: document_kind.OTHER,
    DocumentReadType.RC: "RC",
    DocumentReadType.INSURANCE: "INSURANCE_POLICY",
    DocumentReadType.PUC: "PUC",
    DocumentReadType.PERMIT: "PERMIT",
    DocumentReadType.FITNESS: "FITNESS",
    DocumentReadType.TAX_RECEIPT: "TAX",
    DocumentReadType.VEHICLE_STATUS_SCREENSHOT: document_kind.SCREENSHOT,
    DocumentReadType.ELECTRICITY_BILL: document_kind.ELECTRICITY_BILL,
}
CODE_KINDS = {code: kind for kind, code in KIND_CODES.items()}
VEHICLE_TYPES = (
    DocumentReadType.VEHICLE,
    DocumentReadType.RC,
    DocumentReadType.INSURANCE,
    DocumentReadType.PUC,
    DocumentReadType.PERMIT,
    DocumentReadType.FITNESS,
    DocumentReadType.TAX_RECEIPT,
    DocumentReadType.VEHICLE_STATUS_SCREENSHOT,
)
log = logging.getLogger(__name__)


def mode_of(read_type: str) -> str:
    """'person' (the customer form), 'vehicle' (the add-vehicle form) or
    'bill' (the electricity bill's number)."""
    if read_type == DocumentReadType.ELECTRICITY_BILL.value:
        return document_kind.BILL
    return (
        document_kind.VEHICLE
        if DocumentReadType(read_type) in VEHICLE_TYPES
        else document_kind.PERSON
    )


def provider_code(read: DocumentRead) -> str:
    """The type code the OCR provider is given for this read."""
    if read.document_type in LEGACY:
        return CODES[DocumentReadType(read.document_type)]
    return document_kind.form_code(
        mode_of(read.document_type),
        KIND_CODES.get(DocumentReadType(read.document_type)),
    )


def detected_kind(read: DocumentRead, code: str | None) -> DocumentReadType:
    """The read type for a kind the provider recognised; none, or a kind
    the read's form does not take, is 'other'."""
    if read.document_type in LEGACY:
        return DocumentReadType(read.document_type)
    if mode_of(read.document_type) == document_kind.BILL:
        return DocumentReadType.ELECTRICITY_BILL
    kind = CODE_KINDS.get(code or "", DocumentReadType.OTHER)
    taken = (
        document_kind.VEHICLE_KINDS
        if mode_of(read.document_type) == document_kind.VEHICLE
        else (*document_kind.PERSON_KINDS, *document_kind.VEHICLE_PAPERS)
    )
    return kind if KIND_CODES.get(kind) in taken else DocumentReadType.OTHER


def idempotency_key(read_id: int) -> str:
    return f"{TASK_TYPE}:{read_id}"


def sealed_context(read_id: int) -> str:
    return f"document_read:{read_id}:extraction"


def _audit(db: Session, action: str, read_id: int, actor_id: int | None, **details):
    audit_service.record(
        db,
        action=action,
        entity_type="document_read",
        entity_id=read_id,
        user_id=actor_id,
        details={k: v for k, v in details.items() if v is not None} or None,
    )


# ---------- uploading ----------


def document_type_for(db: Session, kind: DocumentReadType) -> DocumentType:
    """The catalogue's active document type for this card (by its code, the
    same aliases the OCR readers accept, e.g. 'AADHAR_CARD')."""
    wanted = CODES[kind]
    types = db.scalars(
        select(DocumentType)
        .where(DocumentType.is_active.is_(True), DocumentType.vehicle_role.is_(None))
        .order_by(DocumentType.sort_order, DocumentType.id)
    )
    for doc_type in types:
        if canonical_type(doc_type.code) == wanted:
            return doc_type
    label = "Aadhaar" if kind == DocumentReadType.AADHAAR else "PAN"
    raise BusinessRuleError(
        f"No active {label} document type is set up in the catalogue."
    )


def catalogue_type(db: Session, code: str | None) -> DocumentType | None:
    """The active catalogue type for a recognised kind (canonical code). A
    vehicle document: only the type with that vehicle role (owner decision,
    14 Dec 2026: never by the code's name). A person's document: the first
    type without a role whose code means this kind. None when there is none
    (or for 'other')."""
    if not code or code == document_kind.OTHER:
        return None
    types = list(
        db.scalars(
            select(DocumentType)
            .where(DocumentType.is_active.is_(True))
            .order_by(DocumentType.sort_order, DocumentType.id)
        )
    )
    role = {
        "RC": "registration_certificate",
        document_kind.SCREENSHOT: "vehicle_status_screenshot",
        "INSURANCE_POLICY": "insurance",
        "PUC": "puc",
        "PERMIT": "permit",
        "FITNESS": "fitness",
        "TAX": "tax_receipt",
    }.get(code)
    if role is not None:
        for doc_type in types:
            if doc_type.vehicle_role == role:
                return doc_type
        return None
    for doc_type in types:
        if doc_type.vehicle_role is None and canonical_type(doc_type.code) == code:
            return doc_type
    return None


def other_type(db: Session) -> DocumentType:
    """The 'Other document' type (OTHER_DOCUMENT) for documents that match
    no type. Used even when the owner has made it inactive (it only hides
    it from new checklists), and made again, exactly as the migration seeds
    it, if it was deleted: reading any document never fails for want of
    it (review N-4)."""
    doc_type = db.scalar(select(DocumentType).where(DocumentType.code == OTHER_CODE))
    if doc_type is None:
        doc_type = DocumentType(
            code=OTHER_CODE,
            name="Other document",
            description=(
                "Any document that matches no other type (for example a "
                "letter, a passbook or a bill read to fill the new-customer "
                "form). Kept with the customer; not checked."
            ),
            sensitivity="normal",
            ocr_fields=[],
            needs_verification=False,
            is_active=True,
            sort_order=(
                db.scalar(select(func.coalesce(func.max(DocumentType.sort_order), 0)))
                + 1
            ),
        )
        try:
            with db.begin_nested():
                db.add(doc_type)
                db.flush()
        except IntegrityError:
            # Made at the same moment by another read: use that one.
            return db.scalar(
                select(DocumentType).where(DocumentType.code == OTHER_CODE)
            )
        audit_service.record(
            db,
            action="document_type_created",
            entity_type="document_type",
            entity_id=doc_type.id,
            user_id=None,
            details={"code": OTHER_CODE, "source": "document_read"},
        )
    return doc_type


def _spec_rows(doc_type: DocumentType | None) -> list[dict]:
    return [
        {"key": f["key"], "label": f["label"], "sensitive": bool(f.get("sensitive"))}
        for f in (doc_type.ocr_fields if doc_type else None) or []
    ]


def _form_specs(db: Session, mode: str, forced: str | None) -> list[dict]:
    """A form read asks for the form's fields and for the fields of every
    catalogue type it may turn out to be (so the document keeps the
    reading of its own fields when it is attached). A customer's document
    may be a vehicle's paper: then what its vehicle reading needs too."""
    fields = document_kind.FORM_FIELDS[mode]
    kinds = [forced] if forced else document_kind.VEHICLE_KINDS
    if mode == document_kind.PERSON and not forced:
        fields = (*fields, *document_kind.VEHICLE_FIELDS)
        kinds = (*document_kind.PERSON_KINDS, *document_kind.VEHICLE_PAPERS)
    specs = [{"key": key, "label": label, "sensitive": False} for key, label in fields]
    keys = {s["key"] for s in specs}
    for code in kinds:
        for spec in _spec_rows(catalogue_type(db, code)):
            if spec["key"] not in keys:
                keys.add(spec["key"])
                specs.append(spec)
    return specs


def _specs(doc_type: DocumentType, kind: DocumentReadType) -> list[dict]:
    """The document type's OCR fields (so the document's own review works
    as for any upload), plus the form's fields it does not list."""
    specs = [
        {"key": f["key"], "label": f["label"], "sensitive": bool(f.get("sensitive"))}
        for f in doc_type.ocr_fields or []
    ]
    keys = {s["key"] for s in specs}
    for key, label in FORM_FIELDS[kind]:
        if key not in keys:
            specs.append({"key": key, "label": label, "sensitive": False})
    return specs


def upload(
    db: Session, file: CheckedFile, kind: DocumentReadType, actor: User
) -> DocumentReadCreated:
    detected = None
    if kind.value in LEGACY:
        doc_type = document_type_for(db, kind)
        specs = _specs(doc_type, kind)
    else:
        forced = KIND_CODES.get(kind)
        doc_type = catalogue_type(db, forced) or other_type(db)
        specs = _form_specs(db, mode_of(kind), forced)
        detected = kind.value if forced else None
    configured = ocr_provider.configured()
    storage_key = get_storage().save(file.data)
    read = DocumentRead(
        document_type=kind.value,
        detected_type=detected,
        document_type_id=doc_type.id,
        uploaded_by=actor.id,
        status=DocumentReadStatus.PENDING.value
        if configured
        else DocumentReadStatus.FAILED.value,
        filename=file.filename,
        storage_key=storage_key,
        content_type=file.content_type,
        size_bytes=file.size_bytes,
        sha256=file.sha256,
        page_count=file.page_count,
        field_specs=specs,
        confidences={},
        failure_reason=None if configured else NO_OCR,
    )
    try:
        db.add(read)
        db.flush()
        if configured:
            read.task_id, _ = task_queue.enqueue(
                db,
                TASK_TYPE,
                idempotency_key(read.id),
                {"document_read_id": read.id},
                created_by=actor.id,
            )
        _audit(
            db,
            "document_read_uploaded",
            read.id,
            actor.id,
            document_type=kind.value,
            content_type=file.content_type,
            size_bytes=file.size_bytes,
        )
        db.commit()
    except Exception:
        # No orphan encrypted file without its row.
        db.rollback()
        get_storage().delete(storage_key)
        raise
    return DocumentReadCreated(id=read.id, status=DocumentReadStatus(read.status))


# ---------- reading ----------


def _expired(read: DocumentRead, now) -> bool:
    return read.created_at <= now - timedelta(hours=KEEP_HOURS)


def _visible(db: Session, read: DocumentRead | None, viewer: User) -> DocumentRead:
    """Only the uploader or an admin; anyone else gets 404 (audited)."""
    if read is None:
        raise NotFoundError(NOT_FOUND)
    if read.uploaded_by != viewer.id and not job_service.is_admin(viewer):
        db.rollback()
        _audit(db, "document_read_access_denied", read.id, viewer.id)
        db.commit()
        raise NotFoundError(NOT_FOUND)
    if _expired(read, db.scalar(select(func.now()))):
        raise NotFoundError(NOT_FOUND)
    return read


def extracted_values(read: DocumentRead) -> dict:
    if not read.extraction_sealed:
        return {}
    return json.loads(unseal(read.extraction_sealed, sealed_context(read.id)))


def _form_value(key: str, value: str | None) -> str | None:
    if value is None:
        return None
    if key == "gender":
        return normalize_gender(value)
    if (
        key == "date_of_birth"
        or key == "registration_date"
        or key.endswith("_valid_until")
    ):
        # A full date in ISO form for the date input; a partial one (e.g.
        # only the year of birth) is returned as read.
        return ocr_validators.clean_date(value) or value
    return value


def _person_keys(read: DocumentRead) -> set[str]:
    """The customer form's keys this read may fill."""
    if read.document_type in LEGACY:
        return {key for key, _ in FORM_FIELDS[DocumentReadType(read.document_type)]}
    keys = {key for key, _ in document_kind.PERSON_FIELDS}
    if read.detected_type == DocumentReadType.PAN.value:
        keys -= {"address", "gender"}  # not on a PAN card
    return keys


def _read_fields(read: DocumentRead, keys, model):
    values = extracted_values(read).get("fields", {})
    out = {}
    for key in keys:
        value = _form_value(key, values.get(key))
        if is_masked(key, value):
            value = None  # a masked value is never returned (review B-2)
        out[key] = (
            ReadField(value=value, confidence=read.confidences.get(key))
            if value
            else None
        )
    return model(**out)


def _fields(read: DocumentRead) -> ReadFields:
    if (
        read.status != DocumentReadStatus.DONE.value
        or mode_of(read.document_type) != document_kind.PERSON
    ):
        return ReadFields()
    wanted = _person_keys(read)
    keys = [k for k, _ in document_kind.PERSON_FIELDS if k in wanted]
    return _read_fields(read, keys, ReadFields)


def _vehicle_fields(read: DocumentRead) -> VehicleReadFields | None:
    if mode_of(read.document_type) != document_kind.VEHICLE:
        return None
    if read.status != DocumentReadStatus.DONE.value:
        return VehicleReadFields()
    keys = [k for k, _ in document_kind.VEHICLE_FIELDS]
    if read.detected_type == DocumentReadType.VEHICLE_STATUS_SCREENSHOT.value:
        keys.remove("owner_name")  # starred there: never returned
    return _read_fields(read, keys, VehicleReadFields)


def _bill_fields(read: DocumentRead) -> BillReadFields | None:
    if mode_of(read.document_type) != document_kind.BILL:
        return None
    if read.status != DocumentReadStatus.DONE.value:
        return BillReadFields()
    keys = [k for k, _ in document_kind.BILL_FIELDS]
    return _read_fields(read, keys, BillReadFields)


def get_read(db: Session, read_id: int, viewer: User) -> DocumentReadResult:
    read = _visible(db, db.get(DocumentRead, read_id), viewer)
    if read.status != DocumentReadStatus.PENDING.value:
        # What OCR read from an identity document: audited like document
        # access (while still pending nothing is shown, so polls are not).
        _audit(db, "document_read_viewed", read.id, viewer.id)
        db.commit()
    return DocumentReadResult(
        id=read.id,
        document_type=DocumentReadType(read.detected_type or read.document_type),
        status=DocumentReadStatus(read.status),
        document_type_id=(
            None
            if read.status == DocumentReadStatus.PENDING.value
            else read.document_type_id
        ),
        fields=_fields(read),
        vehicle_fields=_vehicle_fields(read),
        bill_fields=_bill_fields(read),
    )


# ---------- attaching to a new customer ----------


def _lock(db: Session, read_id: int) -> DocumentRead | None:
    return db.scalar(
        select(DocumentRead)
        .where(DocumentRead.id == read_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def lock_for_attach(
    db: Session, read_id: int, actor: User, mode: str = document_kind.PERSON
) -> DocumentRead:
    """Must be the caller's first write-related step: a refused attempt is
    audited after rolling the session back (review N-6).

    Lock the read for creating a customer with it: 404 if missing,
    expired or not the actor's (admins may use any), 409 if already used,
    422 if it is a read for the other form (``mode``)."""
    read = _visible(db, _lock(db, read_id), actor)
    if read.consumed_at is not None:
        raise ConflictError(already_used(read))
    if mode_of(read.document_type) != mode:
        if mode_of(read.document_type) == document_kind.BILL:
            raise BusinessRuleError(BILL_READ)
        raise BusinessRuleError(WRONG_FORM[mode])
    return read


def lock_for_vehicle(
    db: Session, read_id: int, actor: User, registration_key: str
) -> tuple[DocumentRead, Vehicle | None]:
    """Lock a vehicle read for ``POST /vehicles`` (first step, as above).

    Returns (read, None) to use it; (read, vehicle) when this read already
    made the vehicle with this registration (the same request sent twice:
    the vehicle is returned again, nothing is added); 409 when it was used
    for anything else."""
    from app.services import vehicle_service

    read = _visible(db, _lock(db, read_id), actor)
    if mode_of(read.document_type) != document_kind.VEHICLE:
        raise BusinessRuleError(WRONG_FORM[document_kind.VEHICLE])
    if read.consumed_at is None:
        return read, None
    vehicle = db.get(Vehicle, read.vehicle_id) if read.vehicle_id else None
    if vehicle is not None and vehicle.registration_key == registration_key:
        return read, vehicle_service.get_visible(db, vehicle.id, actor)
    raise ConflictError(already_used(read))


def _result_parts(
    read: DocumentRead, doc_type: DocumentType | None
) -> tuple[list[dict], dict, dict]:
    """(field specs, confidences, extraction) for the document's OCR
    result. A legacy read keeps everything; a form read keeps the
    document type's own fields, plus (customer form) the form's fields."""
    extraction = extracted_values(read)
    if read.document_type in LEGACY:
        return read.field_specs, read.confidences, extraction
    specs = _spec_rows(doc_type)
    if mode_of(read.document_type) == document_kind.PERSON:
        keys = {s["key"] for s in specs}
        wanted = _person_keys(read)
        for key, label in document_kind.PERSON_FIELDS:
            if key in wanted and key not in keys:
                specs.append({"key": key, "label": label, "sensitive": False})
    keys = [s["key"] for s in specs]
    values = extraction.get("fields", {})
    return (
        specs,
        {k: read.confidences.get(k) for k in keys},
        {
            "fields": {k: values[k] for k in keys if k in values},
            "raw_text": extraction.get("raw_text", ""),
        },
    )


def _store(
    db: Session,
    read: DocumentRead,
    customer_id: int,
    actor: User,
    read_as_type: bool = True,
) -> Document:
    """Turn the read's file into the customer's document (version 1, same
    stored file), ending exactly as a normal upload of its type would: with
    the OCR result attached when OCR finished and the type is read by OCR
    (needs_review, or uploaded for a type that needs no check); otherwise
    queued for the normal document OCR, or left 'uploaded' when no OCR is
    wanted. The caller commits."""
    from app.services import document_service
    from app.workers import ocr_handler

    document = Document(
        customer_id=customer_id,
        job_id=None,
        document_type_id=read.document_type_id,
        uploaded_by=read.uploaded_by,
        filename=read.filename,
        storage_key=read.storage_key,
        content_type=read.content_type,
        size_bytes=read.size_bytes,
        sha256=read.sha256,
        page_count=read.page_count,
        current_version=1,
        status=DocumentStatus.UPLOADED.value,
    )
    db.add(document)
    db.flush()
    db.add(
        DocumentVersion(
            document_id=document.id,
            version=1,
            storage_key=read.storage_key,
            original_filename=read.filename,
            content_type=read.content_type,
            size_bytes=read.size_bytes,
            sha256=read.sha256,
            page_count=read.page_count,
            uploaded_by=read.uploaded_by,
        )
    )
    if (
        read_as_type
        and read.status == DocumentReadStatus.DONE.value
        and ocr_handler.wants_ocr(db, document)
    ):
        specs, confidences, extraction = _result_parts(
            read, db.get(DocumentType, read.document_type_id)
        )
        db.add(
            OcrResult(
                document_id=document.id,
                document_version=1,
                # No task: the read's task is not this document's (like a
                # result written by a person). Keeps tasks free to clean up.
                task_id=None,
                status="completed",
                provider=read.provider or "unknown",
                provider_version=read.provider_version or "unknown",
                field_specs=specs,
                confidences=confidences,
                extraction_sealed=seal(
                    json.dumps(extraction).encode(),
                    ocr_handler.sealed_context(document.id, 1, "extraction"),
                ),
            )
        )
        db.flush()
        # Read already, as a normal upload's OCR would have: it waits for a
        # person's check (or not, for a type that needs none).
        document.status = ocr_handler.read_status(db, document)
    else:
        # Exactly as a normal upload: queued for the document OCR if a
        # normal upload would be (status 'processing'), otherwise it stays
        # 'uploaded' (no OCR wanted, e.g. a type that needs no check).
        document_service.queue_ocr(db, document, actor)
    read.consumed_at = db.scalar(select(func.clock_timestamp()))
    read.customer_id = customer_id
    read.document_id = document.id
    audit_service.record(
        db,
        action="document_uploaded",
        entity_type="document",
        entity_id=document.id,
        user_id=actor.id,
        details={
            "from_document_read": read.id,
            "content_type": read.content_type,
            "size_bytes": read.size_bytes,
        },
    )
    # Now, not at the worker's next look: the person is about to open the
    # new customer's page.
    customer_photo_service.queue_waiting(db, document.id)
    return document


def check_chosen_type(db: Session, read: DocumentRead, document_type_id: int) -> None:
    """The type the person chose to save the read as can be used."""
    from app.services import document_service

    doc_type = db.get(DocumentType, document_type_id)
    # Not 404: that means the upload expired.
    if doc_type is None or not doc_type.is_active:
        raise BusinessRuleError("That document type is no longer in use.")
    document_service.check_file_for_type(db, doc_type.id, read.content_type)


def attach(
    db: Session,
    read: DocumentRead,
    customer: Customer,
    actor: User,
    document_type_id: int | None = None,
) -> int:
    """The read becomes the new customer's document (see ``_store``), of the
    type recognised, or of the one the person chose (already checked with
    ``check_chosen_type``): then it was not read as
    that type, so it goes through the normal document OCR of that type. The
    caller commits. Returns the new document's id."""
    changed = document_type_id not in (None, read.document_type_id)
    recognised_id = read.document_type_id
    if changed:
        read.document_type_id = document_type_id
    document = _store(db, read, customer.id, actor, read_as_type=not changed)
    if not changed and read.status == DocumentReadStatus.DONE.value:
        _read_vehicle(db, read, document)
    _audit(
        db,
        "document_read_attached",
        read.id,
        actor.id,
        customer_id=customer.id,
        document_id=document.id,
        **(
            {
                "recognised_type_id": recognised_id,
                "chosen_type_id": document_type_id,
            }
            if changed
            else {}
        ),
    )
    return document.id


def _read_vehicle(db: Session, read: DocumentRead, document: Document) -> None:
    """The vehicle reading a normal upload of this document would get from
    its OCR (the type's own fields and the reading's): an RC adds its
    vehicle, the other papers offer their date."""
    from app.services import vehicle_intake

    doc_type = db.get(DocumentType, document.document_type_id)
    kind = vehicle_intake.kind_for_type(doc_type)
    if kind is None:
        return
    keys = {s["key"] for s in _spec_rows(doc_type)}
    keys.update(key for key, _ in vehicle_intake.extra_specs(kind))
    values = extracted_values(read).get("fields", {})
    vehicle_intake.process(
        db,
        document,
        document.current_version,
        {k: v for k, v in values.items() if k in keys},
        {k: c for k, c in read.confidences.items() if k in keys},
        read.uploaded_by,
        kind=kind,
    )


def read_registration(read: DocumentRead) -> str | None:
    """The registration number OCR read from a finished vehicle read."""
    if read.status != DocumentReadStatus.DONE.value:
        return None
    value = extracted_values(read).get("fields", {}).get("registration_number")
    return " ".join(str(value).split()) or None if value else None


def attach_to_vehicle(
    db: Session,
    read: DocumentRead,
    vehicle: Vehicle,
    actor: User,
    number_differs: bool = False,
) -> Document:
    """The read becomes a document of the new vehicle's customer (see
    ``_store``). When OCR has read it and its type has a vehicle role:

    - the number read is the vehicle's: the person filled the form from
      it, so its vehicle reading is recorded as finished, linked to the
      vehicle (nothing waits in the vehicle readings queue);
    - the number read differs (``number_differs``; owner decision B-1,
      14 Dec 2026): nothing links it to this vehicle; it gets the normal
      vehicle reading, matched by its own number (a mismatch or a check
      for the right vehicle). An RC's number then waits for a person,
      so no vehicle is made from it on its own.

    A read not finished yet is read by the normal document OCR, whose
    vehicle reading finds the vehicle by its number. The caller commits."""
    from app.services import vehicle_intake

    document = _store(db, read, vehicle.customer_id, actor)
    read.vehicle_id = vehicle.id
    doc_type = db.get(DocumentType, read.document_type_id)
    kind = vehicle_intake.kind_for_type(doc_type)
    if read.status == DocumentReadStatus.DONE.value and kind is not None:
        values = dict(extracted_values(read).get("fields", {}))
        if not number_differs:
            vehicle_intake.record_from_form(db, document, kind, values, vehicle, actor)
        else:
            confidences = dict(read.confidences)
            if kind == vehicle_intake.RC:
                confidences["registration_number"] = 0.0  # a person confirms
            vehicle_intake.process(
                db,
                document,
                document.current_version,
                values,
                confidences,
                read.uploaded_by,
                kind=kind,
            )
    _audit(
        db,
        "document_read_attached",
        read.id,
        actor.id,
        customer_id=vehicle.customer_id,
        document_id=document.id,
        vehicle_id=vehicle.id,
    )
    return document


# ---------- background ----------


def mark_failed(db: Session, read_id: int, reason: str) -> bool:
    read = db.scalar(
        select(DocumentRead)
        .where(DocumentRead.id == read_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if read is None or read.status != DocumentReadStatus.PENDING.value:
        return False
    read.status = DocumentReadStatus.FAILED.value
    read.failure_reason = reason[:500]
    _audit(db, "document_read_ocr_failed", read.id, None, reason=reason[:200])
    return True


def delete_expired(db: Session) -> int:
    """Maintenance: reads older than 24 hours are deleted; an unused read's
    file goes with it (a used one's file now belongs to its document)."""
    rows = db.scalars(
        select(DocumentRead)
        .where(
            DocumentRead.created_at
            <= func.now() - func.make_interval(0, 0, 0, 0, KEEP_HOURS)
        )
        .order_by(DocumentRead.id)
        .with_for_update(skip_locked=True)
        .limit(100)
    ).all()
    if not rows:
        return 0
    storage = get_storage()
    deleted = 0
    for read in rows:
        if read.consumed_at is None:
            storage.delete(read.storage_key)
            if storage.exists(read.storage_key):
                log.error("Document read %s: its file could not be deleted.", read.id)
                continue
        db.delete(read)
        deleted += 1
    if deleted:
        audit_service.record(
            db,
            action="document_reads_expired",
            entity_type="system",
            entity_id=None,
            user_id=None,
            details={"deleted": deleted},
        )
    return deleted


def recover_stuck(db: Session) -> int:
    """Maintenance: a read still pending whose task failed for good (the
    failure hook was missed) is marked failed."""
    rows = db.execute(
        select(DocumentRead.id, BackgroundTask.last_error)
        .join(BackgroundTask, BackgroundTask.id == DocumentRead.task_id)
        .where(
            DocumentRead.status == DocumentReadStatus.PENDING.value,
            BackgroundTask.status == "failed",
        )
        .limit(100)
    ).all()
    return sum(
        mark_failed(db, read_id, error or "The OCR service could not read this file.")
        for read_id, error in rows
    )
