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
)
from app.schemas.document import DocumentStatus
from app.schemas.document_read import (
    DocumentReadCreated,
    DocumentReadResult,
    DocumentReadStatus,
    DocumentReadType,
    ReadField,
    ReadFields,
)
from app.services import audit_service, job_service, task_queue
from app.services.errors import BusinessRuleError, ConflictError, NotFoundError
from app.services.file_validation import CheckedFile
from app.services.integration import ocr as ocr_provider
from app.services.integration import ocr_validators
from app.services.integration.ocr_fields import canonical_type, normalize_gender

TASK_TYPE = "document_read_ocr"
KEEP_HOURS = 24
NOT_FOUND = "Document read not found."
ALREADY_USED = "This document read was already used for a customer."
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
log = logging.getLogger(__name__)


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
    doc_type = document_type_for(db, kind)
    configured = ocr_provider.configured()
    storage_key = get_storage().save(file.data)
    read = DocumentRead(
        document_type=kind.value,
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
        field_specs=_specs(doc_type, kind),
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
    if key == "date_of_birth":
        # A full date in ISO form for the date input; a partial one (e.g.
        # only the year of birth) is returned as read.
        return ocr_validators.clean_date(value) or value
    return value


def _fields(read: DocumentRead) -> ReadFields:
    if read.status != DocumentReadStatus.DONE.value:
        return ReadFields()
    values = extracted_values(read).get("fields", {})
    wanted = {key for key, _ in FORM_FIELDS[DocumentReadType(read.document_type)]}
    out = {}
    for key in ("name", "address", "date_of_birth", "gender"):
        value = _form_value(key, values.get(key)) if key in wanted else None
        out[key] = (
            ReadField(value=value, confidence=read.confidences.get(key))
            if value
            else None
        )
    return ReadFields(**out)


def get_read(db: Session, read_id: int, viewer: User) -> DocumentReadResult:
    read = _visible(db, db.get(DocumentRead, read_id), viewer)
    if read.status != DocumentReadStatus.PENDING.value:
        # What OCR read from an identity document: audited like document
        # access (while still pending nothing is shown, so polls are not).
        _audit(db, "document_read_viewed", read.id, viewer.id)
        db.commit()
    return DocumentReadResult(
        id=read.id,
        document_type=DocumentReadType(read.document_type),
        status=DocumentReadStatus(read.status),
        fields=_fields(read),
    )


# ---------- attaching to a new customer ----------


def lock_for_attach(db: Session, read_id: int, actor: User) -> DocumentRead:
    """Must be the caller's first write-related step: a refused attempt is
    audited after rolling the session back (review N-6).

    Lock the read for creating a customer with it: 404 if missing,
    expired or not the actor's (admins may use any), 409 if already used."""
    read = db.scalar(
        select(DocumentRead)
        .where(DocumentRead.id == read_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    read = _visible(db, read, actor)
    if read.consumed_at is not None:
        raise ConflictError(ALREADY_USED)
    return read


def attach(db: Session, read: DocumentRead, customer: Customer, actor: User) -> int:
    """Turn the read's file into the customer's document (version 1, same
    stored file), ending exactly as a normal upload of its type would: with
    the OCR result attached (needs_review) when OCR finished and the type is
    read by OCR; otherwise queued for the normal document OCR, or left
    'uploaded' when no OCR is wanted. The caller commits.
    Returns the new document's id."""
    from app.services import document_service
    from app.workers import ocr_handler

    document = Document(
        customer_id=customer.id,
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
    if read.status == DocumentReadStatus.DONE.value and ocr_handler.wants_ocr(
        db, document
    ):
        extraction = extracted_values(read)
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
                field_specs=read.field_specs,
                confidences=read.confidences,
                extraction_sealed=seal(
                    json.dumps(extraction).encode(),
                    ocr_handler.sealed_context(document.id, 1, "extraction"),
                ),
            )
        )
        # Read already, as a normal upload's OCR would have: it waits for a
        # person's check.
        document.status = DocumentStatus.NEEDS_REVIEW.value
    else:
        # Exactly as a normal upload: queued for the document OCR if a
        # normal upload would be (status 'processing'), otherwise it stays
        # 'uploaded' (no OCR wanted, e.g. a type that needs no check).
        document_service.queue_ocr(db, document, actor)
    read.consumed_at = db.scalar(select(func.clock_timestamp()))
    read.customer_id = customer.id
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
    _audit(
        db,
        "document_read_attached",
        read.id,
        actor.id,
        customer_id=customer.id,
        document_id=document.id,
    )
    return document.id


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
