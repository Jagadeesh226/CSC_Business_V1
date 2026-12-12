"""Customers who still owe money (GET /dues)."""

from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel


class DueJob(BaseModel):
    """A job that still owes money: the same figures as its payment summary."""

    id: int
    job_number: str
    title: str
    # The name the service had when the job was created.
    service_name: str | None
    status: str
    created_at: datetime
    fees_total: Decimal
    paid: Decimal
    # fees_total - paid; always above zero here.
    balance: Decimal


class CustomerDues(BaseModel):
    id: int
    name: str
    # Kept for older clients: now the full number, as in the customer list
    # (owner decision, 12 Dec 2026: nothing masked).
    phone_masked: str | None
    total_due: Decimal
    job_count: int
    # Oldest first.
    jobs: list[DueJob]


class DuesListResponse(BaseModel):
    # Customers on this page, most owed first.
    items: list[CustomerDues]
    # Customers matching the filters (for paging). Always equal to
    # customer_count by design: both count the customers who owe money and
    # match the filters; total is kept for the list paging convention.
    total: int
    page: int
    page_size: int
    total_pages: int
    # Across all pages, for what the viewer may see.
    customer_count: int
    total_due: Decimal
