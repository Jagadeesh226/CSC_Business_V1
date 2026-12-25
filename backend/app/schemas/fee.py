from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from app.schemas.job import AssigneeRef


class FeeType(StrEnum):
    """Matches the ck_job_fees_fee_type database constraint (client Phase 4,
    owner decision 12 Dec 2026; the former service and third_party types
    became expense)."""

    # The centre's own service charge plus any third-party cost.
    EXPENSE = "expense"
    # The government department's fee, kept apart because it can change.
    DEPARTMENT = "department"


# Printed on receipts issued from 13 Dec 2026 (frozen in their snapshot).
FEE_TYPE_LABELS = {
    FeeType.EXPENSE.value: "Expense",
    FeeType.DEPARTMENT.value: "Department",
}


# Matches job_fees.amount NUMERIC(12, 2); fees are positive amounts in rupees.
# Normalised to exactly two decimal places ("1E+2" -> 100.00), so the API,
# the database and the audit log all show the same value.
Amount = Annotated[
    Decimal,
    Field(gt=0, max_digits=12, decimal_places=2),
    AfterValidator(lambda v: v.quantize(Decimal("0.01"))),
]
AmountOrZero = Annotated[
    Decimal,
    Field(ge=0, max_digits=12, decimal_places=2),
    AfterValidator(lambda v: v.quantize(Decimal("0.01"))),
]
# Optional (owner decision, 23 Dec 2026): blank is stored as "".
FeeDescription = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=500)
]


class FeeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fee_type: FeeType
    description: FeeDescription = ""
    amount: Amount


class FeeUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fee_type: FeeType | None = None
    description: FeeDescription | None = None
    amount: Amount | None = None

    @model_validator(mode="after")
    def no_nulls(self) -> "FeeUpdate":
        for field in self.model_fields_set:
            if getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null")
        return self


class FeeRead(BaseModel):
    id: int
    fee_type: FeeType
    description: str
    amount: Decimal
    created_by: AssigneeRef | None
    created_at: datetime
    deleted_by: AssigneeRef | None
    deleted_at: datetime | None


class FeeTotals(BaseModel):
    expense: Decimal
    department: Decimal
    total: Decimal


class FeeListResponse(BaseModel):
    items: list[FeeRead]
    # Totals of fees that have not been removed.
    totals: FeeTotals
