"""The real local OCR engine (RapidOCR + ONNX Runtime), end to end through
the provider, on synthetic images with FAKE values (tests/ocr_samples.py).

These tests run the real models: they are kept few but real.
"""

import logging
import time

import ocr_samples as s
import pytest
from PIL import Image

from app.services.integration import ocr as ocr_api
from app.services.integration import ocr_local
from app.services.integration.ocr import (
    FieldSpec,
    OcrTemporaryError,
    OcrUnsupportedError,
)
from app.services.integration.ocr_fields import LOW_CONFIDENCE


def specs(*keys):
    return [FieldSpec(k, k.replace("_", " ").capitalize()) for k in keys]


AADHAAR = specs("name", "date_of_birth", "aadhaar_number", "address")
PAN = specs("name", "father_name", "date_of_birth", "pan_number")
DL = specs("name", "licence_number", "valid_until")
RC = specs("registration_number", "owner_name", "chassis_number", "engine_number")


@pytest.fixture(scope="module")
def provider():
    return ocr_local.LocalOcrProvider()


def read(provider, data, code, fields, content_type="image/png", timeout=60):
    out = provider.extract(data, content_type, fields, timeout, document_type_code=code)
    return {k: (f.value, f.confidence) for k, f in out.fields.items()}, out


def test_local_provider_is_selected_by_ocr_provider(monkeypatch):
    monkeypatch.setenv("OCR_PROVIDER", "local")
    assert ocr_api.configured()
    assert isinstance(ocr_api.get_provider(), ocr_local.LocalOcrProvider)


def test_aadhaar_secure_qr_is_read_first(provider):
    image = s.with_qr(s.aadhaar_front(), s.secure_qr_number())
    found, out = read(provider, s.png(image), "AADHAAR", AADHAAR)
    assert found["name"] == ("Asha Verma", 0.99)
    assert found["date_of_birth"] == ("1991-08-14", 0.99)
    assert found["address"][0].endswith("Karnataka, 560001")
    assert found["address"][1] == 0.99
    # Full number from the printed text, confirmed by the QR's last 4.
    assert found["aadhaar_number"] == (s.FAKE_AADHAAR, 0.99)
    assert out.provider == "local"
    assert s.FAKE_AADHAAR in out.raw_text


def test_aadhaar_printed_number_disagreeing_with_qr_is_flagged(provider):
    other = s.secure_qr_number(dict(s.QR_FIELDS, reference_id="9999" + "20260101"))
    image = s.with_qr(s.aadhaar_front(), other)
    found, _ = read(provider, s.png(image), "AADHAAR", AADHAAR)
    value, confidence = found["aadhaar_number"]
    assert value == s.FAKE_AADHAAR
    assert confidence < LOW_CONFIDENCE


def test_aadhaar_without_qr_uses_printed_text_and_verhoeff(provider):
    found, _ = read(provider, s.png(s.aadhaar_front()), "AADHAAR", AADHAAR)
    assert found["aadhaar_number"] == (s.FAKE_AADHAAR, 0.99)
    assert found["date_of_birth"] == ("1991-08-14", 0.99)
    assert found["name"][0] == "Asha Verma"
    assert found["name"][1] < LOW_CONFIDENCE  # by position: checked by a person
    assert found["address"] == (None, None)

    # A printed number failing the Verhoeff check is never returned.
    bad = s.aadhaar_front(number="2345 6789 0125")
    found, _ = read(provider, s.png(bad), "AADHAAR", AADHAAR)
    assert found["aadhaar_number"] == (None, None)


def test_pan_card(provider):
    found, _ = read(provider, s.png(s.pan_card()), "PAN", PAN)
    assert found == {
        "name": ("ASHA VERMA", pytest.approx(0.99, abs=0.1)),
        "father_name": ("RAMESH VERMA", pytest.approx(0.99, abs=0.1)),
        "date_of_birth": ("1991-08-14", pytest.approx(0.99, abs=0.1)),
        "pan_number": (s.FAKE_PAN, 0.99),
    }


def test_driving_licence(provider):
    found, _ = read(provider, s.png(s.dl_card()), "DRIVING_LICENCE", DL)
    assert found["licence_number"] == (s.FAKE_DL, 0.99)
    assert found["valid_until"] == ("2039-03-04", 0.99)
    assert found["name"][0] == "Asha Verma"


def test_registration_certificate(provider):
    found, _ = read(provider, s.png(s.rc_card()), "RC", RC)
    assert found["registration_number"] == (s.FAKE_REG, 0.99)
    assert found["owner_name"][0] == "Asha Verma"
    assert found["chassis_number"] == (s.FAKE_CHASSIS, 0.99)
    assert found["engine_number"][0] == s.FAKE_ENGINE


def test_rotated_scan_and_exif_rotation(provider):
    fields = specs("registration_number", "chassis_number")
    # Turned on its side with no EXIF: found by trying the other angles.
    for angle in (90, 180):
        sideways = s.rc_card().rotate(angle, expand=True)
        found, _ = read(provider, s.png(sideways), "RC", fields)
        assert found["registration_number"] == (s.FAKE_REG, 0.99), angle
    # A phone photo stored sideways with EXIF orientation 6 (rotate 90 CW).
    stored = s.rc_card().rotate(90, expand=True)
    found, _ = read(
        provider, s.jpeg(stored, exif_orientation=6), "RC", fields, "image/jpeg"
    )
    assert found["chassis_number"] == (s.FAKE_CHASSIS, 0.99)


def test_blank_image_gives_every_field_not_found(provider):
    blank = Image.new("RGB", (900, 600), "white")
    found, out = read(provider, s.png(blank), "AADHAAR", AADHAAR)
    assert set(found.values()) == {(None, None)}
    assert out.raw_text == ""


def test_two_page_pdf(provider):
    data = s.pdf([s.aadhaar_front(), s.aadhaar_back()])
    found, _ = read(provider, data, "AADHAAR", AADHAAR, "application/pdf")
    assert found["aadhaar_number"] == (s.FAKE_AADHAAR, 0.99)
    assert found["date_of_birth"] == ("1991-08-14", 0.99)
    assert found["address"][0].startswith("D/O Ramesh Verma, 12, 2nd Cross")
    assert found["address"][0].endswith("560001")


def test_pdf_over_the_page_limit_is_refused(provider):
    pages = [Image.new("RGB", (100, 100), "white")] * 21
    with pytest.raises(OcrUnsupportedError) as exc:
        provider.extract(s.pdf(pages), "application/pdf", AADHAAR, 60, "AADHAAR")
    assert str(exc.value) == ocr_local.TOO_MANY_PAGES


@pytest.mark.parametrize(
    "data, content_type",
    [
        (b"\x89PNG\r\n\x1a\nnot really a png", "image/png"),
        (b"\xff\xd8\xff\xe0broken jpeg", "image/jpeg"),
        (b"%PDF-1.7 broken", "application/pdf"),
        (b"", "image/png"),
    ],
)
def test_corrupt_file_is_unsupported_with_a_fixed_message(provider, data, content_type):
    with pytest.raises(OcrUnsupportedError) as exc:
        provider.extract(data, content_type, AADHAAR, 60, "AADHAAR")
    assert str(exc.value) in (ocr_local.UNREADABLE, ocr_local.TOO_MANY_PAGES)
    assert exc.value.__cause__ is None


def test_timeout_gives_up_with_a_temporary_error(provider, monkeypatch):
    ocr_local.get_engine()
    clock = iter(range(0, 10_000, 30))
    monkeypatch.setattr(ocr_local.time, "monotonic", lambda: next(clock))
    with pytest.raises(OcrTemporaryError) as exc:
        provider.extract(s.png(s.rc_card()), "image/png", RC, 50, "RC")
    assert str(exc.value) == ocr_local.TIMED_OUT


def test_engine_load_failure_is_temporary(monkeypatch):
    monkeypatch.setattr(ocr_local, "_engine", None)
    monkeypatch.setitem(ocr_local.MODELS, "det", ("PP-OCRv6_det_small.onnx", "0" * 64))
    with pytest.raises(OcrTemporaryError) as exc:
        ocr_local.get_engine()
    assert str(exc.value) == ocr_local.ENGINE_FAILED


def test_engine_is_loaded_once_per_process(provider):
    first = ocr_local.get_engine()
    provider.extract(s.png(s.dl_card()), "image/png", DL, 60, "DRIVING_LICENCE")
    assert ocr_local.get_engine() is first


def test_no_ocr_text_or_values_in_logs(provider, caplog, capfd):
    caplog.set_level(logging.DEBUG)
    logging.getLogger().setLevel(logging.DEBUG)
    image = s.with_qr(s.aadhaar_front(), s.secure_qr_number())
    found, _ = read(provider, s.png(image), "AADHAAR", AADHAAR)
    assert found["aadhaar_number"][0] == s.FAKE_AADHAAR  # it did read them
    captured = capfd.readouterr()
    logged = caplog.text + captured.out + captured.err
    for secret in (
        s.FAKE_AADHAAR,
        s.FAKE_AADHAAR_DIGITS,
        "Asha",
        "Verma",
        "1991",
        "560001",
    ):
        assert secret not in logged


def test_card_timing_is_reasonable(provider):
    ocr_local.get_engine()
    start = time.monotonic()
    provider.extract(s.png(s.pan_card()), "image/png", PAN, 60, "PAN")
    assert time.monotonic() - start < 10
