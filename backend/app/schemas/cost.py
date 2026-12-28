"""Other costs of the centre (client change, 28 Dec 2026): what an admin adds
besides salaries, for the profit report. Once on a day, or every month."""

import datetime as dt
from decimal import Decimal
from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, ConfigDict, StringConstraints, model_validator

from app.schemas.fee import Amount
from app.schemas.job import AssigneeRef
from app.schemas.performance import Month


class CostKind(StrEnum):
    # Counts on one day.
    ONCE = "once"
    # Counts every month, a little each day.
    MONTHLY = "monthly"


class CostWrite(BaseModel):
    """``once`` needs ``date``. ``monthly`` needs ``from_month``, and goes on
    until ``until_month`` (that month included), or until it is changed."""

    model_config = ConfigDict(extra="forbid")

    name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
    ]
    kind: CostKind
    # For ``monthly``: of each month.
    amount: Amount
    date: dt.date | None = None
    from_month: Month | None = None
    until_month: Month | None = None

    @model_validator(mode="after")
    def the_kind_says_when(self) -> "CostWrite":
        if self.kind is CostKind.ONCE:
            if self.date is None or self.from_month or self.until_month:
                raise ValueError("A cost that counts once needs a date, not months.")
        elif self.from_month is None or self.date is not None:
            raise ValueError("A monthly cost needs its first month, not a date.")
        elif self.until_month is not None and self.until_month < self.from_month:
            raise ValueError("The last month must be the first month or a later one.")
        return self


class CostRead(BaseModel):
    id: int
    name: str
    kind: CostKind
    amount: Decimal
    date: dt.date | None
    from_month: str | None
    until_month: str | None
    created_by: AssigneeRef
    created_at: dt.datetime
