from datetime import date, datetime
from enum import StrEnum
from typing import Annotated
from zoneinfo import ZoneInfo

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    StringConstraints,
    model_serializer,
    model_validator,
)

from app.core.vehicle_numbers import normalize
from app.schemas.customer import Phone
from app.schemas.job import AssigneeRef, ResourceId


class VehicleCategory(StrEnum):
    TWO_WHEELER = "two_wheeler"
    PRIVATE_FOUR_WHEELER = "private_four_wheeler"
    COMMERCIAL = "commercial"
    OTHER = "other"


class ExpiryType(StrEnum):
    INSURANCE = "insurance"
    PUCC = "pucc"
    FITNESS = "fitness"
    TAX = "tax"
    PERMIT = "permit"
    NATIONAL_PERMIT = "national_permit"


class ValueSource(StrEnum):
    MANUAL = "manual"  # typed by staff
    DOCUMENT = "document"  # read from a document (OCR, confirmed)
    # Recorded by the VAHAN lookup, removed on 12 Dec 2026 (owner
    # decision): only older history rows carry it.
    LOOKUP = "lookup"


def clean_registration(value: str) -> str:
    key = normalize(value)
    if not 4 <= len(key) <= 15:
        raise ValueError("A registration number has 4 to 15 letters and digits.")
    if not (any(c.isalpha() for c in key) and any(c.isdigit() for c in key)):
        raise ValueError("A registration number has both letters and digits.")
    # Shown as typed, with spacing tidied (fits the 20-character column).
    shown = " ".join(value.upper().split())
    return shown if len(shown) <= 20 else key


def clean_identifier(value: str) -> str:
    key = normalize(value)
    # At least 6 (kept from when lists showed only the last 4).
    if not 6 <= len(key) <= 25:
        raise ValueError("Use 6 to 25 letters and digits.")
    return key


Registration = Annotated[
    str, StringConstraints(max_length=30), AfterValidator(clean_registration)
]
Identifier = Annotated[
    str, StringConstraints(max_length=40), AfterValidator(clean_identifier)
]
OwnerName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
VehicleClass = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
Authority = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)
]
ShortText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)
]


# A year typed with two digits arrives as 0026 (audit, 29 Dec 2026).
EARLIEST_REGISTRATION = date(1950, 1, 1)
EARLIEST_EXPIRY = date(1950, 1, 1)
LATEST_EXPIRY = date(2099, 12, 31)


def _check_registration_date(value: date) -> date:
    if value > datetime.now(ZoneInfo("Asia/Kolkata")).date():
        raise ValueError("The registration date cannot be in the future.")
    if value < EARLIEST_REGISTRATION:
        raise ValueError("Check the year of the registration date.")
    return value


def _check_expiry_date(value: date) -> date:
    if not EARLIEST_EXPIRY <= value <= LATEST_EXPIRY:
        raise ValueError("Check the year of the date.")
    return value


RegistrationDate = Annotated[date, AfterValidator(_check_registration_date)]
ExpiryDate = Annotated[date, AfterValidator(_check_expiry_date)]


class VehicleDetails(BaseModel):
    """Registration details (all optional; null clears one on update)."""

    vehicle_class: VehicleClass | None = None
    fuel_type: ShortText | None = None
    registration_date: RegistrationDate | None = None
    registering_authority: Authority | None = None
    emission_norm: ShortText | None = None
    hypothecated: bool | None = None
    vehicle_status: ShortText | None = None


DETAIL_FIELDS = tuple(VehicleDetails.model_fields)


class VehicleCreate(VehicleDetails):
    model_config = ConfigDict(extra="forbid")

    customer_id: ResourceId
    registration_number: Registration
    category: VehicleCategory
    owner_name: OwnerName | None = None
    chassis_number: Identifier | None = None
    engine_number: Identifier | None = None
    # Reminder number, when it is not the customer's own phone.
    contact_phone: Phone | None = None
    # Admins only; an employee's new vehicle is assigned to them.
    assigned_to: ResourceId | None = None
    # Validity dates to record with the vehicle (e.g. kept from the
    # document it was filled from), by type. Recorded exactly as a date set
    # by hand: history, reminders, audit. Source 'document' when it is the
    # date read from ``document_read_id``'s document, else 'manual'.
    expiries: dict[ExpiryType, ExpiryDate] | None = None
    # Optional: a vehicle document read with POST /document-reads
    # (document_type 'vehicle' or a vehicle kind). It becomes the
    # customer's document, linked to the vehicle. Sending the same request
    # again returns the same vehicle.
    document_read_id: ResourceId | None = None


class VehicleUpdate(VehicleDetails):
    """Partial update. Owner name, chassis, engine, contact phone and the
    registration details can be cleared with null. Admins only: customer_id (ownership transfer),
    assigned_to and is_active."""

    model_config = ConfigDict(extra="forbid")

    registration_number: Registration | None = None
    category: VehicleCategory | None = None
    owner_name: OwnerName | None = None
    chassis_number: Identifier | None = None
    engine_number: Identifier | None = None
    contact_phone: Phone | None = None
    customer_id: ResourceId | None = None
    assigned_to: ResourceId | None = None
    is_active: bool | None = None

    @model_validator(mode="after")
    def required_not_null(self) -> "VehicleUpdate":
        for field in ("registration_number", "category", "customer_id", "is_active"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null")
        return self


class ExpirySet(BaseModel):
    """Set (or clear, with null) the current date of one expiry type."""

    model_config = ConfigDict(extra="forbid")

    valid_until: ExpiryDate | None
    # A customer document this date was read from (e.g. the policy).
    document_id: ResourceId | None = None


class ExpiryRead(BaseModel):
    expiry_type: ExpiryType
    valid_until: date | None
    # Days from today (centre's calendar); negative once expired.
    days_left: int | None
    source: ValueSource
    source_document_id: int | None
    recorded_by: AssigneeRef | None
    recorded_at: datetime


class VehicleCustomerRef(BaseModel):
    id: int
    name: str
    # Reminders go to this number when the vehicle has no contact_phone.
    phone: str | None = None


class VehicleRead(BaseModel):
    id: int
    customer: VehicleCustomerRef
    registration_number: str
    category: VehicleCategory
    owner_name: str | None
    # Full numbers (owner decision, 12 Dec 2026: nothing is masked).
    chassis_number: str | None
    engine_number: str | None
    identifiers_masked: bool  # always false now; kept for older clients
    assigned_to: AssigneeRef | None
    contact_phone: str | None
    contact_phone_source: ValueSource | None
    # Registration details, read from the RC or a vehicle status
    # screenshot (applied when a person accepts them); null when not known.
    vehicle_class: str | None = None
    fuel_type: str | None = None
    registration_date: date | None = None
    registering_authority: str | None = None
    emission_norm: str | None = None
    hypothecated: bool | None = None
    vehicle_status: str | None = None
    is_active: bool
    created_at: datetime
    updated_at: datetime
    # Current date per type that has one recorded.
    expiries: list[ExpiryRead]
    # Only in the response to POST /vehicles with document_read_id, and only
    # when the number read from that document differs from
    # registration_number: warn "The document says <this>; you typed
    # <registration_number>". The document is then not linked as this
    # vehicle's: its dates were recorded as typed and its reading waits in
    # the vehicle readings queue. Left out otherwise.
    document_registration_number: str | None = None

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        data = handler(self)
        if data.get("document_registration_number") is None:
            data.pop("document_registration_number", None)
        return data


class VehicleListResponse(BaseModel):
    items: list[VehicleRead]
    total: int
    page: int
    page_size: int
    total_pages: int


class ExpiryHistoryResponse(BaseModel):
    expiry_type: ExpiryType
    items: list[ExpiryRead]  # newest first
