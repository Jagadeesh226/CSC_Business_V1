from enum import StrEnum
from typing import Any

from pydantic import BaseModel, model_serializer


class DocumentReadType(StrEnum):
    """What to read (upload) and what was read (result).

    Customer forms: ``auto`` (the default) recognises the document and
    reads it; ``aadhaar`` and ``pan`` read that card exactly as before;
    ``driving_licence`` and ``other`` fix the kind (``other``: any document,
    read with the generic reader). Vehicle forms: ``vehicle`` recognises a
    vehicle document; ``rc``, ``insurance``, ``puc``, ``permit``,
    ``fitness``, ``tax_receipt`` and ``vehicle_status_screenshot`` fix it.
    ``auto`` recognises a vehicle's papers too (not the screenshot) and
    gives their owner's name and address. ``electricity_bill`` reads only
    the contract account number of an electricity bill, to look it up.

    In a result, ``document_type`` is the kind recognised (``other`` when
    none); while a recognising read is still pending (or failed) it is the
    type asked for (``auto`` or ``vehicle``)."""

    AADHAAR = "aadhaar"
    PAN = "pan"
    AUTO = "auto"
    DRIVING_LICENCE = "driving_licence"
    OTHER = "other"
    VEHICLE = "vehicle"
    RC = "rc"
    INSURANCE = "insurance"
    PUC = "puc"
    PERMIT = "permit"
    FITNESS = "fitness"
    TAX_RECEIPT = "tax_receipt"
    VEHICLE_STATUS_SCREENSHOT = "vehicle_status_screenshot"
    ELECTRICITY_BILL = "electricity_bill"


class DocumentReadStatus(StrEnum):
    PENDING = "pending"  # OCR has not finished yet: ask again shortly
    DONE = "done"
    FAILED = "failed"  # OCR could not read it: fill the form by hand


class DocumentReadCreated(BaseModel):
    id: int
    status: DocumentReadStatus


class ReadField(BaseModel):
    """One value OCR read, with its confidence (0..1). Values under 0.80
    need a person's check: values with no check behind them (names,
    addresses, gender read from the text) are never above 0.79."""

    value: str
    confidence: float | None


def _omit_nulls(data: dict[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    """Fields added after the first release are left out when null, so
    responses for older clients are unchanged."""
    return {k: v for k, v in data.items() if not (k in keys and v is None)}


class ReadFields(BaseModel):
    """null: not found (or not on this kind of document: PAN cards have no
    address or gender). date_of_birth is YYYY-MM-DD when a full date was
    read (a year alone is returned as read); gender is male, female or
    other. mobile is the 10-digit Indian mobile number, email lower case;
    both are left out of the response when not found."""

    name: ReadField | None = None
    address: ReadField | None = None
    date_of_birth: ReadField | None = None
    gender: ReadField | None = None
    mobile: ReadField | None = None
    email: ReadField | None = None

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        return _omit_nulls(handler(self), ("mobile", "email"))


class VehicleReadFields(BaseModel):
    """What a vehicle document gave for the add-vehicle form; null: not
    on it or not found. Dates YYYY-MM-DD; hypothecated "yes"/"no". The
    owner name is never read from a vehicle status screenshot (it is
    starred there) and no phone number is ever read."""

    registration_number: ReadField | None = None
    owner_name: ReadField | None = None
    chassis_number: ReadField | None = None
    engine_number: ReadField | None = None
    vehicle_class: ReadField | None = None
    fuel_type: ReadField | None = None
    registration_date: ReadField | None = None
    registering_authority: ReadField | None = None
    emission_norm: ReadField | None = None
    hypothecated: ReadField | None = None
    vehicle_status: ReadField | None = None
    fitness_valid_until: ReadField | None = None
    tax_valid_until: ReadField | None = None
    insurance_valid_until: ReadField | None = None
    pucc_valid_until: ReadField | None = None
    permit_valid_until: ReadField | None = None
    national_permit_valid_until: ReadField | None = None


class BillReadFields(BaseModel):
    """The number an electricity bill is looked up with (11 digits); null:
    not found. Under 0.80, or not starting with 600, a person checks it."""

    contract_account: ReadField | None = None


class DocumentReadResult(BaseModel):
    id: int
    document_type: DocumentReadType
    status: DocumentReadStatus
    # The catalogue type it will be saved as ('Other document' when it was
    # not recognised). Left out while a recognising read is pending.
    document_type_id: int | None = None
    # The customer form's fields (all null for a vehicle document).
    fields: ReadFields
    # Vehicle reads only (left out for customer reads): the add-vehicle
    # form's fields.
    vehicle_fields: VehicleReadFields | None = None
    # Electricity bill reads only (left out for the others).
    bill_fields: BillReadFields | None = None

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        return _omit_nulls(
            handler(self), ("vehicle_fields", "bill_fields", "document_type_id")
        )
