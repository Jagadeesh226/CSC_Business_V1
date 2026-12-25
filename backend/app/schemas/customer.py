import re
from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    StringConstraints,
    model_validator,
)

from app.core.masking import digits

CustomerName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
Notes = Annotated[str, StringConstraints(strip_whitespace=True, max_length=5000)]

_PHONE_CHARS = re.compile(r"^\+?[0-9 ()-]+$")


def _check_phone(value: str) -> str:
    value = value.strip()
    if not _PHONE_CHARS.match(value) or not 10 <= len(digits(value)) <= 13:
        raise ValueError("Enter a phone number with 10 to 13 digits.")
    return value


# Matches customers.phone VARCHAR(30). Not unique: families share numbers.
Phone = Annotated[str, StringConstraints(max_length=30), AfterValidator(_check_phone)]


class Gender(StrEnum):
    MALE = "male"
    FEMALE = "female"
    OTHER = "other"


EARLIEST_BIRTH_DATE = date(1900, 1, 1)


def _check_birth_date(value: date) -> date:
    # "Today" in the centre's calendar (Asia/Kolkata), as everywhere else.
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    if value > today:
        raise ValueError("The date of birth cannot be in the future.")
    if value < EARLIEST_BIRTH_DATE:
        raise ValueError("The date of birth cannot be before 1900-01-01.")
    return value


BirthDate = Annotated[date, AfterValidator(_check_birth_date)]
# An id of POST /document-reads (integer, like every resource id).
DocumentReadId = Annotated[int, Field(gt=0, le=2**31 - 1)]
CustomerSort = Literal["regular", "name", "recent"]


class CustomerCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: CustomerName
    phone: Phone | None = None
    email: EmailStr | None = None
    address: Notes | None = None
    notes: Notes | None = None
    date_of_birth: BirthDate | None = None
    gender: Gender | None = None
    # Optional: an Aadhaar or PAN read with POST /document-reads before the
    # customer existed. It becomes this customer's document of that type, in
    # the same transaction, with its OCR result attached; a read is used
    # once (409 if already used, 404 if not yours). Only the values sent in
    # this request are saved: nothing is copied from the reading.
    document_read_id: DocumentReadId | None = None
    # Optional, with document_read_id only: the catalogue type to save the
    # document as, when the person corrects (or names) what was recognised.
    document_type_id: DocumentReadId | None = None
    # Owner decision (2026-11-29): a customer that may already exist (same
    # name, or same last 10 digits of the phone) is not created; the
    # request is refused with 409 and the matches. Send true to create it
    # anyway once staff have checked it is really a different person.
    allow_duplicate: bool = False

    @model_validator(mode="after")
    def _type_needs_read(self):
        if self.document_type_id is not None and self.document_read_id is None:
            raise ValueError("document_type_id needs a document_read_id.")
        return self


class CustomerUpdate(BaseModel):
    """Partial update. Name cannot be cleared; other fields can be set to null."""

    model_config = ConfigDict(extra="forbid")

    name: CustomerName | None = None
    phone: Phone | None = None
    email: EmailStr | None = None
    address: Notes | None = None
    notes: Notes | None = None
    date_of_birth: BirthDate | None = None
    gender: Gender | None = None

    @model_validator(mode="after")
    def name_not_null(self) -> "CustomerUpdate":
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("name cannot be null")
        return self


class CustomerRead(BaseModel):
    """Full customer details (single-customer views)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    phone: str | None
    email: str | None
    address: str | None
    notes: str | None
    # Optional so older clients' schemas stay valid; always returned.
    date_of_birth: date | None = None
    gender: Gender | None = None
    created_at: datetime
    # Jobs created for this customer in the last 365 days (cancelled jobs
    # not counted), and when the latest job (any status except cancelled)
    # was created. Always returned.
    visit_count: int = 0
    last_visit_at: datetime | None = None
    # Money still owed on this customer's jobs that the viewer may see
    # (all jobs for admins, actively assigned jobs for employees); cancelled
    # jobs and overpaid jobs are not counted. Always returned; optional only
    # so older clients' schemas stay valid.
    balance_due: Decimal = Decimal("0.00")
    # The profile picture: load /customers/{id}/photo?v=<photo_version>.
    # Null when there is none (show a person logo). photo_pending: one of
    # the customer's documents is still being looked at for a picture, so
    # ask again shortly. Always returned.
    photo_version: int | None = None
    photo_pending: bool = False


class CustomerSummary(BaseModel):
    """List and search results.

    Owner decision (12 Dec 2026): nothing is masked. ``phone_masked`` is
    kept for older clients and now holds the full number, same as
    ``phone``."""

    id: int
    name: str
    phone_masked: str | None
    # Always returned; optional only so older clients' schemas stay valid.
    phone: str | None = None
    created_at: datetime
    # See CustomerRead. Always returned.
    visit_count: int = 0
    last_visit_at: datetime | None = None
    # Money still owed on this customer's jobs that the viewer may see
    # (all jobs for admins, actively assigned jobs for employees); cancelled
    # jobs and overpaid jobs are not counted. Always returned; optional only
    # so older clients' schemas stay valid.
    balance_due: Decimal = Decimal("0.00")
    # Jobs not yet completed or cancelled (for employees: only jobs they are
    # actively assigned to, as with balance_due). Always returned; optional
    # only so older clients' schemas stay valid.
    open_job_count: int = 0
    # Registration number (as shown, not masked: owner decision 12 Dec
    # 2026) of the customer's most recently added active vehicle; for
    # employees, among the vehicles they may see. Null when there is none.
    vehicle_registration: str | None = None
    # See CustomerRead. Always returned.
    photo_version: int | None = None


class CustomerCreated(BaseModel):
    customer: CustomerRead
    # Existing customers with the same phone number or the same name. Only
    # non-empty when the customer was created anyway (allow_duplicate).
    possible_duplicates: list[CustomerSummary]


class CustomerDuplicateConflict(BaseModel):
    """409 from POST /customers: nothing was created."""

    detail: str
    possible_duplicates: list[CustomerSummary]


class CustomerListResponse(BaseModel):
    items: list[CustomerSummary]
    total: int
    page: int
    page_size: int
    total_pages: int
