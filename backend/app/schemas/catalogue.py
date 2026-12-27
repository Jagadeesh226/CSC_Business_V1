from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

# Upper-case codes such as AADHAAR, PAN_CARD, RC-RENEWAL. Input is trimmed and
# upper-cased before the pattern is checked, so "aadhaar" becomes "AADHAAR".
Code = Annotated[
    str,
    BeforeValidator(lambda v: v.strip().upper() if isinstance(v, str) else v),
    StringConstraints(pattern=r"^[A-Z0-9_-]{2,50}$"),
]
Name150 = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)
]
Name200 = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
Text5000 = Annotated[str, StringConstraints(strip_whitespace=True, max_length=5000)]
SortOrder = Annotated[int, Field(ge=0, le=10_000)]
Money = Annotated[
    Decimal,
    Field(ge=0, max_digits=12, decimal_places=2),
    AfterValidator(lambda v: v.quantize(Decimal("0.01"))),
]
ResourceId = Annotated[int, Field(gt=0, le=2**31 - 1)]


class _NoNulls(BaseModel):
    """Partial updates: a field may be omitted but not set to null."""

    _nullable: tuple[str, ...] = ()

    @model_validator(mode="after")
    def no_nulls(self):
        for field in self.model_fields_set:
            if field not in self._nullable and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null")
        return self


class CategoryTab(StrEnum):
    """Which screen tab a category (department) appears on."""

    DEPARTMENTS = "departments"
    RTO_VAHAN = "rto_vahan"  # Vehicles tab, "RTO Vahan" panel
    RTO_SARTHI = "rto_sarthi"  # Vehicles tab, "RTO Sarthi" panel
    VEHICLE_INSURANCE = "vehicle_insurance"  # Vehicles tab, "Vehicle Insurance"


class CatalogueSort(StrEnum):
    # default: the admin's order (category, then service sort_order, name).
    DEFAULT = "default"
    # popular: most jobs in the last 90 days first (cancelled jobs not
    # counted, centre-wide), then sort_order, name, id.
    POPULAR = "popular"


RECENT_JOB_DAYS = 90
RECENT_JOB_COUNT_HELP = (
    f"Jobs created in the last {RECENT_JOB_DAYS} days, cancelled jobs not "
    "counted; centre-wide (not limited to the viewer's jobs)."
)
LOGO_VERSION_HELP = (
    "Changes on every logo upload; null when there is no logo. Load the "
    "picture from .../logo?v=<logo_version>."
)


class CategoryRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    code: str
    tab: CategoryTab


class CategoryCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name150
    code: Code
    description: Text5000 | None = None
    sort_order: SortOrder = 0
    tab: CategoryTab = CategoryTab.DEPARTMENTS


class CategoryUpdate(_NoNulls):
    model_config = ConfigDict(extra="forbid")
    _nullable = ("description",)

    name: Name150 | None = None
    description: Text5000 | None = None
    is_active: bool | None = None
    sort_order: SortOrder | None = None
    tab: CategoryTab | None = None


class CategoryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    code: str
    description: str | None
    is_active: bool
    sort_order: int
    tab: CategoryTab
    logo_version: int | None = Field(description=LOGO_VERSION_HELP)
    recent_job_count: int = Field(
        # Only ACTIVE services count (owner decision, review N-3).
        description="Sum over the category's active services. " + RECENT_JOB_COUNT_HELP
    )


class ServiceFeeType(StrEnum):
    FIXED = "fixed"
    VARIABLE = "variable"


ChoiceName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)
]


def _unique_options(options: list[str]) -> list[str]:
    if len(options) != len({o.lower() for o in options}):
        raise ValueError("The choices inside a type must be unique.")
    return options


class ServiceTypeOption(BaseModel):
    """One kind a service comes in, such as "Family" for tenant verification."""

    model_config = ConfigDict(extra="forbid")

    name: ChoiceName
    note: (
        Annotated[
            str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
        ]
        | None
    ) = None
    per_person: bool = Field(
        default=False,
        description=(
            "The service fee is for each person: a new job of this type must "
            "say how many (people_count), and its fee is that many times the "
            "default_service_fee."
        ),
    )
    options: Annotated[
        list[ChoiceName], Field(max_length=20), AfterValidator(_unique_options)
    ] = Field(
        default=[],
        description=(
            "Choices inside this type, in the order shown. When there are any, "
            "a new job must name one (service_option) and its service is then "
            'called "<service>/<type>/<option>".'
        ),
    )


def _unique_type_names(types: list[ServiceTypeOption]) -> list[ServiceTypeOption]:
    names = [t.name.lower() for t in types]
    if len(names) != len(set(names)):
        raise ValueError("Type names must be unique.")
    return types


SERVICE_TYPES_HELP = (
    "The kinds this service comes in, in the order shown. When there are any, "
    "a new job must name one (service_type) and its service is then called "
    '"<service>/<type>".'
)
ServiceTypes = Annotated[
    list[ServiceTypeOption],
    Field(max_length=20, description=SERVICE_TYPES_HELP),
    AfterValidator(_unique_type_names),
]


class ServiceCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    category_id: ResourceId
    name: Name200
    code: Code
    description: Text5000 | None = None
    fee_type: ServiceFeeType = ServiceFeeType.FIXED
    default_service_fee: Money | None = None
    requires_vehicle: bool = False
    sort_order: SortOrder = 0
    types: ServiceTypes = []

    @model_validator(mode="after")
    def fixed_needs_fee(self) -> "ServiceCreate":
        if self.fee_type == ServiceFeeType.FIXED and self.default_service_fee is None:
            raise ValueError("A fixed-fee service needs a default_service_fee.")
        return self


class ServiceUpdate(_NoNulls):
    model_config = ConfigDict(extra="forbid")
    _nullable = ("description", "default_service_fee")

    category_id: ResourceId | None = None
    name: Name200 | None = None
    description: Text5000 | None = None
    fee_type: ServiceFeeType | None = None
    default_service_fee: Money | None = None
    requires_vehicle: bool | None = None
    is_active: bool | None = None
    sort_order: SortOrder | None = None
    types: ServiceTypes | None = None  # the whole list; [] removes them


class ServiceRead(BaseModel):
    id: int
    category: CategoryRef
    name: str
    code: str
    description: str | None
    fee_type: ServiceFeeType
    default_service_fee: Decimal | None
    requires_vehicle: bool
    is_active: bool
    sort_order: int
    logo_version: int | None = Field(description=LOGO_VERSION_HELP)
    recent_job_count: int = Field(description=RECENT_JOB_COUNT_HELP)
    # Always returned; optional for older clients.
    types: list[ServiceTypeOption] = Field(default=[], description=SERVICE_TYPES_HELP)


class Sensitivity(StrEnum):
    NORMAL = "normal"
    SENSITIVE = "sensitive"  # e.g. Aadhaar, PAN: stricter handling


class OcrField(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,49}$")]
    label: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
    ]
    # Marks identity numbers (Aadhaar/PAN). Owner decision (12 Dec 2026):
    # they are no longer masked anywhere; the flag stays for the record.
    sensitive: bool = False


def _unique_keys(fields: list[OcrField]) -> list[OcrField]:
    keys = [f.key for f in fields]
    if len(keys) != len(set(keys)):
        raise ValueError("OCR field keys must be unique.")
    return fields


OcrFields = Annotated[
    list[OcrField], Field(max_length=30), AfterValidator(_unique_keys)
]


class VehicleRole(StrEnum):
    # OCR of this document creates or fills the customer's vehicle. Fields
    # it uses (by OCR key): registration_number (required), chassis_number,
    # engine_number, owner_name, vehicle_class.
    REGISTRATION_CERTIFICATE = "registration_certificate"
    # Client Phase 5: a phone screenshot of a vehicle-search app. Its reading
    # proposes details and validity dates for the vehicle with the same
    # number; nothing is applied until a person accepts it. Keys:
    # registration_number (required), registering_authority, vehicle_class,
    # fuel_type, emission_norm, hypothecated, vehicle_status,
    # registration_date, fitness_valid_until, tax_valid_until,
    # insurance_valid_until, pucc_valid_until, permit_valid_until,
    # national_permit_valid_until. PNG or JPEG only.
    VEHICLE_STATUS_SCREENSHOT = "vehicle_status_screenshot"
    # 14 Dec 2026 (owner decision: only types with a role are vehicle
    # documents): their reading proposes the document's validity date for
    # the vehicle with the same number, like a screenshot. Keys:
    # registration_number (required), valid_until (a permit:
    # permit_valid_until, national_permit_valid_until).
    INSURANCE = "insurance"
    PUC = "puc"
    PERMIT = "permit"
    FITNESS = "fitness"
    TAX_RECEIPT = "tax_receipt"


RC_REQUIRED_KEY = "registration_number"


def check_vehicle_role(role: "VehicleRole | None", fields: list) -> None:
    keys = {f["key"] if isinstance(f, dict) else f.key for f in fields or []}
    if role is not None and RC_REQUIRED_KEY not in keys:
        raise ValueError(
            "A document type with a vehicle role needs an OCR field with key "
            f"'{RC_REQUIRED_KEY}'."
        )


SKIP_CHECK_NEEDS_NO_OCR = (
    "Only document types that OCR does not read can skip checking."
)


def check_needs_verification(
    needs_verification: bool, role: "VehicleRole | None", fields: list
) -> None:
    """Owner rule (7 Dec 2026, review S-1): only a type OCR never reads (no
    OCR fields, no vehicle role) may skip checking, so no reading is ever
    left without a person to look at it. A vehicle status screenshot may
    skip it (owner decision, 12 Dec 2026): its reading is checked in the
    vehicle reading, where a person accepts each value."""
    if role == VehicleRole.VEHICLE_STATUS_SCREENSHOT:
        return
    if not needs_verification and (role is not None or fields):
        raise ValueError(SKIP_CHECK_NEEDS_NO_OCR)


class DocumentTypeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: Code
    name: Name150
    description: Text5000 | None = None
    sensitivity: Sensitivity = Sensitivity.NORMAL
    ocr_fields: OcrFields = []
    vehicle_role: VehicleRole | None = None
    # False: documents of this type are kept and shown but never checked;
    # the checklist item counts as done once one is uploaded.
    needs_verification: bool = True
    sort_order: SortOrder = 0

    @model_validator(mode="after")
    def role_needs_registration(self) -> "DocumentTypeCreate":
        check_vehicle_role(self.vehicle_role, self.ocr_fields)
        check_needs_verification(
            self.needs_verification, self.vehicle_role, self.ocr_fields
        )
        return self


class DocumentTypeUpdate(_NoNulls):
    model_config = ConfigDict(extra="forbid")
    _nullable = ("description", "vehicle_role")

    name: Name150 | None = None
    description: Text5000 | None = None
    sensitivity: Sensitivity | None = None
    ocr_fields: OcrFields | None = None
    vehicle_role: VehicleRole | None = None
    needs_verification: bool | None = None
    is_active: bool | None = None
    sort_order: SortOrder | None = None


class DocumentTypeRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    code: str
    name: str
    description: str | None
    sensitivity: Sensitivity
    ocr_fields: list[OcrField]
    vehicle_role: VehicleRole | None = None
    needs_verification: bool
    is_active: bool
    sort_order: int


class DocumentTypeRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    code: str
    name: str
    sensitivity: Sensitivity


class RequirementCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    document_type_id: ResourceId
    is_required: bool = True
    allow_multiple: bool = False
    description: Text5000 | None = None
    sort_order: SortOrder = 0


class RequirementUpdate(_NoNulls):
    model_config = ConfigDict(extra="forbid")
    _nullable = ("description",)

    is_required: bool | None = None
    allow_multiple: bool | None = None
    is_active: bool | None = None
    description: Text5000 | None = None
    sort_order: SortOrder | None = None


class RequirementRead(BaseModel):
    id: int
    document_type: DocumentTypeRef
    is_required: bool
    allow_multiple: bool
    is_active: bool
    description: str | None
    sort_order: int
    created_at: datetime
