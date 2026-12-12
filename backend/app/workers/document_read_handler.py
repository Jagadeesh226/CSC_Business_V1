"""The ``document_read_ocr`` task: read an Aadhaar or PAN uploaded before
its customer exists (POST /document-reads) and store the result.

Same engine, field readers and time limits as ``document_ocr``. The
provider is called before any lock is taken; then, holding the read's
lock and only if it is still pending and unused, the encrypted result is
saved. Idempotent: a used, deleted or finished read is skipped.
"""

import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.storage import get_storage, seal
from app.models import DocumentRead
from app.schemas.document_read import DocumentReadStatus
from app.services import audit_service
from app.services import document_read_service as service
from app.services.integration import ocr as ocr_provider
from app.workers import registry
from app.workers.ocr_handler import TEMPORARY_FAILURE, UNREADABLE
from app.workers.registry import PermanentTaskError, TaskError, TaskInfo

TASK_TYPE = service.TASK_TYPE


def _pending(read: DocumentRead | None) -> bool:
    return (
        read is not None
        and read.status == DocumentReadStatus.PENDING.value
        and read.consumed_at is None
    )


def run_document_read_ocr(db: Session, info: TaskInfo) -> dict:
    read_id = int(info.payload["document_read_id"])
    read = db.get(DocumentRead, read_id)
    if not _pending(read):
        return {"skipped": "not pending"}
    specs = [
        ocr_provider.FieldSpec(s["key"], s["label"], bool(s.get("sensitive")))
        for s in read.field_specs
    ]
    data = get_storage().load(read.storage_key)
    try:
        output = ocr_provider.get_provider().extract(
            data,
            read.content_type,
            specs,
            timeout_seconds=max(info.timeout_seconds - 10, 5),
            document_type_code=service.CODES[read.document_type],
        )
    except ocr_provider.OcrTemporaryError:
        raise TaskError(TEMPORARY_FAILURE) from None
    except ocr_provider.OcrUnsupportedError:
        raise PermanentTaskError(UNREADABLE) from None
    del data

    read = db.scalar(
        select(DocumentRead)
        .where(DocumentRead.id == read_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if not _pending(read):
        return {"skipped": "not pending"}
    values = {
        s.key: output.fields[s.key].value for s in specs if s.key in output.fields
    }
    confidences = {
        s.key: (output.fields[s.key].confidence if s.key in output.fields else None)
        for s in specs
    }
    read.status = DocumentReadStatus.DONE.value
    read.provider = output.provider
    read.provider_version = output.provider_version
    read.confidences = confidences
    read.extraction_sealed = seal(
        json.dumps({"fields": values, "raw_text": output.raw_text}).encode(),
        service.sealed_context(read_id),
    )
    read.failure_reason = None
    missing = sorted(k for k, c in confidences.items() if c is None)
    audit_service.record(
        db,
        action="document_read_ocr_completed",
        entity_type="document_read",
        entity_id=read_id,
        details={"missing": missing},
    )
    return {"document_read_id": read_id, "fields": len(confidences)}


def on_read_failed(db: Session, info: TaskInfo, error: str) -> None:
    service.mark_failed(db, int(info.payload["document_read_id"]), error)


registry.register(TASK_TYPE, run_document_read_ocr, on_final_failure=on_read_failed)
registry.register_maintenance(service.delete_expired)
registry.register_maintenance(service.recover_stuck)
