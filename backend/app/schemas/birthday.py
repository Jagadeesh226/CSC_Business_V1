from datetime import date, datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints

from app.schemas.job import AssigneeRef

GREETING_MAX_LENGTH = 500
NAME_PLACEHOLDER = "{name}"


def _has_name(value: str) -> str:
    if NAME_PLACEHOLDER not in value:
        raise ValueError("The greeting must contain {name}.")
    return value


GreetingText = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=GREETING_MAX_LENGTH
    ),
    AfterValidator(_has_name),
]


class BirthdayGreetingRead(BaseModel):
    """The WhatsApp birthday message; {name} becomes the customer's name."""

    template: str
    # False while the default is used (an admin never changed it).
    is_default: bool
    updated_at: datetime | None
    updated_by: AssigneeRef | None


class BirthdayGreetingUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    template: GreetingText


class BirthdayCustomer(BaseModel):
    id: int
    name: str
    phone: str | None
    date_of_birth: date
    # The age the customer turns on that date.
    age: int
    # wa.me click-to-chat link with the greeting filled in; null when the
    # customer has no valid Indian mobile number. Opening it sends nothing.
    whatsapp_url: str | None


class BirthdayListResponse(BaseModel):
    on: date
    items: list[BirthdayCustomer]
