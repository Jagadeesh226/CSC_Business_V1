"""The ``document_ocr`` task: read a document version and store the result.

Flow: the upload queues this task and sets the document to ``processing``.
The handler reads the stored file, asks the OCR provider for the fields the
document type lists, then - holding the document lock and only if the
document is still that version and still processing - saves the encrypted
result and moves the document to ``needs_review`` for a person to check.

A document never stays in ``processing`` once its task has failed for good:
the failure hook sends it to manual review, and a maintenance sweep run by
every worker catches any case the hook missed (worker crash, lock clash).

Idempotent: a stale task (newer version uploaded, document archived or
already reviewed) does nothing. The provider is called before any lock is
taken, so a slow OCR service never holds up people working on the document.
"""

import json

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.storage import get_storage, seal
from app.models import BackgroundTask, Document, DocumentType, OcrResult
from app.repositories import document_repository
from app.schemas.job import JobStatus
from app.services import audit_service, notification_service
from app.services.integration import ocr as ocr_provider
from app.services.integration.ocr_fields import (
    drop_masked,
    redact_masked,
    vehicle_code,
)
from app.workers import registry
from app.workers.registry import PermanentTaskError, TaskError, TaskInfo

TASK_TYPE = "document_ocr"
LOW_CONFIDENCE = 0.80
# Safe, fixed messages: provider error text is never stored or shown.
TEMPORARY_FAILURE = "The OCR service is temporarily unavailable."
UNREADABLE = "The OCR service could not read this file."


def idempotency_key(document_id: int, version: int) -> str:
    return f"{TASK_TYPE}:{document_id}:v{version}"


def sealed_context(document_id: int, version: int, part: str) -> str:
    """Distinct per value ('extraction' or 'review'), so sealed values cannot
    be swapped between columns or rows unnoticed."""
    return f"ocr:{document_id}:v{version}:{part}"


def field_specs(db: Session, document: Document) -> list[ocr_provider.FieldSpec]:
    if document.document_type_id is None:
        return []
    doc_type = db.get(DocumentType, document.document_type_id)
    return [
        ocr_provider.FieldSpec(f["key"], f["label"], bool(f.get("sensitive")))
        for f in (doc_type.ocr_fields if doc_type else [])
    ]


def type_code(db: Session, document: Document) -> str | None:
    if document.document_type_id is None:
        return None
    doc_type = db.get(DocumentType, document.document_type_id)
    if doc_type is None:
        return None
    if doc_type.vehicle_role == "registration_certificate":
        return "RC"  # whatever the owner named the type's code
    if doc_type.vehicle_role == "vehicle_status_screenshot":
        return "VEHICLE_STATUS_SCREENSHOT"
    from app.services.vehicle_intake import ROLE_READER_CODES

    if doc_type.vehicle_role in ROLE_READER_CODES:
        # Vehicle documents are read as such only by their role (owner
        # decision, 14 Dec 2026), never by the code's name.
        return vehicle_code(ROLE_READER_CODES[doc_type.vehicle_role])
    return doc_type.code


def wants_ocr(db: Session, document: Document) -> bool:
    if not (ocr_provider.configured() and field_specs(db, document)):
        return False
    doc_type = db.get(DocumentType, document.document_type_id)
    from app.services import vehicle_intake

    if vehicle_intake.kind_for_type(doc_type) is not None:
        # Registration certificates, vehicle status screenshots and the
        # vehicle documents with a validity date (insurance, PUC, permit,
        # fitness, tax receipt) are always read: the reading fills or
        # proposes the vehicle's details, checked in the vehicle readings
        # queue.
        return True
    # A document that needs no check (owner decisions, 7 Dec 2026: decided
    # by the frozen values of the jobs using it, see
    # document_repository.needs_check_clause) is not read: nobody may review
    # its values, so it stays 'uploaded' and counts as received. The type
    # alone cannot decide, because an old job may have frozen "no check"
    # while the type has since gained OCR fields (review S-3).
    return document_repository.needs_check_for(db, [document.id])[document.id]


def _read_status(db: Session, document: Document) -> str:
    """After reading: 'needs_review', or 'uploaded' for a document that
    needs no check (a vehicle status screenshot: its values are checked in
    the vehicle reading instead), like any other no-check document."""
    if document_repository.needs_check_for(db, [document.id])[document.id]:
        return "needs_review"
    return "uploaded"


read_status = _read_status  # for attaching a document read


def _is_current(document: Document | None, version: int) -> bool:
    return (
        document is not None
        and document.archived_at is None
        and document.current_version == version
        and document.status == "processing"
    )


def _existing(db: Session, document_id: int, version: int) -> OcrResult | None:
    return db.scalar(
        select(OcrResult).where(
            OcrResult.document_id == document_id,
            OcrResult.document_version == version,
        )
    )


def _spec_rows(specs: list[ocr_provider.FieldSpec]) -> list[dict]:
    return [{"key": s.key, "label": s.label, "sensitive": s.sensitive} for s in specs]


def run_document_ocr(db: Session, info: TaskInfo) -> dict:
    document_id = int(info.payload["document_id"])
    version = int(info.payload["version"])

    document = db.get(Document, document_id)
    if document is None:
        raise PermanentTaskError("The document no longer exists.")
    if not _is_current(document, version):
        return {"skipped": "stale"}

    stored = document_repository.get_version(db, document_id, version)
    if stored is None:
        raise PermanentTaskError("The document version no longer exists.")
    specs = field_specs(db, document)
    doc_type = db.get(DocumentType, document.document_type_id)
    from app.services import vehicle_intake

    intake_kind = vehicle_intake.kind_for_type(doc_type)
    # A vehicle document is also read for its number and validity date,
    # for the vehicle reading (not stored in its OCR result).
    read_specs = specs + [
        ocr_provider.FieldSpec(key, label)
        for key, label in vehicle_intake.extra_specs(intake_kind)
        if key not in {s.key for s in specs}
    ]
    data = get_storage().load(stored.storage_key)
    try:
        output = ocr_provider.get_provider().extract(
            data,
            stored.content_type,
            read_specs,
            # Leave time to save the result within the task's limit.
            timeout_seconds=max(info.timeout_seconds - 10, 5),
            document_type_code=type_code(db, document),
        )
    except ocr_provider.OcrTemporaryError:
        raise TaskError(TEMPORARY_FAILURE) from None
    except ocr_provider.OcrUnsupportedError:
        raise PermanentTaskError(UNREADABLE) from None
    del data

    # Only now take the locks, and re-check nothing changed meanwhile. Same
    # lock order as every other write: the document's jobs (id order), then
    # the document, so a job cancelled meanwhile is seen here.
    job_ids = document_repository.linked_job_ids(db, document_id)
    jobs = document_repository.lock_jobs(db, job_ids)
    document = document_repository.lock_document(db, document_id)
    if not _is_current(document, version):
        return {"skipped": "stale"}
    if document_repository.linked_job_ids(db, document_id) != job_ids:
        raise TaskError("The document changed while saving. Retrying.")
    # Owner rule (6 Dec 2026): a cancelled job is read-only. The reading is
    # still stored for the record, but it does not create or fill a vehicle
    # when every job using the document is cancelled.
    only_cancelled = bool(jobs) and all(
        j.status == JobStatus.CANCELLED.value for j in jobs
    )

    values = {
        s.key: output.fields[s.key].value for s in specs if s.key in output.fields
    }
    confidences = {
        s.key: (output.fields[s.key].confidence if s.key in output.fields else None)
        for s in specs
    }
    # Masked (starred) values are never stored (owner decision, 14 Dec
    # 2026), whatever the document.
    drop_masked(values, confidences)
    result = _existing(db, document_id, version) or OcrResult(
        document_id=document_id, document_version=version
    )
    result.task_id = info.id
    result.status = "completed"
    result.provider = output.provider
    result.provider_version = output.provider_version
    result.field_specs = _spec_rows(specs)
    result.confidences = confidences
    raw_text = redact_masked(output.raw_text)
    if doc_type is not None and doc_type.vehicle_role == "vehicle_status_screenshot":
        # The starred owner name is never stored, not even in the raw text
        # (review N-2).
        from app.services.integration.vehicle_status_reader import redact_raw_text

        raw_text = redact_raw_text(raw_text or "")
    result.extraction_sealed = seal(
        json.dumps({"fields": values, "raw_text": raw_text}).encode(),
        sealed_context(document_id, version, "extraction"),
    )
    result.failure_reason = None
    db.add(result)
    document.status = _read_status(db, document)

    if intake_kind is not None and not only_cancelled:
        # Phase 4.1: create or fill the customer's vehicle from this RC; a
        # vehicle status screenshot (client Phase 5) or another vehicle
        # document with a validity date only proposes.
        read_values = {
            s.key: output.fields[s.key].value
            for s in read_specs
            if s.key in output.fields
        }
        read_confidences = {
            s.key: (output.fields[s.key].confidence if s.key in output.fields else None)
            for s in read_specs
        }
        drop_masked(read_values, read_confidences)
        vehicle_intake.process(
            db,
            document,
            version,
            read_values,
            read_confidences,
            stored.uploaded_by,
            kind=intake_kind,
        )

    missing = sorted(k for k, c in confidences.items() if c is None)
    low = sorted(
        k for k, c in confidences.items() if c is not None and c < LOW_CONFIDENCE
    )
    audit_service.record(
        db,
        action="document_ocr_completed",
        entity_type="document",
        entity_id=document_id,
        details={"version": version, "missing": missing, "low_confidence": low},
    )
    return {
        "document_id": document_id,
        "version": version,
        "fields": len(confidences),
        "missing": len(missing),
        "low_confidence": len(low),
    }


def send_to_manual_review(
    db: Session, document_id: int, version: int, task_id: int, reason: str
) -> bool:
    """OCR failed for good: record it and let a person review the document.
    Waits for the document lock (bounded by lock_timeout). Idempotent."""
    document = db.scalar(
        select(Document)
        .where(Document.id == document_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if not _is_current(document, version):
        return False
    result = _existing(db, document_id, version) or OcrResult(
        document_id=document_id, document_version=version
    )
    if result.status == "completed":
        return False
    result.task_id = task_id
    result.status = "failed"
    result.provider = result.provider or "unknown"
    result.provider_version = result.provider_version or "unknown"
    result.field_specs = result.field_specs or _spec_rows(field_specs(db, document))
    result.confidences = result.confidences or {}
    result.failure_reason = reason[:500]
    db.add(result)
    document.status = _read_status(db, document)
    audit_service.record(
        db,
        action="document_ocr_failed",
        entity_type="document",
        entity_id=document_id,
        details={"version": version, "reason": reason[:200]},
    )
    stored = document_repository.get_version(db, document_id, version)
    task = db.get(BackgroundTask, task_id)
    notification_service.ocr_failed(
        db,
        document,
        version,
        stored.uploaded_by if stored else None,
        # A retry that fails again is a new failure to announce.
        attempt=f":t{task_id}:a{task.attempts if task else 0}",
    )
    return True


def on_ocr_failed(db: Session, info: TaskInfo, error: str) -> None:
    send_to_manual_review(
        db,
        int(info.payload["document_id"]),
        int(info.payload["version"]),
        info.id,
        error,
    )


def recover_stuck_documents(db: Session) -> int:
    """Maintenance: documents still 'processing' whose OCR task for that
    version has failed go to manual review."""
    # "\\:" keeps SQLAlchemy from reading ":v" as a bind parameter.
    rows = db.execute(
        text(
            """
            SELECT d.id, d.current_version, t.id AS task_id, t.last_error
            FROM documents d
            JOIN background_tasks t
              ON t.idempotency_key = 'document_ocr:' || d.id || '\\:v' || d.current_version
            WHERE d.status = 'processing' AND t.status = 'failed'
            ORDER BY d.id
            LIMIT 100
            """
        )
    ).all()
    return sum(
        send_to_manual_review(
            db, r.id, r.current_version, r.task_id, r.last_error or UNREADABLE
        )
        for r in rows
    )


registry.register(TASK_TYPE, run_document_ocr, on_final_failure=on_ocr_failed)
registry.register_maintenance(recover_stuck_documents)
