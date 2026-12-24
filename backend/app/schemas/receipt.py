from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum

from pydantic import BaseModel

from app.schemas.job import AssigneeRef
from app.schemas.payment import PaymentMethod


class ReceiptStatus(StrEnum):
    ISSUED = "issued"
    CANCELLED = "cancelled"  # its payment was voided; the number stays


class SnapshotCustomer(BaseModel):
    id: int
    name: str
    # Full number on receipts issued from 12 Dec 2026 (owner decision:
    # nothing masked); older receipts keep the masked number they printed.
    phone: str | None


class SnapshotJob(BaseModel):
    id: int
    job_number: str
    title: str
    service_name: str | None


# Snapshot values are plain strings, not enums: a receipt issued before a
# fee type or method is renamed must still load and print.


class SnapshotFee(BaseModel):
    fee_type: str
    # The printed label ("Expense", "Department"), frozen on receipts issued
    # from 13 Dec 2026. Older receipts have none: they print the label of
    # their fee type as it was then ("Service charge", "Third-party fee",
    # "Department fee").
    label: str | None = None
    description: str
    amount: Decimal


class ReceiptSnapshot(BaseModel):
    """What the receipt shows, frozen when it was issued."""

    customer: SnapshotCustomer
    job: SnapshotJob
    fees: list[SnapshotFee]
    fees_total: Decimal
    paid_before: Decimal
    amount: Decimal
    balance_after: Decimal
    method: str
    reference_number: str | None
    received_by: str


class ReceiptDetail(BaseModel):
    id: int
    receipt_number: str
    status: ReceiptStatus
    payment_id: int
    job_id: int
    customer_id: int
    issued_at: datetime
    issued_by: AssigneeRef | None
    cancelled_at: datetime | None
    cancel_reason: str | None
    # How many times the PDF was printed; every print after the first is
    # marked as a duplicate copy.
    print_count: int
    snapshot: ReceiptSnapshot
    amount_in_words: str


class ReceiptListItem(BaseModel):
    id: int
    receipt_number: str
    status: ReceiptStatus
    issued_at: datetime
    job_id: int
    job_number: str
    customer_id: int
    customer_name: str  # as printed on the receipt
    amount: Decimal
    method: PaymentMethod
    # The job's service (as on the receipt), the balance left after this
    # payment, from the receipt, and who issued it. Always returned; optional
    # for older clients.
    service_name: str | None = None
    balance_after: Decimal | None = None
    issued_by: AssigneeRef | None = None


class ReceiptListResponse(BaseModel):
    items: list[ReceiptListItem]
    total: int
    page: int
    page_size: int
    total_pages: int


class ReceiptFilters(BaseModel):
    """Search for GET /receipts (all optional, combined with AND)."""

    search: str | None = None
    customer_id: int | None = None
    job_id: int | None = None
    method: PaymentMethod | None = None
    status: ReceiptStatus | None = None
    issued_by: int | None = None  # admins only
    # Issue dates in the centre's calendar (Asia/Kolkata), inclusive.
    date_from: date | None = None
    date_to: date | None = None
