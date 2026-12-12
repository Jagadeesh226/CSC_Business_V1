from enum import StrEnum

from pydantic import BaseModel


class DocumentReadType(StrEnum):
    AADHAAR = "aadhaar"
    PAN = "pan"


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


class ReadFields(BaseModel):
    """null: not found (or not on this kind of document: PAN cards have no
    address or gender). date_of_birth is YYYY-MM-DD when a full date was
    read; gender is male, female or other."""

    name: ReadField | None = None
    address: ReadField | None = None
    date_of_birth: ReadField | None = None
    gender: ReadField | None = None


class DocumentReadResult(BaseModel):
    id: int
    document_type: DocumentReadType
    status: DocumentReadStatus
    fields: ReadFields
