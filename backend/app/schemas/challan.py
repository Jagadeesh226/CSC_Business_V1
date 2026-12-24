"""e-Challan checks (View challan on a vehicle)."""

from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, StringConstraints

from app.schemas.job import AssigneeRef


class ChallanCheckStatus(StrEnum):
    STARTING = "starting"  # opening the site
    WAITING_CAPTCHA = "waiting_captcha"  # a person must type the CAPTCHA
    CHECKING = "checking"  # answer sent; reading the result
    DONE = "done"  # pending challans found (items)
    NO_RECORDS = "no_records"  # the site has no challans for the vehicle
    FAILED = "failed"  # see message
    EXPIRED = "expired"  # CAPTCHA not answered within 5 minutes


class ChallanPaymentKind(StrEnum):
    STATUS = "status"  # the site shows a message (payment_text)
    VERIFY = "verify"  # an online payment was started and is not confirmed
    PAYABLE = "payable"  # it can be paid online on the site


class ChallanPaymentStatus(StrEnum):
    STARTING = "starting"  # going through the site's payment steps
    READY = "ready"  # the payment page is ready for a person
    FAILED = "failed"  # see message


class ChallanPaymentRead(BaseModel):
    """Being taken to the page where a person pays a challan. Whether it was
    paid is not known here; checking the challans again shows that."""

    id: int
    challan_no: str
    status: ChallanPaymentStatus
    message: str | None
    amount: Decimal
    # When ready: what the Goa payment page asks for, and that page with
    # both already filled in (null when it has no such address).
    echallan_no: str | None
    payment_url: str | None
    created_at: datetime


class ChallanItemRead(BaseModel):
    id: int
    challan_no: str
    challan_date: datetime | None
    state: str | None
    department: str | None
    office: str | None
    amount: Decimal | None
    status: str | None
    # Pictures the site had for this challan, and whether they are still
    # kept (they are removed after 7 days).
    picture_count: int
    pictures_available: bool
    # What the site shows under "Payment". Null when it was not read.
    payment_kind: ChallanPaymentKind | None = None
    payment_text: str | None = None
    # POST .../payment can prepare the payment page for this challan.
    can_prepare_payment: bool = False


class ChallanCheckSummary(BaseModel):
    id: int
    vehicle_id: int
    registration_number: str
    status: ChallanCheckStatus
    message: str | None
    total_count: int | None
    total_amount: Decimal | None
    checked_at: datetime | None
    created_at: datetime
    requested_by: AssigneeRef | None


class ChallanCheckRead(ChallanCheckSummary):
    tries: int
    max_tries: int
    # True while GET .../captcha has a picture for a person to read.
    captcha_waiting: bool
    # Changes with every new CAPTCHA picture (reload it when it changes).
    captcha_version: int
    captcha_expires_at: datetime | None
    items: list[ChallanItemRead]


class ChallanAnswer(BaseModel):
    """What the person read in the CAPTCHA picture (case-sensitive)."""

    captcha: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=6, pattern=r"^[A-Za-z0-9]+$"
        ),
    ]
