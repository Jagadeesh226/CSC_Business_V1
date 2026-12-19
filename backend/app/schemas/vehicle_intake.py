from datetime import datetime
from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.schemas.job import MAX_DB_INT, AssigneeRef


class IntakeStatus(StrEnum):
    APPLIED = "applied"  # vehicle created or filled; nothing to check
    NO_CHANGES = "no_changes"  # the vehicle already had these values
    NEEDS_CHECK = "needs_check"  # some fields wait for a person
    CONFLICT = "conflict"  # registration used by another customer's vehicle
    RESOLVED = "resolved"  # a person finished it
    # A vehicle status screenshot whose vehicle number is not the vehicle's
    # (the job's vehicle, or one of the customer's): nothing can be applied.
    MISMATCH = "mismatch"


class IntakeKind(StrEnum):
    """What was read: the document type's vehicle role."""

    REGISTRATION_CERTIFICATE = "registration_certificate"
    VEHICLE_STATUS_SCREENSHOT = "vehicle_status_screenshot"
    # Vehicle documents with a validity date (client request, 14 Dec 2026),
    # by the catalogue type's code: they propose that date (and nothing
    # else) for the vehicle with their number, like a screenshot.
    INSURANCE = "insurance"
    PUC = "puc"
    PERMIT = "permit"
    FITNESS = "fitness"
    TAX_RECEIPT = "tax_receipt"


class IntakeField(StrEnum):
    REGISTRATION_NUMBER = "registration_number"
    OWNER_NAME = "owner_name"
    CHASSIS_NUMBER = "chassis_number"
    ENGINE_NUMBER = "engine_number"
    # Client Phase 5: the RC's class, fuel and registration date ...
    VEHICLE_CLASS = "vehicle_class"
    FUEL_TYPE = "fuel_type"
    REGISTRATION_DATE = "registration_date"
    # ... and what a vehicle status screenshot shows. Dates are YYYY-MM-DD
    # (DD-MM-YYYY and DD-Mon-YYYY are accepted), hypothecated "yes"/"no".
    REGISTERING_AUTHORITY = "registering_authority"
    EMISSION_NORM = "emission_norm"
    HYPOTHECATED = "hypothecated"
    VEHICLE_STATUS = "vehicle_status"
    FITNESS_VALID_UNTIL = "fitness_valid_until"
    TAX_VALID_UNTIL = "tax_valid_until"
    INSURANCE_VALID_UNTIL = "insurance_valid_until"
    PUCC_VALID_UNTIL = "pucc_valid_until"
    PERMIT_VALID_UNTIL = "permit_valid_until"
    NATIONAL_PERMIT_VALID_UNTIL = "national_permit_valid_until"


class IntakeCheckField(BaseModel):
    key: str
    # missing | low_confidence | invalid | unusual_length (chassis not 17)
    reason: str
    # What OCR read, in full.
    read_value: str | None


class IntakePendingChange(BaseModel):
    key: str
    current: str | None
    proposed: str | None


class IntakeVehicleRef(BaseModel):
    id: int
    registration_number: str
    customer_id: int


class IntakeRead(BaseModel):
    document_id: int
    document_version: int
    kind: IntakeKind = IntakeKind.REGISTRATION_CERTIFICATE
    status: IntakeStatus
    # Why nothing can be applied (status mismatch); null otherwise.
    message: str | None = None
    vehicle: IntakeVehicleRef | None
    check_fields: list[IntakeCheckField]
    pending_changes: list[IntakePendingChange]
    values_masked: bool  # always false now; kept for older clients
    created_at: datetime
    resolved_by: AssigneeRef | None
    resolved_at: datetime | None


Value = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]


class IntakeResolve(BaseModel):
    """The person's answer: values for doubtful fields (null leaves a field
    empty), and whether readings that differ from the vehicle replace the
    current values."""

    model_config = ConfigDict(extra="forbid")

    values: dict[IntakeField, Value | None] = Field(default_factory=dict)
    # Every pending change replaces the vehicle's value.
    accept_changes: bool = False
    # Or only these (pending changes, or fields that waited for a value and
    # replace one already on the vehicle). A vehicle status screenshot
    # applies only what is accepted here or with accept_changes.
    accept_fields: list[IntakeField] = Field(default_factory=list, max_length=30)
    # The version the person reviewed (review 6.3 H2). If a newer version
    # was uploaded meanwhile the request is refused with 409, so values
    # read from one version are never confirmed for another. Optional for
    # older clients.
    document_version: int | None = Field(default=None, ge=1, le=MAX_DB_INT)
