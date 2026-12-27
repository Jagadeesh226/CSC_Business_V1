"""Format checks, the Aadhaar Secure QR decoder and the field readers
(no OCR engine; all values are made up)."""

import gzip

import pytest
from ocr_samples import FAKE_AADHAAR, FAKE_AADHAAR_DIGITS, QR_FIELDS, secure_qr_number

from app.services.integration import aadhaar_qr, ocr_fields
from app.services.integration import ocr_validators as v
from app.services.integration.ocr_fields import Line, read_fields

# ---------- Verhoeff / Aadhaar ----------


def test_verhoeff_known_values():
    # Textbook example: 236 -> check digit 3.
    assert v.verhoeff_digit("236") == "3"
    assert v.verhoeff_valid("2363")
    assert not v.verhoeff_valid("2364")
    assert v.verhoeff_valid(FAKE_AADHAAR_DIGITS)


def test_verhoeff_catches_every_single_digit_error():
    for position in range(12):
        for digit in "0123456789":
            if FAKE_AADHAAR_DIGITS[position] == digit:
                continue
            changed = (
                FAKE_AADHAAR_DIGITS[:position]
                + digit
                + FAKE_AADHAAR_DIGITS[position + 1 :]
            )
            assert not v.verhoeff_valid(changed)


def test_verhoeff_catches_adjacent_swaps():
    d = FAKE_AADHAAR_DIGITS
    for i in range(11):
        if d[i] != d[i + 1]:
            assert not v.verhoeff_valid(d[:i] + d[i + 1] + d[i] + d[i + 2 :])


@pytest.mark.parametrize(
    "value, expected",
    [
        (FAKE_AADHAAR, FAKE_AADHAAR),
        (FAKE_AADHAAR_DIGITS, FAKE_AADHAAR),
        (FAKE_AADHAAR.replace(" ", "-"), FAKE_AADHAAR),
        ("2345 6789 0125", None),  # wrong check digit
        ("1" + "23456789012", None),  # starts with 1
        ("0" + "23456789012", None),  # starts with 0
        ("2345 6789 012", None),  # 11 digits
        ("XXXX XXXX 0124", None),  # masked
        ("", None),
        (None, None),
    ],
)
def test_clean_aadhaar(value, expected):
    assert v.clean_aadhaar(value) == expected


def test_aadhaar_starting_with_0_or_1_is_refused_even_with_valid_check_digit():
    for first in "01":
        body = first + "2345678901"
        number = body + v.verhoeff_digit(body)
        assert v.verhoeff_valid(number)
        assert v.clean_aadhaar(number) is None


# ---------- PAN ----------


@pytest.mark.parametrize(
    "value, expected",
    [
        ("ABCPV1234K", "ABCPV1234K"),
        ("abcpv1234k", "ABCPV1234K"),
        ("ABCPV 1234 K", "ABCPV1234K"),
        ("AAACT1234Z", "AAACT1234Z"),  # trust
        ("ABCXV1234K", None),  # X is not a holder type
        ("ABCPV12345", None),
        ("ABCP1234KV", None),
        ("1BCPV1234K", None),
        ("ABCPV1234", None),
        (None, None),
    ],
)
def test_clean_pan(value, expected):
    assert v.clean_pan(value) == expected


# ---------- registration ----------


@pytest.mark.parametrize(
    "value, expected",
    [
        ("KA01AB1234", "KA01AB1234"),
        ("ka 01 ab 1234", "KA01AB1234"),
        ("KA-01-AB-1234", "KA01AB1234"),
        ("DL1CAB1234", "DL1CAB1234"),
        ("MH12A1234", "MH12A1234"),
        ("22BH1234AA", "22BH1234AA"),
        ("23 BH 0001 C", "23BH0001C"),
        ("XX01AB1234", None),  # no such state code
        ("KA01AB0000", None),
        ("KA01ABCD1234", None),
        ("BH1234AA", None),
        ("MA3FJEB1S00123456", None),  # a chassis number
        (None, None),
    ],
)
def test_clean_registration(value, expected):
    assert v.clean_registration(value) == expected


# ---------- driving licence ----------


@pytest.mark.parametrize(
    "value, expected",
    [
        ("KA01 20190001234", "KA01 20190001234"),
        ("KA0120190001234", "KA01 20190001234"),
        ("KA-01-2019-0001234", "KA01 20190001234"),
        ("KA01/2019/0001234", "KA01 20190001234"),
        ("XX01 20190001234", None),
        ("KA01 18990001234", None),  # year of issue too old
        ("KA01 2019000123", None),  # 6-digit number
        ("KA01AB1234", None),
        (None, None),
    ],
)
def test_clean_licence(value, expected):
    assert v.clean_licence(value) == expected


# ---------- dates / amounts ----------


@pytest.mark.parametrize(
    "value, expected",
    [
        ("14/08/1991", "1991-08-14"),
        ("DOB: 14-08-1991", "1991-08-14"),
        ("14.08.1991", "1991-08-14"),
        ("4/8/1991", "1991-08-04"),
        ("14-Aug-1991", "1991-08-14"),
        ("14 AUGUST 1991", "1991-08-14"),
        ("1991-08-14", "1991-08-14"),
        ("31/02/1991", None),
        ("14/13/1991", None),
        ("1991", None),
        ("", None),
    ],
)
def test_clean_date(value, expected):
    assert v.clean_date(value) == expected


@pytest.mark.parametrize(
    "value, expected",
    [
        ("Rs. 1,234.5", "1234.50"),
        ("1234", "1234.00"),
        ("1,23,456.75", "123456.75"),
        ("INR 0", None),
        ("abc", None),
    ],
)
def test_clean_amount(value, expected):
    assert v.clean_amount(value) == expected


# ---------- Aadhaar Secure QR ----------


def test_secure_qr_v2_decodes():
    data = aadhaar_qr.decode(secure_qr_number())
    assert data.version == "V2"
    assert data.name == "Asha Verma"
    assert data.date_of_birth == "1991-08-14"
    assert data.gender == "F"
    assert data.aadhaar_last4 == FAKE_AADHAAR_DIGITS[-4:]
    # The care-of part ("D/O Ramesh Verma") is left out of the address.
    assert data.address.startswith("12, 2nd Cross")
    assert "Ramesh" not in data.address
    assert data.address.endswith("Karnataka, 560001")


def test_secure_qr_original_format_has_no_version_field():
    data = aadhaar_qr.decode(secure_qr_number(version=None))
    assert data.version is None
    assert (data.name, data.date_of_birth) == ("Asha Verma", "1991-08-14")


def test_secure_qr_layout_matches_the_published_format():
    """Byte level: gzip of 'V2' 255 indicator 255 reference ... 255 photo
    signature(256)."""
    raw = int(secure_qr_number()).to_bytes(4000, "big").lstrip(b"\x00")
    body = gzip.decompress(raw)
    parts = body.split(b"\xff")
    assert parts[0] == b"V2"
    assert parts[1] == b"3"
    assert parts[2].startswith(FAKE_AADHAAR_DIGITS[-4:].encode())
    assert parts[3] == b"Asha Verma"
    assert parts[4] == b"14-08-1991"
    assert body[-256:] == bytes(range(256))


def test_secure_qr_photo_bytes_containing_255_do_not_break_fields():
    number = aadhaar_qr.encode_for_tests(QR_FIELDS, photo=b"\xff\xff\x00\xff")
    assert aadhaar_qr.decode(number).name == "Asha Verma"


@pytest.mark.parametrize(
    "text",
    [
        "12345",  # too short
        "not a number",
        "9" * 500,  # not gzip
        str(int.from_bytes(gzip.compress(b"hello" * 100, mtime=0), "big")),  # no fields
    ],
)
def test_not_a_secure_qr(text):
    with pytest.raises(aadhaar_qr.NotSecureQr) as exc:
        aadhaar_qr.decode(text)
    assert str(exc.value) == "Not an Aadhaar Secure QR."


# ---------- field readers ----------


def lines(*texts, confidence=0.95):
    return [
        Line(t, confidence, 0, 40 * i, 400, 40 * i + 30) for i, t in enumerate(texts)
    ]


AADHAAR_SPECS = [
    ("name", "Name"),
    ("date_of_birth", "Date of birth"),
    ("aadhaar_number", "Aadhaar number"),
    ("address", "Address"),
]


def test_aadhaar_printed_text_only():
    found = read_fields(
        "AADHAAR",
        lines(
            "GOVERNMENT OF INDIA",
            "Asha Verma",
            "DOB: 14/08/1991",
            "FEMALE",
            FAKE_AADHAAR,
        ),
        AADHAAR_SPECS,
    )
    # Verhoeff: a real check, raised (0.95 + 0.10, at most 0.99).
    assert found["aadhaar_number"] == (FAKE_AADHAAR, 0.99)
    # A real date is only a format check: the engine's confidence.
    assert found["date_of_birth"] == ("1991-08-14", 0.95)
    # Found by position (no label): flagged for checking.
    assert found["name"] == ("Asha Verma", 0.79)
    assert found["address"] == (None, None)


def test_aadhaar_failing_verhoeff_is_returned_clearly_flagged():
    """Staff fix one digit instead of typing all 12 (trial finding T-2)."""
    found = read_fields("AADHAAR", lines("2345 6789 0125"), AADHAAR_SPECS)
    assert found["aadhaar_number"] == ("2345 6789 0125", 0.4)
    # Starting with 0 or 1 is never valid: returned the same way.
    found = read_fields(
        "AADHAAR", lines("Aadhaar number:", "0123 4567 8901"), AADHAAR_SPECS
    )
    assert found["aadhaar_number"] == ("0123 4567 8901", 0.4)
    # Low engine confidence stays low.
    found = read_fields(
        "AADHAAR", lines("2345 6789 0125", confidence=0.3), AADHAAR_SPECS
    )
    assert found["aadhaar_number"] == ("2345 6789 0125", 0.3)


def test_valid_aadhaar_number_wins_over_a_failing_one():
    found = read_fields("AADHAAR", lines("2345 6789 0125", FAKE_AADHAAR), AADHAAR_SPECS)
    assert found["aadhaar_number"] == (FAKE_AADHAAR, 0.99)


def test_aadhaar_virtual_id_is_ignored():
    vid = "VID: 9134 " + FAKE_AADHAAR
    found = read_fields("AADHAAR", lines(vid), AADHAAR_SPECS)
    assert found["aadhaar_number"] == (None, None)


def test_aadhaar_qr_values_win_and_matching_number_is_confident():
    qr = aadhaar_qr.decode(secure_qr_number())
    found = read_fields(
        "AADHAAR",
        lines("Someone Else", "DOB: 01/01/2000", FAKE_AADHAAR),
        AADHAAR_SPECS,
        qr,
    )
    assert found["name"] == ("Asha Verma", 0.99)
    assert found["date_of_birth"] == ("1991-08-14", 0.99)
    assert found["aadhaar_number"] == (FAKE_AADHAAR, 0.99)
    assert found["address"][1] == 0.99


def test_aadhaar_number_disagreeing_with_qr_is_below_the_review_threshold():
    qr = aadhaar_qr.decode(
        secure_qr_number(dict(QR_FIELDS, reference_id="9999" + "2026"))
    )
    found = read_fields("AADHAAR", lines(FAKE_AADHAAR), AADHAAR_SPECS, qr)
    value, confidence = found["aadhaar_number"]
    assert value == FAKE_AADHAAR
    assert confidence < ocr_fields.LOW_CONFIDENCE
    # The QR may be someone else's: its values are flagged too.
    assert found["name"] == ("Asha Verma", 0.4)
    assert found["date_of_birth"][1] == 0.4
    assert found["address"][1] == 0.4


PAN_SPECS = [
    ("name", "Name"),
    ("father_name", "Father's name"),
    ("date_of_birth", "Date of birth"),
    ("pan_number", "PAN"),
]


def test_pan_labelled_layout():
    found = read_fields(
        "PAN",
        lines(
            "INCOME TAX DEPARTMENT",
            "ABCPV1234K",
            "Name",
            "ASHA VERMA",
            "Father's Name",
            "RAMESH VERMA",
            "Date of Birth",
            "14/08/1991",
        ),
        PAN_SPECS,
    )
    # Names: no check can catch a wrong letter, so always confirmed by a
    # person (even from a labelled line). PAN and date: format checks only.
    assert found == {
        "name": ("ASHA VERMA", 0.79),
        "father_name": ("RAMESH VERMA", 0.79),
        "date_of_birth": ("1991-08-14", 0.95),
        "pan_number": ("ABCPV1234K", 0.95),
    }


def test_pan_old_layout_without_labels_is_flagged():
    found = read_fields(
        "PAN",
        lines(
            "INCOME TAX DEPARTMENT",
            "ASHA VERMA",
            "RAMESH VERMA",
            "14/08/1991",
            "ABCPV1234K",
        ),
        PAN_SPECS,
    )
    assert found["name"] == ("ASHA VERMA", 0.79)
    assert found["father_name"] == ("RAMESH VERMA", 0.79)


def test_pan_with_misread_characters_is_fixed_but_flagged():
    # 'O' read for '0'... in the digit part and '5' for 'S' in the letters.
    found = read_fields("PAN", lines("ABCP5 12O4 K"), PAN_SPECS)
    assert found["pan_number"] == ("ABCPS1204K", 0.79)


def test_pan_with_invalid_holder_type_is_not_found():
    found = read_fields("PAN", lines("ABCXV1234K"), PAN_SPECS)
    assert found["pan_number"] == (None, None)


def test_low_confidence_engine_reading_stays_low_even_when_valid():
    found = read_fields("PAN", lines("ABCPV1234K", confidence=0.5), PAN_SPECS)
    assert found["pan_number"] == ("ABCPV1234K", 0.5)


def test_rc_readers():
    found = read_fields(
        "RC",
        lines(
            "Regn. No: KA01AB1234",
            "Owner Name: Asha Verma",
            "Chassis No: MA3FJEB1S00123456",
            "Engine No: K12MN1234567",
            "Vehicle Class: MOTOR CAR",
        ),
        [
            ("registration_number", "Reg"),
            ("owner_name", "Owner"),
            ("chassis_number", "Chassis"),
            ("engine_number", "Engine"),
            ("vehicle_class", "Class"),
        ],
    )
    assert found["registration_number"] == ("KA01AB1234", 0.95)
    # No check for these: always confirmed by a person.
    assert found["owner_name"] == ("Asha Verma", 0.79)
    assert found["chassis_number"] == ("MA3FJEB1S00123456", 0.95)
    assert found["engine_number"] == ("K12MN1234567", 0.79)
    assert found["vehicle_class"] == ("MOTOR CAR", 0.79)


def test_rc_chassis_of_unusual_length_is_flagged():
    found = read_fields(
        "RC", lines("Chassis No: MA3FJEB1S0012"), [("chassis_number", "Chassis")]
    )
    assert found["chassis_number"] == ("MA3FJEB1S0012", 0.79)


def test_dl_and_validity():
    found = read_fields(
        "DRIVING_LICENCE",
        lines(
            "DL No: KA01 20190001234",
            "Name: Asha Verma",
            "Issue Date: 05-03-2019",
            "Valid Till: 04-03-2039",
        ),
        [
            ("name", "Name"),
            ("licence_number", "Licence"),
            ("valid_until", "Valid until"),
        ],
    )
    assert found == {
        "name": ("Asha Verma", 0.79),
        "licence_number": ("KA01 20190001234", 0.95),
        "valid_until": ("2039-03-04", 0.95),
    }


def test_validity_without_label_takes_latest_date_flagged():
    found = read_fields(
        "PUC",
        lines("Test date 01-02-2026", "Next 31-07-2026"),
        [("valid_until", "Valid until")],
    )
    assert found["valid_until"] == ("2026-07-31", 0.79)


def test_insurance_bill_and_address_proof():
    insurance = read_fields(
        "INSURANCE_POLICY",
        lines(
            "Policy No: 3001/12345678/00/000",
            "Period of Insurance: 01/04/2026 To midnight of 31/03/2027",
        ),
        [("policy_number", "Policy"), ("valid_until", "Valid until")],
    )
    assert insurance["policy_number"] == ("3001/12345678/00/000", 0.79)
    assert insurance["valid_until"] == ("2027-03-31", 0.95)
    bill = read_fields(
        "BILL",
        lines("Consumer No: 1234567890", "Amount Payable: Rs. 1,234.50"),
        [("consumer_number", "Consumer"), ("amount", "Amount")],
    )
    assert bill == {
        "consumer_number": ("1234567890", 0.79),
        "amount": ("1234.50", 0.95),
    }
    proof = read_fields(
        "ADDRESS_PROOF",
        lines(
            "Consumer Name: Asha Verma",
            "Address: 12, 2nd Cross",
            "MG Layout, Bengaluru 560001",
            "Units: 120",
        ),
        [("name", "Name"), ("address", "Address")],
    )
    assert proof["name"] == ("Asha Verma", 0.79)
    assert proof["address"] == ("12, 2nd Cross MG Layout, Bengaluru 560001", 0.79)


def test_unknown_type_and_key_use_the_generic_reader():
    found = read_fields(
        "RATION_CARD",
        lines(
            "Card Number: RC-778899",
            "Head of Family",
            "Asha Verma",
            "Issued 01/02/2020",
        ),
        [
            ("card_number", "Card number"),
            ("head_of_family", "Head of family"),
            ("issue_date", "Issued"),
            ("ward", "Ward"),
        ],
    )
    assert found == {
        "card_number": ("RC-778899", 0.79),
        "head_of_family": ("Asha Verma", 0.79),
        "issue_date": ("2020-02-01", 0.95),
        "ward": (None, None),
    }


def test_no_lines_means_every_field_not_found():
    for code in (
        "AADHAAR",
        "PAN",
        "RC",
        "DRIVING_LICENCE",
        "INSURANCE_POLICY",
        "PUC",
        "ADDRESS_PROOF",
        "BILL",
        None,
    ):
        found = read_fields(
            code, [], [("name", "Name"), ("valid_until", "Valid"), ("x", "X")]
        )
        assert set(found.values()) == {(None, None)}


# ---------- uncertain engine input never looks confident (B-2) ----------

ALL_TYPES = {
    "AADHAAR": (
        [
            "Name: Asha Verma",
            "DOB: 14/08/1991",
            FAKE_AADHAAR,
            "Address: 12, MG Road",
            "Goa 403507",
        ],
        AADHAAR_SPECS,
    ),
    "PAN": (
        [
            "ABCPV1234K",
            "Name",
            "ASHA VERMA",
            "Father's Name",
            "RAMESH VERMA",
            "Date of Birth",
            "14/08/1991",
        ],
        PAN_SPECS,
    ),
    "RC": (
        [
            "Regn. No: KA01AB1284",
            "Owner Name: Asha Verma",
            "Chassis No: MA3FJEB1S00123456",
            "Engine No: K12MN1234567",
            "Vehicle Class: MOTOR CAR",
            "Valid Till: 01-01-2035",
        ],
        [
            ("registration_number", "Reg"),
            ("owner_name", "Owner"),
            ("chassis_number", "Chassis"),
            ("engine_number", "Engine"),
            ("vehicle_class", "Class"),
            ("valid_until", "Valid until"),
        ],
    ),
    "DRIVING_LICENCE": (
        ["DL No: KA01 20190001234", "Name: Asha Verma", "Valid Till: 04-03-2039"],
        [("name", "Name"), ("licence_number", "Licence"), ("valid_until", "Valid")],
    ),
    "INSURANCE_POLICY": (
        ["Policy No: 3001/12345678", "Valid Till: 31/03/2027"],
        [("policy_number", "Policy"), ("valid_until", "Valid")],
    ),
    "PUC": (["Valid Upto: 31/07/2026"], [("valid_until", "Valid")]),
    "ADDRESS_PROOF": (
        ["Name: Asha Verma", "Address: 12, MG Road", "Goa 403507"],
        [("name", "Name"), ("address", "Address")],
    ),
    "BILL": (
        ["Consumer No: 1234567890", "Amount Payable: 1,234.50"],
        [("consumer_number", "Consumer"), ("amount", "Amount")],
    ),
    "SOMETHING_ELSE": (
        ["Card Number: RC-778899", "Issued 01/02/2020"],
        [("card_number", "Card number"), ("issue_date", "Issued")],
    ),
}


@pytest.mark.parametrize("code", sorted(ALL_TYPES))
@pytest.mark.parametrize("engine", [0.70, 0.72, 0.79])
def test_unsure_engine_readings_stay_below_the_review_threshold(code, engine):
    texts, specs = ALL_TYPES[code]
    found = read_fields(code, lines(*texts, confidence=engine), specs)
    assert any(value is not None for value, _ in found.values())
    for key, (value, confidence) in found.items():
        if value is not None:
            assert confidence < ocr_fields.LOW_CONFIDENCE, (code, key)


def test_verhoeff_valid_aadhaar_at_072_is_not_lifted():
    found = read_fields("AADHAAR", lines(FAKE_AADHAAR, confidence=0.72), AADHAAR_SPECS)
    assert found["aadhaar_number"] == (FAKE_AADHAAR, 0.72)
    qr = aadhaar_qr.decode(secure_qr_number())
    # Not even when the QR's last 4 digits agree.
    found = read_fields(
        "AADHAAR", lines(FAKE_AADHAAR, confidence=0.72), AADHAAR_SPECS, qr
    )
    assert found["aadhaar_number"] == (FAKE_AADHAAR, 0.72)


def test_verhoeff_bonus_only_from_a_confident_reading():
    assert ocr_fields.checked("x", 0.79) == ("x", 0.79)
    assert ocr_fields.checked("x", 0.80) == ("x", 0.9)
    assert ocr_fields.formatted("x", 0.85) == ("x", 0.85)


def test_misread_registration_cannot_create_a_vehicle():
    """vehicle_intake applies only values at >= 0.80: an unsure reading of
    the registration, and any owner name or engine number, wait for a
    person."""
    from app.services import vehicle_intake

    texts, specs = ALL_TYPES["RC"]
    found = read_fields("RC", lines(*texts, confidence=0.73), specs)
    values = {k: v for k, (v, _) in found.items()}
    confidences = {k: c for k, (_, c) in found.items()}
    clean, checks = vehicle_intake.assess(values, confidences)
    assert clean == {}
    assert {c["key"]: c["reason"] for c in checks} == {
        "registration_number": "low_confidence",
        "owner_name": "low_confidence",
        "chassis_number": "low_confidence",
        "engine_number": "low_confidence",
        # Client Phase 5: the class is offered too (free text: a person).
        "vehicle_class": "low_confidence",
    }

    # Clear reading: registration and chassis (format-checked) apply on
    # their own; owner name, engine number and class still wait for a person.
    found = read_fields("RC", lines(*texts, confidence=0.97), specs)
    values = {k: v for k, (v, _) in found.items()}
    confidences = {k: c for k, (_, c) in found.items()}
    clean, checks = vehicle_intake.assess(values, confidences)
    assert set(clean) == {"registration_number", "chassis_number"}
    assert {c["key"] for c in checks} == {
        "owner_name",
        "engine_number",
        "vehicle_class",
    }


# ---------- labels, addresses, type codes ----------


def test_labelled_one_line_address_and_title_lines():
    """Trial finding T-1: 'Address: ...' on one line; a title such as
    'Address proof (electricity bill)' is not a label."""
    found = read_fields(
        "AADHAAR",
        lines("Address:", "House 12, Sample Ward, Mapusa, Goa 403507"),
        AADHAAR_SPECS,
    )
    assert found["address"] == ("House 12, Sample Ward, Mapusa, Goa 403507", 0.79)
    found = read_fields(
        "ADDRESS_PROOF",
        lines(
            "Address proof (electricity bill)",
            "For the trial only.",
            "Name:",
            "Leena Kerkar",
            "Address:",
            "Flat 3, Sample Towers,",
            "Panaji, Goa 403001",
        ),
        [("name", "Name"), ("address", "Address")],
    )
    assert found["name"] == ("Leena Kerkar", 0.79)
    assert found["address"] == ("Flat 3, Sample Towers, Panaji, Goa 403001", 0.79)


def test_address_stops_at_the_next_label_and_drops_care_of():
    found = read_fields(
        "AADHAAR",
        lines(
            "Address: S/O Ramesh Verma, 12, MG Road,", "Mapusa", "Mobile:", "9000000000"
        ),
        AADHAAR_SPECS,
    )
    assert found["address"] == ("12, MG Road, Mapusa", 0.79)


@pytest.mark.parametrize(
    "code, expected",
    [
        ("AADHAAR", "AADHAAR"),
        ("aadhar", "AADHAAR"),
        ("Aadhaar-Card", "AADHAAR"),
        ("PAN_CARD", "PAN"),
        ("DL", "DRIVING_LICENCE"),
        ("driving license", "DRIVING_LICENCE"),
        ("RC_BOOK", "RC"),
        ("PUCC", "PUC"),
        ("INSURANCE", "INSURANCE_POLICY"),
        ("ELECTRICITY_BILL", "BILL"),
        ("ration card", "RATION_CARD"),
        (None, None),
    ],
)
def test_type_code_variants(code, expected):
    assert ocr_fields.canonical_type(code) == expected


def test_type_code_variant_uses_the_right_reader():
    found = read_fields("PAN_CARD", lines("ABCPV1234K"), PAN_SPECS)
    assert found["pan_number"] == ("ABCPV1234K", 0.95)


# ---------- large Secure QR (B-1) ----------


def test_secure_qr_over_python_digit_limit_decodes():
    import random

    photo = random.Random(7).randbytes(2048)
    number = aadhaar_qr.encode_for_tests(QR_FIELDS, photo=photo)
    assert len(number) >= 5000
    data = aadhaar_qr.decode(number)
    assert (data.name, data.aadhaar_last4) == ("Asha Verma", FAKE_AADHAAR_DIGITS[-4:])


def test_chunked_number_conversion_round_trips():
    for value in (0, 7, 10**999, 10**1000, 10**4321 + 12345, 2**30000 - 1):
        assert aadhaar_qr.digits_to_int(aadhaar_qr.int_to_digits(value)) == value


# ---------- round 2: label prefixes, care-of ----------


def test_bilingual_label_residue_before_the_label():
    """'Name' and 'Address:' in bilingual labels lose their Hindi part
    (review R2-S2); a short prefix before the label is allowed."""
    specs = [("name", "Name"), ("address", "Address")]
    found = read_fields(
        "ADDRESS_PROOF",
        lines("/ Name", "ASHA VERMA", "TT / Address:", "12 MG Road, Mapusa 403507"),
        specs,
    )
    assert found == {
        "name": ("ASHA VERMA", 0.79),
        "address": ("12 MG Road, Mapusa 403507", 0.79),
    }
    found = read_fields(
        "ADDRESS_PROOF", lines("- Name: Asha Verma", "- Address: 12 MG Road"), specs
    )
    assert found == {
        "name": ("Asha Verma", 0.79),
        "address": ("12 MG Road", 0.79),
    }


def test_labels_inside_longer_titles_still_do_not_match():
    specs = [("name", "Name"), ("address", "Address")]
    found = read_fields(
        "ADDRESS_PROOF",
        lines("Address proof (electricity bill)", "12 MG Road", "Father's Name", "X Y"),
        specs,
    )
    assert found == {"name": (None, None), "address": (None, None)}
    found = read_fields(
        "ADDRESS_PROOF",
        lines("Electricity bill / Address proof", "12 MG Road"),
        specs,
    )
    assert found["address"] == (None, None)


@pytest.mark.parametrize(
    "address, expected",
    [
        ("S/O Ramesh Verma 12 MG Road, Mapusa", "12 MG Road, Mapusa"),
        ("D/O Ramesh Verma, 12, 2nd Cross", "12, 2nd Cross"),
        ("S/O Ramesh Verma,12 MG Road", "12 MG Road"),
        ("C/O: Asha, House 5, Goa", "House 5, Goa"),
        ("W/O Ravi H.No.12, Goa", "H.No.12, Goa"),
        ("12 MG Road, Mapusa", "12 MG Road, Mapusa"),
        ("W/O Ravi Kumar", None),
        (None, None),
    ],
)
def test_strip_care_of_removes_only_the_name(address, expected):
    assert ocr_fields.strip_care_of(address) == expected
