from datetime import datetime
from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.schemas.catalogue import DocumentTypeRef, Sensitivity
from app.schemas.job import MAX_DB_INT, AssigneeRef

Reason = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)
]


class DocumentStatus(StrEnum):
    UPLOADED = "uploaded"
    PROCESSING = "processing"  # OCR running (Phase 2.3)
    NEEDS_REVIEW = "needs_review"  # OCR finished, waiting for a person
    VERIFIED = "verified"
    REJECTED = "rejected"


class DocumentVersionRead(BaseModel):
    version: int
    original_filename: str
    content_type: str
    size_bytes: int
    sha256: str
    page_count: int | None
    change_reason: str | None
    uploaded_by: AssigneeRef | None
    uploaded_at: datetime


class DocumentRead(BaseModel):
    id: int
    customer_id: int
    document_type: DocumentTypeRef | None
    filename: str
    content_type: str | None
    size_bytes: int
    page_count: int | None
    current_version: int
    status: DocumentStatus
    rejection_reason: str | None
    uploaded_by: AssigneeRef | None
    created_at: datetime
    verified_by: AssigneeRef | None
    verified_at: datetime | None
    archived_at: datetime | None
    archive_reason: str | None
    # False once a verified document shared by several jobs was rejected:
    # the jobs using it keep it, but it cannot be used for new jobs.
    # For a document that needs no check (``needs_verification`` false),
    # also false once archived or rejected (owner rule, 7 Dec 2026).
    reusable: bool
    reuse_block_reason: str | None
    # Whether a person must verify or reject this document. True if any
    # not-cancelled job using it froze "needs checking" on its checklist
    # item; only cancelled jobs: their items decide; no checklist item: the
    # document type's current setting (owner decision, 7 Dec 2026). False:
    # verify, reject and OCR review are refused, and it is never queued.
    needs_verification: bool
    # Jobs this document is used by.
    job_ids: list[int]


class DocumentDetail(DocumentRead):
    versions: list[DocumentVersionRead]


class RejectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason
    # The version the person reviewed (review 6.3 H2). If a newer version
    # was uploaded meanwhile the request is refused with 409, so values
    # read from one version are never confirmed for another. Optional for
    # older clients.
    document_version: int | None = Field(default=None, ge=1, le=MAX_DB_INT)


class VerifyRequest(BaseModel):
    """Optional body of POST /documents/{id}/verify."""

    model_config = ConfigDict(extra="forbid")

    # The version the person reviewed (review 6.3 H2). If a newer version
    # was uploaded meanwhile the request is refused with 409, so values
    # read from one version are never confirmed for another. Optional for
    # older clients.
    document_version: int | None = Field(default=None, ge=1, le=MAX_DB_INT)


class ArchiveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason


class LinkDocumentRequest(BaseModel):
    """Reuse an already verified customer document for a checklist item."""

    model_config = ConfigDict(extra="forbid")

    document_id: Annotated[int, Field(gt=0, le=2**31 - 1)]


class ChecklistState(StrEnum):
    MISSING = "missing"  # nothing uploaded yet
    PENDING = "pending"  # uploaded, not yet verified
    REJECTED = "rejected"  # every document for it was rejected
    VERIFIED = "verified"
    # Uploaded, and no check is needed: the document type has
    # needs_verification false (owner rule, 7 Dec 2026). Counts as done.
    RECEIVED = "received"


class ChecklistDocument(BaseModel):
    id: int
    filename: str
    status: DocumentStatus
    current_version: int
    # True: it was not uploaded for this job; it came from the customer's
    # saved documents (put on by itself, or picked) and can be taken off.
    from_customer: bool = False
    # It can be taken off this job (not the job's own upload, unless another
    # job uses it too).
    can_remove: bool = False


class ChecklistItemRead(BaseModel):
    id: int
    document_type_id: int
    document_type_code: str
    document_type_name: str
    sensitivity: Sensitivity
    is_required: bool
    allow_multiple: bool
    # False: documents for this item are kept but never checked, so the item
    # is done ("received") once one is uploaded.
    needs_verification: bool
    state: ChecklistState
    documents: list[ChecklistDocument]


class ChecklistResponse(BaseModel):
    items: list[ChecklistItemRead]
    required_total: int
    # Required items that are done: verified, or received where no check is
    # needed.
    required_verified: int
    # True when every required item is verified, or received where no check
    # is needed. Informational: it never blocks completing the job.
    complete: bool
