from datetime import date, datetime
from enum import StrEnum
from typing import Annotated

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from app.schemas.money import PaymentSummary

# Matches jobs.title VARCHAR(200); surrounding whitespace is stripped first.
JobTitle = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]


# Integer IDs map to PostgreSQL int4 columns; larger values would fail in SQL.
MAX_DB_INT = 2**31 - 1
ResourceId = Annotated[int, Field(gt=0, le=MAX_DB_INT)]

# Upper bound on free-text description, to keep rows and list pages bounded.
JobDescription = Annotated[str, StringConstraints(max_length=5000)]


class JobStatus(StrEnum):
    """Job statuses (client Phase 4, owner decision 12 Dec 2026): three
    only. The former in_progress, waiting_for_documents and submitted were
    merged into pending."""

    PENDING = "pending"
    COMPLETED = "completed"
    CANCELLED = "cancelled"


class JobHistoryStatus(StrEnum):
    """Statuses that can appear in a job's status history. History is a
    record and is never rewritten: entries made before 13 Dec 2026 may name
    the former statuses (in_progress, waiting_for_documents, submitted)."""

    PENDING = "pending"
    COMPLETED = "completed"
    CANCELLED = "cancelled"
    IN_PROGRESS = "in_progress"
    WAITING_FOR_DOCUMENTS = "waiting_for_documents"
    SUBMITTED = "submitted"


# Jobs in these statuses are closed: no new assignments. A completed job
# can be reopened (back to pending); a cancelled one never.
FINAL_STATUSES = (JobStatus.COMPLETED.value, JobStatus.CANCELLED.value)

# Normal moves. Cancelling is a separate admin-only action, allowed from
# any status that is not final.
STATUS_TRANSITIONS: dict[str, tuple[JobStatus, ...]] = {
    JobStatus.PENDING.value: (JobStatus.COMPLETED,),
    JobStatus.COMPLETED.value: (JobStatus.PENDING,),
    JobStatus.CANCELLED.value: (),
}

Reason = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)
]


# The most people one job can be for.
MAX_PEOPLE = 500


# A year typed with two digits arrives as 0026 (audit, 29 Dec 2026).
EARLIEST_DUE_DATE = date(2000, 1, 1)
LATEST_DUE_DATE = date(2099, 12, 31)


def _check_due_date(value: date) -> date:
    if not EARLIEST_DUE_DATE <= value <= LATEST_DUE_DATE:
        raise ValueError("Check the year of the due date.")
    return value


DueDate = Annotated[date, AfterValidator(_check_due_date)]


class JobCreate(BaseModel):
    # Unknown fields (job_number, status, created_by, ...) are rejected with 422.
    model_config = ConfigDict(extra="forbid")

    customer_id: ResourceId
    service_id: ResourceId
    title: JobTitle
    description: JobDescription | None = None
    due_date: DueDate | None = None
    # One of this customer's vehicles (e.g. for RTO or insurance services).
    vehicle_id: ResourceId | None = None
    # For a service with types: the name of the chosen one (required then).
    service_type: (
        Annotated[
            str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)
        ]
        | None
    ) = None
    # For a type with choices inside it: the name of the chosen one.
    service_option: (
        Annotated[
            str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)
        ]
        | None
    ) = None
    # For a type whose fee is for each person: how many people.
    people_count: Annotated[int, Field(ge=1, le=MAX_PEOPLE)] | None = None


class JobUpdate(BaseModel):
    """Partial update: title, description, due_date and the vehicle
    (null unlinks it)."""

    model_config = ConfigDict(extra="forbid")

    title: JobTitle | None = None
    description: JobDescription | None = None
    due_date: DueDate | None = None
    vehicle_id: ResourceId | None = None

    @model_validator(mode="after")
    def title_not_null(self) -> "JobUpdate":
        if "title" in self.model_fields_set and self.title is None:
            raise ValueError("title cannot be null")
        return self


# Statuses in which a job is still being worked on (gathering documents).
DOCUMENT_STAGES = (JobStatus.PENDING.value,)


class Readiness(StrEnum):
    """Job list filter by document progress. Only pending jobs match. The
    document checklist is informational: it never blocks completing a job."""

    MISSING_DOCUMENTS = "missing_documents"  # a required one is missing or rejected
    NEEDS_REVIEW = "needs_review"  # a document waits for a person to check it
    PROCESSING = "processing"  # OCR is still reading a document
    # Pending, and every required document is verified (or received where
    # no check is needed): ready to submit to the department.
    READY_TO_SUBMIT = "ready_to_submit"


class DueFilter(StrEnum):
    """Open jobs by due date, in the centre's calendar (Asia/Kolkata)."""

    OVERDUE = "overdue"
    TODAY = "today"


class PaymentFilter(StrEnum):
    """Job list filter by money (received payments against active fees).
    Cancelled jobs match only ``overpaid``: whatever was received for one is
    to be given back (audit, 29 Dec 2026)."""

    DUE = "due"  # something is still to be paid (completed jobs included)
    PAID = "paid"  # fees fully paid
    # Money to give back: paid more than the fees (fees lowered later), or
    # anything received on a job that was cancelled. An admin voids the
    # payment once the money is returned.
    OVERPAID = "overpaid"


class JobSort(StrEnum):
    NEWEST = "newest"  # newest first (default)
    URGENCY = "urgency"  # earliest due date first, then oldest; no date last


class DocumentProgress(BaseModel):
    """Required checklist documents of the job, by state."""

    required_total: int
    # Required items that are done: verified, or received where no check is
    # needed.
    verified: int
    to_review: int
    processing: int
    rejected: int
    missing: int
    # Every required document is verified, or received where no check is
    # needed (same as the checklist's ``complete``). Informational only.
    complete: bool


class CustomerRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    phone: str | None


class ServiceRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    code: str


class JobVehicleRef(BaseModel):
    id: int
    registration_number: str


class AssigneeRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str


class JobRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    job_number: str
    title: str
    description: str | None
    status: str
    due_date: date | None
    created_by: int | None
    created_at: datetime
    customer: CustomerRef
    # Nullable only for legacy rows; jobs created through the API always have one.
    service: ServiceRef | None
    # People currently assigned to the job.
    assignees: list[AssigneeRef]
    # Statuses the job can move to next with POST /jobs/{id}/status.
    # Cancelling (admins only) is separate and possible while not final.
    allowed_next_statuses: list[JobStatus]
    # The remark of the job's latest update (POST /jobs/{id}/updates).
    latest_remark: str | None = None
    # When to follow up on a pending job; null once completed or cancelled.
    follow_up_at: datetime | None = None
    # Pending and its follow-up time has come.
    follow_up_due: bool = False
    # Always returned; optional only so older clients' schemas stay valid.
    document_progress: DocumentProgress | None = None
    # Fees, received payments and balance; always returned.
    payment_summary: PaymentSummary | None = None
    # The vehicle the job is for, if any.
    vehicle: JobVehicleRef | None = None
    # How many people the job is for, when its fee is for each person.
    people_count: int | None = None


class JobListResponse(BaseModel):
    items: list[JobRead]
    total: int
    page: int
    page_size: int
    total_pages: int


class AssignmentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: ResourceId


class AssignmentRead(BaseModel):
    id: int
    user: AssigneeRef
    assigned_by: AssigneeRef
    assigned_at: datetime
    unassigned_by: AssigneeRef | None
    unassigned_at: datetime | None


class StatusChangeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: JobStatus
    reason: Reason | None = None
    # Deprecated and ignored (12 Dec 2026): there is no submit step and the
    # document checklist no longer blocks anything. Kept so older clients'
    # requests are still accepted.
    override_document_check: bool = Field(default=False, deprecated=True)


class CancelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason


class StatusHistoryRead(BaseModel):
    id: int
    old_status: JobHistoryStatus | None
    new_status: JobHistoryStatus
    changed_by: AssigneeRef | None
    reason: str | None
    changed_at: datetime


# ---------- remarks and follow-ups (client Phase 4) ----------


class JobUpdateOutcome(StrEnum):
    FOLLOW_UP = "follow_up"  # keep (or reopen) the job pending; follow up later
    END_SERVICE = "end_service"  # the service is done: the job is completed


Remark = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)
]


class JobUpdateCreate(BaseModel):
    """A remark on the job and what happens next.

    ``follow_up``: the job is (or becomes again) pending, to be followed up
    at ``follow_up_at`` if given (in the future, at most a year ahead),
    otherwise on the job's due date (10:00 in the centre's time zone) if
    that is still ahead, otherwise 24 hours from now. ``end_service``: the job is
    completed; ``follow_up_at`` must not be given."""

    model_config = ConfigDict(extra="forbid")

    remark: Remark
    outcome: JobUpdateOutcome
    follow_up_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def follow_up_time_only_for_follow_up(self) -> "JobUpdateCreate":
        if self.outcome == JobUpdateOutcome.END_SERVICE and self.follow_up_at:
            raise ValueError("follow_up_at is only for the follow_up outcome")
        return self


class JobUpdateRead(BaseModel):
    id: int
    job_id: int
    remark: str
    outcome: JobUpdateOutcome
    # The follow-up time set by this update (null for end_service).
    follow_up_at: datetime | None
    created_by: AssigneeRef | None
    created_at: datetime
