from datetime import datetime
from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.schemas.document import DocumentDetail, Reason
from app.schemas.job import MAX_DB_INT, AssigneeRef

FieldValue = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


class OcrStatus(StrEnum):
    NOT_APPLICABLE = "not_applicable"  # the document type lists no OCR fields
    NOT_STARTED = "not_started"  # never read (e.g. uploaded before OCR was set up)
    PENDING = "pending"  # queued or running
    COMPLETED = "completed"
    FAILED = "failed"  # review the document by hand


class FieldFlag(StrEnum):
    OK = "ok"
    LOW_CONFIDENCE = "low_confidence"  # check this one carefully
    MISSING = "missing"  # not found on the document


class OcrFieldRead(BaseModel):
    key: str
    label: str
    sensitive: bool
    # Full values, sensitive ones included (owner decision, 12 Dec 2026:
    # nothing is masked). ``masked`` is always false; kept for older clients.
    value: str | None
    masked: bool
    confidence: float | None
    flag: FieldFlag
    # What the reviewer confirmed, if reviewed.
    reviewed_value: str | None


class OcrRead(BaseModel):
    document_id: int
    document_version: int
    document_status: str
    ocr_status: OcrStatus
    provider: str | None
    failure_reason: str | None
    fields: list[OcrFieldRead]
    # Everything OCR read, as text (null before OCR ran).
    raw_text: str | None
    reviewed_by: AssigneeRef | None
    reviewed_at: datetime | None


class ReviewDecision(StrEnum):
    VERIFY = "verify"
    REJECT = "reject"


class CustomerField(StrEnum):
    NAME = "name"
    PHONE = "phone"
    EMAIL = "email"
    ADDRESS = "address"
    DATE_OF_BIRTH = "date_of_birth"


class ApplyToCustomer(BaseModel):
    """Copy one confirmed OCR value onto the customer, explicitly."""

    model_config = ConfigDict(extra="forbid")

    customer_field: CustomerField
    ocr_field: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,49}$")]
    # Fill the customer's field only while it is empty; a value it has by
    # then is kept, and the field is not in ``customer_fields_updated``.
    only_if_empty: bool = False


class OcrReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The values the reviewer confirms, keyed by OCR field. Every field of
    # the document type must be given (null = not on the document).
    fields: dict[str, FieldValue | None] = Field(max_length=30)
    decision: ReviewDecision
    reason: Reason | None = None
    apply_to_customer: list[ApplyToCustomer] = Field(
        default=[], max_length=len(CustomerField)
    )
    # The version the person reviewed (review 6.3 H2). If a newer version
    # was uploaded meanwhile the request is refused with 409, so values
    # read from one version are never confirmed for another. Optional for
    # older clients.
    document_version: int | None = Field(default=None, ge=1, le=MAX_DB_INT)

    @model_validator(mode="after")
    def rules(self) -> "OcrReviewRequest":
        if self.decision == ReviewDecision.REJECT and not self.reason:
            raise ValueError("A rejection needs a reason.")
        if self.decision == ReviewDecision.REJECT and self.apply_to_customer:
            raise ValueError("Values from a rejected document cannot be applied.")
        targets = [a.customer_field for a in self.apply_to_customer]
        if len(targets) != len(set(targets)):
            raise ValueError("Each customer field can be applied only once.")
        return self


class OcrReviewResponse(BaseModel):
    document: DocumentDetail
    ocr: OcrRead
    customer_fields_updated: list[CustomerField]
