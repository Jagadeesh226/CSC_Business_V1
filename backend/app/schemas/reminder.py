from datetime import date, datetime
from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, ConfigDict, StringConstraints

from app.schemas.job import AssigneeRef, Reason

EXPIRY_LABELS = {
    "insurance": "Insurance",
    "pucc": "PUCC",
    "fitness": "Fitness",
    "tax": "Road tax",
    "permit": "Permit",
    "national_permit": "National permit",
}


class ReminderStatus(StrEnum):
    PENDING = "pending"  # open, but no WhatsApp number yet
    READY_TO_SEND = "ready_to_send"  # open, with a WhatsApp link
    OPEN = "open"  # filter only: pending or ready_to_send
    DONE = "done"  # the employee contacted the customer
    DISMISSED = "dismissed"  # closed without contact, with a reason
    # the date changed, or a later stage (10 or 5 days) replaced it
    SUPERSEDED = "superseded"


class ExpiryBucket(StrEnum):
    EXPIRED = "expired"
    DAYS_0_7 = "0_7"
    DAYS_8_15 = "8_15"
    DAYS_16_30 = "16_30"
    OVER_30 = "over_30"


class ReminderVehicleRef(BaseModel):
    id: int
    registration_number: str
    customer_id: int
    customer_name: str
    assigned_to: AssigneeRef | None


class ReminderRead(BaseModel):
    id: int
    vehicle: ReminderVehicleRef
    expiry_type: str
    valid_until: date
    # Which reminder this is: 20, 10 or 5 days before valid_until. Always
    # returned; optional only so older clients' schemas stay valid.
    stage: int | None = None
    days_left: int
    status: ReminderStatus
    # Opens WhatsApp with the message filled in (every open expiry of the
    # vehicle); nothing is sent automatically. Null when no valid Indian
    # mobile number is known, or once closed.
    whatsapp_link: str | None
    created_at: datetime
    closed_at: datetime | None
    closed_by: AssigneeRef | None
    close_reason: str | None


class ReminderListResponse(BaseModel):
    items: list[ReminderRead]
    total: int
    page: int
    page_size: int
    total_pages: int


Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]


class DoneRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: Note | None = None


class DismissRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason


class ExpiryListItem(BaseModel):
    vehicle_id: int
    registration_number: str
    customer_id: int
    customer_name: str
    expiry_type: str
    valid_until: date
    days_left: int
    bucket: ExpiryBucket
    whatsapp_link: str | None


class ExpiryListResponse(BaseModel):
    as_of: date  # the centre's date (Asia/Kolkata)
    # Count per bucket, for the filters chosen (type, access).
    counts: dict[ExpiryBucket, int]
    items: list[ExpiryListItem]
    total: int
    page: int
    page_size: int
    total_pages: int


class NotificationRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    # vehicle_expiry, job_assigned, ocr_failed, task_failed,
    # export_ready, export_failed, birthdays, follow_up_due,
    # vehicle_reading_mismatch (a vehicle status screenshot matched no
    # vehicle; document_id links it), target_reached, bonus_given and paid
    # (the employee's own), bonus_due (admins), electricity_bill_due
    kind: str
    reminder_id: int | None
    # Phase 5.1: what it is about, for a link (unset ones are null).
    job_id: int | None = None
    document_id: int | None = None
    report_export_id: int | None = None
    electricity_bill_id: int | None = None
    task_type: str | None = None
    # How many times it happened (task failures in the same hour).
    occurrences: int = 1
    title: str
    body: str
    created_at: datetime
    read_at: datetime | None


class NotificationListResponse(BaseModel):
    items: list[NotificationRead]
    unread: int
    total: int
    page: int
    page_size: int
    total_pages: int


class MarkedResponse(BaseModel):
    marked: int  # how many notifications became read
