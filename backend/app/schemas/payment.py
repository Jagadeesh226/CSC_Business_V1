import re
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, ConfigDict, StringConstraints, model_validator
from pydantic_core import PydanticCustomError

from app.schemas.fee import Amount
from app.schemas.job import AssigneeRef, Reason
from app.schemas.money import PaymentState, PaymentSummary  # noqa: F401 (re-exported)


class PaymentMethod(StrEnum):
    """Every type a saved payment can have (the ck_payments_method database
    constraint). New payments take only the types in NewPaymentMethod."""

    CASH = "cash"
    UPI = "upi"
    CARD = "card"
    BANK_TRANSFER = "bank_transfer"
    CHEQUE = "cheque"
    OTHER = "other"


class NewPaymentMethod(StrEnum):
    """The types staff can record (owner rule, 25 Dec 2026)."""

    CASH = "cash"
    UPI = "upi"
    CARD = "card"


class PaymentStatus(StrEnum):
    RECEIVED = "received"
    VOIDED = "voided"  # an admin cancelled it; its receipt is cancelled


Reference = Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)]
Notes = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]

# Owner rule (6 Dec 2026): the reference's shape depends on the method.
# Spaces and dashes are removed first, then the value is checked and stored
# in that normalised form (letters upper-case). For cash it is optional, any
# text up to 100 characters.
# Checked in a validator, not a schema pattern, so the published API
# contract does not change.
_SEPARATORS = re.compile(r"[\s-]+")
_REFERENCE_RULES: dict[NewPaymentMethod, tuple[re.Pattern[str], str]] = {
    NewPaymentMethod.UPI: (
        re.compile(r"[0-9]{12}"),
        "A UPI transaction ID must be exactly 12 digits.",
    ),
    NewPaymentMethod.CARD: (
        re.compile(r"[A-Z0-9]{6}"),
        "A card approval code must be exactly 6 letters or digits.",
    ),
}


def normalise_reference(method: NewPaymentMethod, value: str) -> str:
    """The stored form of a non-empty reference. A wrong shape is a 422 whose
    message is exactly the rule (no "Value error, " prefix)."""
    rule = _REFERENCE_RULES.get(method)
    if rule is None:
        return value
    pattern, message = rule
    cleaned = _SEPARATORS.sub("", value).upper()
    if not pattern.fullmatch(cleaned):
        raise PydanticCustomError("reference_format", message)
    return cleaned


class PaymentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    amount: Amount
    method: NewPaymentMethod
    # UPI transaction ID or card approval code; required unless paid in cash.
    reference_number: Reference | None = None
    notes: Notes | None = None
    # A UPI transaction ID that another payment has already is refused (409,
    # reference_used) unless the person says it is right: one transfer can
    # pay for two jobs.
    allow_used_reference: bool = False

    @model_validator(mode="after")
    def reference_unless_cash(self) -> "PaymentCreate":
        if not self.reference_number:
            self.reference_number = None
        if self.method != NewPaymentMethod.CASH and not self.reference_number:
            raise ValueError("A transaction reference is required unless paid in cash.")
        if self.reference_number:
            self.reference_number = normalise_reference(
                self.method, self.reference_number
            )
        if not self.notes:
            self.notes = None
        return self


class PaymentConflict(BaseModel):
    detail: str
    # True: the UPI transaction ID is on another payment. Nothing was
    # recorded; send allow_used_reference (and the same Idempotency-Key) to
    # record it all the same.
    reference_used: bool = False


class VoidRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason


class ReceiptRead(BaseModel):
    id: int
    receipt_number: str
    issued_at: datetime
    issued_by: AssigneeRef | None
    # Cancelled when its payment was voided; the number is never reused.
    cancelled: bool
    cancelled_at: datetime | None
    cancel_reason: str | None


class PaymentRead(BaseModel):
    id: int
    job_id: int
    amount: Decimal
    method: PaymentMethod
    reference_number: str | None
    notes: str | None
    status: PaymentStatus
    received_at: datetime
    recorded_by: AssigneeRef | None
    voided_at: datetime | None
    voided_by: AssigneeRef | None
    void_reason: str | None
    receipt: ReceiptRead | None
    # The job's balance left after this payment, from its receipt; null
    # when it has no receipt. Always returned; optional for older clients.
    balance_after: Decimal | None = None


class PaymentWithSummary(PaymentRead):
    # The job's payment position after this change.
    summary: PaymentSummary


class PaymentRecorded(PaymentWithSummary):
    # True when this answers a repeat of an earlier request (same
    # Idempotency-Key): nothing new was recorded.
    replayed: bool


class PaymentListResponse(BaseModel):
    items: list[PaymentRead]
    summary: PaymentSummary
