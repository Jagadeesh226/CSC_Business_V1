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
    assert found["name"] == ("Asha Verma", 0.4)  # the QR may be someone else's


def test_large_secure_qr_over_python_digit_limit(provider):
    """A QR as large as real ones (over 5,000 digits) is read; a QR that
    cannot be decoded falls back to the printed text (review B-1)."""
    number = s.secure_qr_number(photo_bytes=2048)
    assert len(number) >= 5000
    image = s.with_qr(s.aadhaar_front(), number, box=1000, error="l")
    found, _ = read(provider, s.png(image), "AADHAAR", AADHAAR)
    assert found["name"] == ("Asha Verma", 0.99)
    assert found["aadhaar_number"] == (s.FAKE_AADHAAR, 0.99)


def test_qr_decode_error_falls_back_to_printed_text(provider, monkeypatch):
    def broken(text):
        raise RuntimeError("boom")

    monkeypatch.setattr(ocr_local.aadhaar_qr, "decode", broken)
    image = s.with_qr(s.aadhaar_front(), s.secure_qr_number())
    found, _ = read(provider, s.png(image), "AADHAAR", AADHAAR)
    assert found["aadhaar_number"] == (s.FAKE_AADHAAR, 0.99)
    assert found["name"] == ("Asha Verma", 0.79)


def test_aadhaar_without_qr_uses_printed_text_and_verhoeff(provider):
    found, _ = read(provider, s.png(s.aadhaar_front()), "AADHAAR", AADHAAR)
    assert found["aadhaar_number"] == (s.FAKE_AADHAAR, 0.99)
    assert found["date_of_birth"][0] == "1991-08-14"
    assert found["date_of_birth"][1] >= LOW_CONFIDENCE  # clean print
    assert found["name"][0] == "Asha Verma"
    assert found["name"][1] < LOW_CONFIDENCE  # by position: checked by a person
    assert found["address"] == (None, None)

    # A printed number failing the Verhoeff check: returned, clearly flagged.
    bad = s.aadhaar_front(number="2345 6789 0125")
    found, _ = read(provider, s.png(bad), "AADHAAR", AADHAAR)
    assert found["aadhaar_number"] == ("2345 6789 0125", 0.4)


def test_pan_card(provider):
    found, _ = read(provider, s.png(s.pan_card()), "PAN", PAN)
    assert found == {
        "name": ("ASHA VERMA", 0.79),
        "father_name": ("RAMESH VERMA", 0.79),
        "date_of_birth": ("1991-08-14", pytest.approx(0.95, abs=0.05)),
        "pan_number": (s.FAKE_PAN, pytest.approx(0.95, abs=0.05)),
    }


def test_driving_licence(provider):
    found, _ = read(provider, s.png(s.dl_card()), "DRIVING_LICENCE", DL)
    assert found["licence_number"] == (s.FAKE_DL, pytest.approx(0.95, abs=0.05))
    assert found["valid_until"] == ("2039-03-04", pytest.approx(0.95, abs=0.05))
    assert found["name"] == ("Asha Verma", 0.79)


def test_registration_certificate(provider):
    found, _ = read(provider, s.png(s.rc_card()), "RC", RC)
    assert found["registration_number"] == (s.FAKE_REG, pytest.approx(0.95, abs=0.05))
    assert found["chassis_number"] == (s.FAKE_CHASSIS, pytest.approx(0.95, abs=0.05))
    # No check possible: always confirmed by a person.
    assert found["owner_name"] == ("Asha Verma", 0.79)
    assert found["engine_number"] == (s.FAKE_ENGINE, 0.79)


def test_rotated_scan_and_exif_rotation(provider):
    fields = specs("registration_number", "chassis_number")
    # Turned on its side with no EXIF: found by trying the other angles.
    for angle in (90, 180):
        sideways = s.rc_card().rotate(angle, expand=True)
        found, _ = read(provider, s.png(sideways), "RC", fields)
        assert found["registration_number"][0] == s.FAKE_REG, angle
        assert found["registration_number"][1] >= LOW_CONFIDENCE, angle
    # A phone photo stored sideways with EXIF orientation 6 (rotate 90 CW).
    stored = s.rc_card().rotate(90, expand=True)
    found, _ = read(
        provider, s.jpeg(stored, exif_orientation=6), "RC", fields, "image/jpeg"
    )
    assert found["chassis_number"][0] == s.FAKE_CHASSIS


def test_blank_image_gives_every_field_not_found(provider):
    blank = Image.new("RGB", (900, 600), "white")
    found, out = read(provider, s.png(blank), "AADHAAR", AADHAAR)
    assert set(found.values()) == {(None, None)}
    assert out.raw_text == ""


def test_two_page_pdf(provider):
    data = s.pdf([s.aadhaar_front(), s.aadhaar_back()])
    found, _ = read(provider, data, "AADHAAR", AADHAAR, "application/pdf")
    assert found["aadhaar_number"] == (s.FAKE_AADHAAR, 0.99)
    assert found["date_of_birth"][0] == "1991-08-14"
    # The care-of part is dropped, as from the QR.
    assert found["address"][0].startswith("12, 2nd Cross")
    assert found["address"][0].endswith("560001")
    assert found["address"][1] == 0.79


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


def test_trial_style_card_with_watermark(provider):
    """Trial finding T-1: a labelled one-line address crossed by a pale
    diagonal watermark, and a 2-line address, are read (flagged)."""
    rows = [
        ("Name", "Vinod Sawant"),
        ("Date of birth", "14-03-1986"),
        ("Aadhaar number", "0123 4567 8901"),
        ("Address", "House 12, Sample Ward, Mapusa, Goa 403507"),
    ]
    found, _ = read(
        provider, s.png(s.labelled_card("Aadhaar card", rows)), "AADHAAR", AADHAAR
    )
    assert found["name"] == ("Vinod Sawant", 0.79)
    assert found["date_of_birth"][0] == "1986-03-14"
    # Starts with 0: never valid, returned for staff to fix (T-2).
    assert found["aadhaar_number"] == ("0123 4567 8901", 0.4)
    assert found["address"] == ("House 12, Sample Ward, Mapusa, Goa 403507", 0.79)

    rows = [
        ("Name", "Leena Kerkar"),
        ("Address", "Flat 3, Sample Towers,"),
        ("", "Near Market, Panaji,"),
        ("", "Goa 403001"),
    ]
    card = s.labelled_card("Address proof (electricity bill)", rows)
    found, _ = read(provider, s.png(card), "ADDRESS_PROOF", specs("name", "address"))
    assert found["name"] == ("Leena Kerkar", 0.79)
    assert found["address"] == (
        "Flat 3, Sample Towers, Near Market, Panaji, Goa 403001",
        0.79,
    )


def test_transparent_png_is_read_on_white(provider):
    found, _ = read(provider, s.png(s.transparent_card()), "RC", RC)
    assert found["registration_number"][0] == s.FAKE_REG
    assert found["chassis_number"][0] == s.FAKE_CHASSIS


def test_oversized_image_is_refused_before_decoding(provider, monkeypatch):
    # 5,001 x 5,001 = 25.01 MP of a single colour: a tiny PNG file.
    huge = Image.new("L", (5001, 5001), 255)
    data = s.png(huge)
    assert len(data) < 200_000

    def no_decode(self):
        raise AssertionError("decoded")

    monkeypatch.setattr(Image.Image, "load", no_decode)
    with pytest.raises(OcrUnsupportedError) as exc:
        provider.extract(data, "image/png", RC, 60, "RC")
    assert str(exc.value) == ocr_local.UNREADABLE


def test_only_png_and_jpeg_images_are_opened(provider):
    import io

    out = io.BytesIO()
    s.rc_card().save(out, format="BMP")
    with pytest.raises(OcrUnsupportedError):
        provider.extract(out.getvalue(), "image/png", RC, 60, "RC")


def test_look_alike_letters_are_mapped_and_lost_letters_flagged():
    # Greek capital Alpha and Cyrillic 'а'/'е' look like Latin letters.
    assert ocr_local.english("Name: \u0391sha V\u0435rma") == (
        "Name: Asha Verma",
        False,
    )
    # Full-width digits become ASCII (NFKC).
    assert ocr_local.english("DOB: 14/08/199\uff11") == ("DOB: 14/08/1991", False)
    # A letter that cannot be mapped is dropped and reported as lost.
    assert ocr_local.english("Name: Asha Ver\u4e2dma") == ("Name: Asha Verma", True)
    # A line that is mostly another script is dropped.
    assert ocr_local.english("\u0928\u093e\u092e \u0906\u0936\u093e A") is None


def test_line_that_lost_a_letter_is_capped(provider, monkeypatch):
    class Result:
        boxes = (
            ((0, 0), (400, 0), (400, 30), (0, 30)),
            ((0, 50), (400, 50), (400, 80), (0, 80)),
        )
        txts = ("Regn. No: KA01AB\u4e2d1234", "Engine No: K12MN1234567")
        scores = (0.97, 0.97)

    monkeypatch.setattr(ocr_local, "get_engine", lambda: lambda image: Result())
    reading = ocr_local.read_page(Image.new("RGB", (500, 100), "white"))
    assert [ln.confidence for ln in reading.lines] == [0.79, 0.97]


def test_one_ocr_run_at_a_time_per_process(provider, monkeypatch):
    """A timed-out run abandoned by the worker must not overlap the next
    one (review S-3)."""
    import threading

    real = ocr_local.read_page
    active = []
    peak = []
    guard = threading.Lock()

    def slow(image):
        with guard:
            active.append(1)
            peak.append(len(active))
        time.sleep(0.2)
        try:
            return real(image)
        finally:
            with guard:
                active.pop()

    monkeypatch.setattr(ocr_local, "read_page", slow)
    data = s.png(s.dl_card())
    threads = [
        threading.Thread(
            target=provider.extract, args=(data, "image/png", DL, 60, "DL")
        )
        for _ in range(3)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert max(peak) == 1


def test_waiting_for_the_lock_times_out(provider):
    assert ocr_local._extract_lock.acquire(timeout=5)
    try:
        start = time.monotonic()
        with pytest.raises(OcrTemporaryError) as exc:
            provider.extract(s.png(s.dl_card()), "image/png", DL, 1, "DL")
        assert str(exc.value) == ocr_local.TIMED_OUT
        assert time.monotonic() - start < 5
    finally:
        ocr_local._extract_lock.release()


def test_type_code_variants_reach_the_aadhaar_reader(provider):
    image = s.with_qr(s.aadhaar_front(), s.secure_qr_number())
    found, _ = read(provider, s.png(image), "aadhar_card", AADHAAR)
    assert found["name"] == ("Asha Verma", 0.99)


def test_faded_print_is_still_read(provider):
    """Review R2-S1: ink faded to about 208 grey (thermal slips, light
    photocopies) is erased by the pale-ink step, so the plain reading comes
    first and always keeps its values."""
    found, _ = read(provider, s.png(s.pan_card(ink=s.FADED_INK)), "PAN", PAN)
    assert found["pan_number"][0] == s.FAKE_PAN
    assert found["name"][0] == "ASHA VERMA"
    assert found["father_name"][0] == "RAMESH VERMA"
    assert found["date_of_birth"][0] == "1991-08-14"
    found, _ = read(provider, s.png(s.rc_card(ink=s.FADED_INK)), "RC", RC)
    assert found["registration_number"][0] == s.FAKE_REG
    assert found["chassis_number"][0] == s.FAKE_CHASSIS


def test_blurred_noisy_photo_keeps_the_plain_reading(provider):
    found, _ = read(provider, s.png(s.photo_like(s.pan_card())), "PAN", PAN)
    assert found["father_name"] == ("RAMESH VERMA", 0.79)
    assert found["name"] == ("ASHA VERMA", 0.79)
    assert found["pan_number"][0] == s.FAKE_PAN


def test_merge_never_loses_or_replaces_a_plain_value():
    plain = {
        "father_name": ("RAMESH VERMA", 0.79),
        "address": ("Sample Ward, Goa 403507", 0.79),
        "pan_number": (None, None),
        "name": ("ASHA VERMA", 0.79),
        "amount": ("50.00", 0.95),
    }
    lifted = {
        "father_name": ("RAMESH VERNA", 0.79),  # different: plain wins
        "address": ("House 12, Sample Ward, Goa 403507", 0.7),  # extends it
        "pan_number": (s.FAKE_PAN, 0.9),  # plain missed it
        "name": (None, None),  # lifted lost it: plain kept
        "amount": ("150.00", 0.93),  # contains it but may be another value
    }
    assert ocr_local.merge_readings(plain, lifted) == {
        "father_name": ("RAMESH VERMA", 0.79),
        "address": ("House 12, Sample Ward, Goa 403507", 0.7),
        "pan_number": (s.FAKE_PAN, 0.9),
        "name": ("ASHA VERMA", 0.79),
        "amount": ("150.00", 0.79),  # extended: flagged for review
    }


def test_a_pan_in_the_second_pass_beats_a_number_that_is_none():
    from app.services.integration.ocr_local import merge_readings, needs_second_pass

    no_pan = {"pan_number": ("ABC1234567", 0.4), "name": ("A", 0.79)}
    pan = {"pan_number": ("ABCPV1234K", 0.95), "name": ("B", 0.79)}
    missing = {"pan_number": (None, None), "name": (None, None)}
    # The second pass still looks for the PAN; what it finds is flagged.
    assert needs_second_pass(no_pan, [], [])
    assert not needs_second_pass(pan, [], [])
    assert merge_readings(no_pan, pan) == {
        "pan_number": ("ABCPV1234K", 0.79),
        "name": ("A", 0.79),
    }
    assert merge_readings(no_pan, missing) == no_pan
    assert merge_readings(no_pan, {**no_pan, "pan_number": ("XYZ7654321", 0.4)}) == (
        no_pan
    )
    assert merge_readings(pan, no_pan) == pan


def _qr_and_other_number():
    from app.services.integration import aadhaar_qr
    from app.services.integration.ocr_validators import verhoeff_digit

    qr = aadhaar_qr.decode(s.secure_qr_number())
    base = "34567890123"
    other = base + verhoeff_digit(base)
    assert other[-4:] != qr.aadhaar_last4
    return qr, f"{other[:4]} {other[4:8]} {other[8:]}"


def test_qr_flagged_when_only_the_second_pass_finds_another_number():
    qr, other = _qr_and_other_number()
    # Plain pass: no printed number, so the QR values are kept at 0.99.
    plain = {
        "name": (qr.name, 0.99),
        "date_of_birth": (qr.date_of_birth, 0.99),
        "address": (qr.address, 0.99),
        "aadhaar_number": (None, None),
    }
    # Pale-ink pass: a valid printed number that is not the QR's.
    lifted = {
        "name": (qr.name, 0.40),
        "date_of_birth": (qr.date_of_birth, 0.40),
        "address": (qr.address, 0.40),
        "aadhaar_number": (other, 0.9),
    }
    merged = ocr_local.cap_qr_on_mismatch(ocr_local.merge_readings(plain, lifted), qr)
    assert merged == {
        "name": (qr.name, 0.40),
        "date_of_birth": (qr.date_of_birth, 0.40),
        "address": (qr.address, 0.40),
        "aadhaar_number": (other, 0.9),
    }


def test_qr_kept_when_the_merged_number_matches_or_is_missing():
    qr, _ = _qr_and_other_number()
    found = {"name": (qr.name, 0.99), "aadhaar_number": (s.FAKE_AADHAAR, 0.9)}
    assert ocr_local.cap_qr_on_mismatch(found, qr) == found
    missing = {"name": (qr.name, 0.99), "aadhaar_number": (None, None)}
    assert ocr_local.cap_qr_on_mismatch(missing, qr) == missing
    assert ocr_local.cap_qr_on_mismatch(found, None) == found


def test_second_pass_only_when_needed(provider, monkeypatch):
    calls = []
    real = ocr_local.lift_pale_ink

    def counting(image):
        calls.append(1)
        return real(image)

    monkeypatch.setattr(ocr_local, "lift_pale_ink", counting)
    read(provider, s.png(s.pan_card()), "PAN", PAN)  # clean, all found
    assert calls == []
    rows = [("Name", "Vinod Sawant")]
    read(provider, s.png(s.labelled_card("Card", rows)), "PAN", specs("name"))
    assert calls == [1]  # pale watermark present
