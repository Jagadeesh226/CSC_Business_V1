"""The newer RC smart card (28 Dec 2026): labels above values in columns, so
printed words, the address and other dates come between a label and its
value. Fake values only; the order of the lines is the real card's."""

import ocr_samples as s
import pytest

from app.services.integration import document_kind as kinds
from app.services.integration import ocr_fields as f
from app.services.integration.ocr_fields import NOT_FOUND, Line

FRONT = (
    "Indian Union Vehicle Registration Certificate",
    "Issued by Karnataka",
    "Regn. Number",
    "Date of Regn.",
    "Regn. Validity",
    s.FAKE_REG,
    "10-01-2020",
    "09-01-2035",
    "Chassis Number",
    "Owner",
    s.FAKE_CHASSIS,
    "Serial",
    "1",
    "Engine / Motor Number",
    s.FAKE_ENGINE,
    "Owner Name",
    "ASHA VERMA",
    "Son / Wife / Daughter of (In case of Individual Owner)",
    "Fuel",
    "RAVI VERMA",
    "PETROL",
    "Address",
    "Emission Norms",
    "H NO 123 MG ROAD, SAMPLE NAGAR,",
    "BENGALURU, KA, 560001",
    "BHARAT STAGE VI",
)
BACK = (
    "Vehicle Class:",
    "Motor Car",
    "Regn. Number",
    "Maker's Name",
    s.FAKE_REG,
    "SAMPLE INDIA PVT LTD",
    "Colour",
    "WHITE",
    "Registering Authority",
    "CARD202001100001",
    "SAMPLE RTO",
)


def lines(*texts):
    return [Line(text, 0.95) for text in texts]


def form(*texts):
    return kinds.read_form(
        "RC", kinds.VEHICLE, lines(*texts), list(kinds.VEHICLE_FIELDS)
    )


def swapped(texts, a, b):
    out = list(texts)
    i, j = out.index(a), out.index(b)
    out[i], out[j] = out[j], out[i]
    return tuple(out)


def test_the_card_gives_its_own_values():
    found = form(*FRONT, *BACK)
    assert found["registration_number"][0] == s.FAKE_REG
    assert found["chassis_number"][0] == s.FAKE_CHASSIS
    assert found["engine_number"] == (s.FAKE_ENGINE, 0.79)
    assert found["fuel_type"][0] == "PETROL"
    assert found["emission_norm"] == ("BHARAT STAGE VI", 0.79)
    assert found["registration_date"][0] == "2020-01-10"
    assert found["vehicle_class"][0] == "Motor Car"
    assert found["registering_authority"][0] == "SAMPLE RTO"


def test_the_card_read_by_the_real_engine():
    from app.services.integration import ocr_local
    from app.services.integration.ocr import FieldSpec

    out = ocr_local.LocalOcrProvider().extract(
        s.png(s.rc_smart_card()),
        "image/png",
        [FieldSpec(k, label) for k, label in kinds.VEHICLE_FIELDS],
        60,
        document_type_code=kinds.form_code(kinds.VEHICLE),
    )
    assert out.detected_type == "RC"
    found = {k: field.value for k, field in out.fields.items()}
    assert found["registration_number"] == s.FAKE_REG
    # Names are found by their place on the card.
    assert found["owner_name"].upper() == "ASHA VERMA"
    assert found["chassis_number"] == s.FAKE_CHASSIS
    assert found["engine_number"] == s.FAKE_ENGINE
    assert found["emission_norm"] == "BHARAT STAGE VI"
    assert found["registration_date"] == "2020-01-10"
    assert found["fuel_type"] == "PETROL"


def test_a_missing_number_is_not_found_never_a_printed_word():
    texts = [t for t in FRONT if t not in (s.FAKE_CHASSIS, s.FAKE_ENGINE)]
    found = form(*texts, *BACK)
    assert found["chassis_number"] == NOT_FOUND
    assert found["engine_number"] == NOT_FOUND


def test_a_missing_norm_is_not_found_never_the_address():
    found = form(*[t for t in FRONT if t != "BHARAT STAGE VI"], *BACK)
    assert found["emission_norm"] == NOT_FOUND


@pytest.mark.parametrize(
    "printed, norm",
    [
        ("BHARAT STAGE III", "BHARAT STAGE III"),
        ("Bharat Stage IV", "BHARAT STAGE IV"),
        ("BHARAT (TREM) STAGE III A", "BHARAT (TREM) STAGE III A"),
        ("BS-VI", "BS-VI"),
        ("BS4", "BS4"),
        ("EURO 2", "EURO 2"),
        ("NOT AVAILABLE", None),
        ("SAMPLE NAGAR", None),
    ],
)
def test_what_an_emission_norm_looks_like(printed, norm):
    found = form("Certificate of Registration", "Emission Norms", printed)
    assert found["emission_norm"][0] == norm


@pytest.mark.parametrize(
    "texts, chassis, engine",
    [
        # Both labels first, then both values.
        (
            ("Chassis No", "Engine No", s.FAKE_CHASSIS, s.FAKE_ENGINE),
            s.FAKE_CHASSIS,
            s.FAKE_ENGINE,
        ),
        (("Engine/Motor No.: " + s.FAKE_ENGINE,), None, s.FAKE_ENGINE),
        (("Motor Number", s.FAKE_ENGINE), None, s.FAKE_ENGINE),
        (("Engine No", "G4FC DU123456"), None, "G4FCDU123456"),
        # An older, shorter chassis number.
        (("Chassis No: 98765AB43210",), "98765AB43210", None),
        # The owner's serial, the vehicle's own number, a date and an
        # address are never a chassis or an engine number.
        (("Chassis Number", "Owner Serial 01"), None, None),
        (("Chassis Number", s.FAKE_REG), None, None),
        (("Engine Number", "10-01-2020"), None, None),
        (("Engine Number", "FLAT 12 GREEN PARK"), None, None),
    ],
)
def test_chassis_and_engine_numbers(texts, chassis, engine):
    found = form("Certificate of Registration", f"Regn. No: {s.FAKE_REG}", *texts)
    assert (found["chassis_number"][0], found["engine_number"][0]) == (chassis, engine)


RC = [
    ("registration_number", "Registration no."),
    ("registration_date", "Registration date"),
    ("valid_until", "Valid until"),
]


def read(*texts):
    found = f.read_fields("RC", lines(*texts), RC, None)
    return found["registration_date"][0], found["valid_until"][0]


def test_the_registration_date_is_never_the_validity():
    assert read(*FRONT) == ("2020-01-10", "2035-01-09")
    # The two values the other way round on a tilted photo.
    assert read(*swapped(FRONT, "10-01-2020", "09-01-2035")) == (
        "2020-01-10",
        "2035-01-09",
    )


def test_a_card_without_a_validity_date_has_none():
    texts = tuple("As per Fitness" if t == "09-01-2035" else t for t in FRONT)
    assert read(*texts) == ("2020-01-10", None)


def test_dates_beside_their_own_labels_are_read_as_before():
    assert read(
        f"Regn. No: {s.FAKE_REG}",
        "Date of Regn: 10-01-2020",
        "Regn. Validity: 09-01-2035",
    ) == ("2020-01-10", "2035-01-09")
