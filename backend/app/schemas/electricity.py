"""Electricity bills looked up on the Goa electricity payment site."""

from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints

ContractAccount = Annotated[
    str, StringConstraints(strip_whitespace=True, pattern=r"^[0-9]{11}$")
]


class LookupStatus(StrEnum):
    PENDING = "pending"  # the site is being asked: ask again shortly
    DONE = "done"
    FAILED = "failed"  # see failure_reason


class BillState(StrEnum):
    TO_PAY = "to_pay"  # not marked as paid, soonest due date first
    PAID = "paid"
    ALL = "all"


class ElectricityLookupCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The contract account number printed on the bill (11 digits).
    contract_account: ContractAccount


class BillDetail(BaseModel):
    """One thing the site shows about the bill, with the site's label.
    ``value`` is its text; an amount is a plain decimal and a date is
    YYYY-MM-DD when ``kind`` says so."""

    key: str
    label: str
    kind: Literal["text", "amount", "date"]
    value: str


class ElectricityBillSummary(BaseModel):
    id: int
    contract_account: str
    name: str | None
    bill_no: str | None
    amount: Decimal | None
    bill_date: date | None
    # null: the site gave none that could be read, so nobody is reminded.
    due_date: date | None
    # Days from today to the due date; below zero once it has passed.
    days_left: int | None
    paid_at: datetime | None
    created_by_name: str
    created_at: datetime
    # When the site last gave these details.
    checked_at: datetime


class ElectricityBillRead(ElectricityBillSummary):
    details: list[BillDetail]
    paid_by_name: str | None
    # Whether the viewer may take it off the list.
    can_remove: bool


class ElectricityLookupRead(BaseModel):
    id: int
    status: LookupStatus
    contract_account: str
    failure_reason: str | None
    # Set when done.
    bill: ElectricityBillRead | None


class ElectricityBillUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # true: the bill has been paid, so its reminders stop.
    paid: bool


class ElectricityBillList(BaseModel):
    items: list[ElectricityBillSummary]
    total: int
    page: int
    page_size: int
    total_pages: int
