from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

# Types asked for (see schemas.document_read.DocumentReadType) ...
READ_TYPES = (
    "aadhaar",
    "pan",
    "auto",
    "driving_licence",
    "other",
    "vehicle",
    "rc",
    "insurance",
    "puc",
    "permit",
    "fitness",
    "tax_receipt",
    "vehicle_status_screenshot",
    "electricity_bill",
)
# ... and kinds recognised (no 'auto' or 'vehicle').
DETECTED_TYPES = tuple(t for t in READ_TYPES if t not in ("auto", "vehicle"))
READ_STATUSES = ("pending", "done", "failed")


def _in(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{v}'" for v in values)


class DocumentRead(Base):
    """A document uploaded before its customer (or vehicle) exists, read by
    OCR so the new-customer (or add-vehicle) form can be filled from it.

    ``document_type`` is what was asked for; ``detected_type`` the kind
    recognised when the read recognises it (``auto``/``vehicle``), and
    ``document_type_id`` the catalogue type the file will be stored as
    (until recognised: the 'Other document' type).

    The file is stored like any document (encrypted, private). Creating the
    customer with this read turns the file into that customer's document of
    this type, with the OCR result attached (``consumed_at``); a read is used
    once. Unused reads and their files are deleted after 24 hours.

    OCR values can contain identity numbers, so they are stored encrypted
    (``extraction_sealed``); only field keys and confidences stay readable.
    """

    __tablename__ = "document_reads"
    __table_args__ = (
        CheckConstraint(
            f"document_type IN ({_in(READ_TYPES)})", name="ck_document_reads_type"
        ),
        CheckConstraint(
            f"detected_type IS NULL OR detected_type IN ({_in(DETECTED_TYPES)})",
            name="ck_document_reads_detected_type",
        ),
        CheckConstraint(
            "status IN ('pending', 'done', 'failed')",
            name="ck_document_reads_status",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    document_type: Mapped[str] = mapped_column(String(40), nullable=False)
    detected_type: Mapped[str | None] = mapped_column(String(40))
    document_type_id: Mapped[int] = mapped_column(
        ForeignKey("document_types.id", name="fk_document_reads_document_type"),
        nullable=False,
    )
    uploaded_by: Mapped[int] = mapped_column(
        ForeignKey("users.id", name="fk_document_reads_uploaded_by"),
        nullable=False,
        index=True,
    )
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    storage_key: Mapped[str] = mapped_column(String(500), nullable=False)
    content_type: Mapped[str] = mapped_column(String(100), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    page_count: Mapped[int | None] = mapped_column(Integer)
    task_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            "background_tasks.id", name="fk_document_reads_task", ondelete="SET NULL"
        ),
        index=True,
    )
    provider: Mapped[str | None] = mapped_column(String(100))
    provider_version: Mapped[str | None] = mapped_column(String(100))
    # The fields asked for ([{key, label, sensitive}]), frozen at upload.
    field_specs: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    # {field key: confidence 0..1, or null when not found}
    confidences: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    # Encrypted JSON: {"fields": {key: value}, "raw_text": "..."}
    extraction_sealed: Mapped[bytes | None] = mapped_column(LargeBinary)
    failure_reason: Mapped[str | None] = mapped_column(String(500))
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    customer_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            "customers.id", name="fk_document_reads_customer", ondelete="SET NULL"
        )
    )
    document_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            "documents.id", name="fk_document_reads_document", ondelete="SET NULL"
        )
    )
    # The vehicle created with this read (POST /vehicles).
    vehicle_id: Mapped[int | None] = mapped_column(
        ForeignKey("vehicles.id", name="fk_document_reads_vehicle", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )
