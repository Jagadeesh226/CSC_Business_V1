"""OCR provider adapter.

Every provider turns a file plus the list of fields a document type wants
into an ``OcrOutput``: raw text and, per field, a value and a confidence
(0..1).

``OCR_PROVIDER`` must be set explicitly; when it is not, documents are not
sent to OCR at all (they wait for manual review).
- ``local``: the real engine, entirely on this machine (``ocr_local``);
  owner decision: no cloud OCR provider, now or later.
- ``fake``: development and tests only; it trusts instructions embedded in
  the file.

Provider errors:
- ``OcrTemporaryError``: try again later (service busy, network) -> retried.
- ``OcrUnsupportedError``: retrying cannot help -> fails at once.
Their messages must not contain document content.
"""

import json
import os
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class FieldSpec:
    key: str
    label: str
    sensitive: bool = False


@dataclass(frozen=True)
class ExtractedField:
    value: str | None  # None: not found
    confidence: float | None  # 0..1; None when not found


@dataclass(frozen=True)
class OcrOutput:
    provider: str
    provider_version: str
    raw_text: str
    fields: dict[str, ExtractedField]
    # Reading a form (``document_kind.form_code``): the kind of document
    # recognised (a canonical type code), or None when not recognised.
    detected_type: str | None = None


class OcrTemporaryError(Exception):
    pass


class OcrUnsupportedError(Exception):
    pass


class OcrProvider(Protocol):
    name: str

    def extract(
        self,
        data: bytes,
        content_type: str,
        fields: list[FieldSpec],
        timeout_seconds: float,
        document_type_code: str | None = None,
    ) -> OcrOutput:
        """Must give up (OcrTemporaryError) after ``timeout_seconds``.
        ``document_type_code`` (e.g. "AADHAAR") lets a provider use the
        right field readers; providers may ignore it. A form code
        (``document_kind.form_code``, e.g. "FORM:person") asks the provider
        to recognise the document, read the form's fields with its readers
        and return the kind in ``detected_type``."""
        ...


class FakeOcrProvider:
    """For development and tests only; never reads real documents.

    A test file may carry ``FAKEOCR:{json}`` anywhere in its bytes, e.g.
    ``{"fields": {"name": ["Ravi Kumar", 0.97]}, "raw_text": "..."}``; those
    values are returned. Anything else yields every field "not found".
    ``{"error": "temporary"|"unsupported"}`` simulates provider failures.

    Reading a form (``document_kind.form_code``): the kind is the script's
    ``"document_type"`` (a canonical code, "OTHER" for none), else it is
    recognised from ``raw_text`` (one OCR line per text line). Without
    ``"fields"`` the real form readers read ``raw_text``, so tests can run
    the recognition and readers end to end with fake text.
    """

    name = "fake"
    version = "1"
    MARKER = b"FAKEOCR:"

    def extract(
        self,
        data: bytes,
        content_type: str,
        fields: list[FieldSpec],
        timeout_seconds: float = 60,
        document_type_code: str | None = None,
    ) -> OcrOutput:
        script: dict = {}
        start = data.find(self.MARKER)
        if start != -1:
            try:
                script = json.loads(data[start + len(self.MARKER) :].decode())
            except (ValueError, UnicodeDecodeError):
                script = {}
        if script.get("error") == "temporary":
            raise OcrTemporaryError("OCR service is busy.")
        if script.get("error") == "unsupported":
            raise OcrUnsupportedError("The OCR service cannot read this file.")
        form = _form(document_type_code)
        detected = None
        if form is not None:
            from app.services.integration import document_kind

            mode, kind = form
            lines = document_kind.lines_from_text(
                str(script.get("raw_text", "")),
                float(script.get("confidence", 0.95)),
            )
            detected = kind or script.get("document_type")
            if detected is None:
                detected = document_kind.classify(lines, mode)
            if "fields" not in script:
                found = document_kind.read_form(
                    detected, mode, lines, [(s.key, s.label) for s in fields]
                )
                script["fields"] = {
                    k: [value, conf] for k, (value, conf) in found.items() if value
                }
            if detected == document_kind.OTHER:
                detected = None
        given = script.get("fields", {})
        extracted = {}
        for spec in fields:
            value, confidence = (given.get(spec.key) or [None, None])[:2]
            extracted[spec.key] = ExtractedField(
                value=None if value is None else str(value),
                confidence=None if value is None else float(confidence or 0),
            )
        return OcrOutput(
            provider=self.name,
            provider_version=self.version,
            raw_text=str(script.get("raw_text", "")),
            fields=extracted,
            detected_type=detected,
        )


def _form(code: str | None):
    from app.services.integration.document_kind import parse_form_code

    return parse_form_code(code)


def _local_provider():
    # Imported on first use: the API process never loads the OCR engine.
    from app.services.integration.ocr_local import LocalOcrProvider

    return LocalOcrProvider()


_PROVIDERS = {"fake": FakeOcrProvider, "local": _local_provider}


def configured() -> bool:
    """True when OCR_PROVIDER names a known provider."""
    return os.getenv("OCR_PROVIDER", "") in _PROVIDERS


def get_provider() -> OcrProvider:
    name = os.getenv("OCR_PROVIDER", "")
    if name not in _PROVIDERS:
        raise OcrUnsupportedError("No OCR provider is configured.")
    return _PROVIDERS[name]()
