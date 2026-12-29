"""Where a value stands on the paper (Round 32): expiry dates, the older
Goa RC card, address proofs and a PAN that is no PAN.

Papers print several dates, and the one beside or under "valid until" is
not always the next one read. Each layout here is invented (fake numbers
and names) and given as boxes with positions, so no engine is needed.
"""

import pytest
from ocr_samples import FAKE_CHASSIS, FAKE_ENGINE
from person_samples import MORE_PAPERS, OWNER, PAPERS, REG

from app.services.integration import document_kind as kinds
from app.services.integration import ocr_fields as f
from app.services.integration.ocr_fields import NOT_FOUND, Line, reading_order

SURE = 0.95
MARKED = 0.79


def boxes(*items, confidence=SURE):
    """(x, y, text): a box 24 high, 12 wide for every character."""
    return reading_order(
        [Line(t, confidence, x, y, x + 12 * len(t), y + 24) for x, y, t, *_ in items]
    )


def rows(*texts, x=40, y=100, gap=40):
    return [(x, y + i * gap, text) for i, text in enumerate(texts)]


def read(code, items, *keys):
    found = f.read_fields(code, boxes(*items), [(k, k) for k in keys])
    return found[keys[0]] if len(keys) == 1 else found


# ---------- a policy's end date ----------

END = ("2027-01-01", SURE)
POLICIES = {
    "one line": rows("Period of Insurance: 02/01/2026 00:00 To 01/01/2027 Midnight"),
    "two lines": rows(
        "Period of Insurance: From 00:00 hrs on 02/01/2026",
        "To Midnight of 01/01/2027",
    ),
    "from and to under the heading": rows(
        "Period of Insurance", "From : 02/01/2026 00:00 Hrs", "To : 01/01/2027 Midnight"
    ),
    "effective from, expiry date": rows(
        "Effective From: 02/01/2026 00:01", "Expiry Date: 01/01/2027 23:59"
    ),
    "start and end date": rows(
        "Policy Start Date: 02/01/2026", "Policy End Date: 01/01/2027"
    ),
    "label left, dates right": [
        (40, 100, "Period of Insurance"),
        (400, 100, "From 02/01/2026 00:00"),
        (400, 140, "To 01/01/2027 23:59"),
        (40, 180, "Geographical Area"),
        (400, 180, "India"),
    ],
    "from and to as columns": [
        (40, 100, "Period of Insurance"),
        (400, 100, "From"),
        (700, 100, "To"),
        (400, 140, "02/01/2026"),
        (700, 140, "01/01/2027"),
    ],
    "each label over its date": [
        (40, 100, "Policy No"),
        (400, 100, "Valid From"),
        (700, 100, "Valid Upto"),
        (40, 140, "4521/2026/778899"),
        (400, 140, "02/01/2026"),
        (700, 140, "01/01/2027"),
    ],
    "own damage first, then third party": [
        (40, 100, "Cover"),
        (400, 100, "Period From"),
        (700, 100, "To"),
        (40, 140, "Own Damage"),
        (400, 140, "02/01/2026"),
        (700, 140, "01/01/2027"),
        (40, 180, "Third Party"),
        (400, 180, "02/01/2026"),
        (700, 180, "01/01/2031"),
    ],
    "the issue date in between": [
        (40, 100, "Period of Insurance: From 02/01/2026"),
        (700, 100, "Policy issued on"),
        (950, 100, "05/01/2026"),
        (40, 140, "To Midnight of 01/01/2027"),
    ],
    "the previous policy in two boxes": [
        (40, 100, "Previous Policy Expiry"),
        (400, 100, "01/01/2030"),
        (40, 140, "Valid Till"),
        (400, 140, "01/01/2027"),
    ],
}


@pytest.mark.parametrize("name", POLICIES)
def test_a_policy_ends_when_its_period_ends(name):
    items = POLICIES[name]
    assert read("INSURANCE_POLICY", items, "valid_until") == END
    # The type's other name for the same date is no empty second box.
    assert read("INSURANCE_POLICY", items, "insurance_valid_until") == END


@pytest.mark.parametrize("name", POLICIES)
def test_the_vehicle_form_gets_the_same_date(name):
    found = kinds.read_form(
        "INSURANCE_POLICY",
        kinds.VEHICLE,
        boxes(*POLICIES[name]),
        [("insurance_valid_until", "Insurance valid until")],
    )
    assert found["insurance_valid_until"] == END


@pytest.mark.parametrize(
    "texts",
    [
        ("Period of Insurance: From 02/01/2026",),
        ("Valid From: 02/01/2026",),
        ("Effective From: 02/01/2026", "Premium Rs. 6,512.00"),
        ("Date of Issue: 02/01/2026",),
        ("Valid Till:", "Date of Issue: 02/01/2026"),
    ],
)
def test_a_start_or_issue_date_alone_never_looks_sure(texts):
    value, confidence = read("INSURANCE_POLICY", rows(*texts), "valid_until")
    assert value is None or confidence <= MARKED


@pytest.mark.parametrize(
    "code, texts",
    [
        ("INSURANCE_POLICY", ("Start Date: 02/01/2026", "Receipt Date: 28/12/2025")),
        ("DRIVING_LICENCE", ("DOI : 05-03-2019", "DOB : 14-08-1991")),
        ("PUC", ("Date of Testing: 06/07/2026", "Date of Registration: 12/03/2019")),
    ],
)
def test_a_paper_without_an_expiry_date_gives_none(code, texts):
    """Not even marked: a start date in the box is easily confirmed."""
    assert read(code, rows(*texts), "valid_until") == NOT_FOUND


def test_a_neighbours_value_is_no_label():
    items = [
        (40, 100, "Name"),
        (400, 100, "Address"),
        (760, 100, "Validity Upto"),
        (40, 130, "A TESTCASE"),
        (400, 130, "12 TEST ROAD TO MAPUSA"),
        (760, 130, "05/01/2027"),
    ]
    assert read("PUC", items, "valid_until") == ("2027-01-05", SURE)


def test_an_expiry_before_the_issue_date_is_marked():
    items = rows("Issue Date: 05/03/2026", "Valid Till: 04/03/2025")
    for code in ("INSURANCE_POLICY", "DRIVING_LICENCE", "PUC"):
        assert read(code, items, "valid_until") == ("2025-03-04", MARKED)


# ---------- a driving licence ----------


def licence(*columns, y=180):
    items = [(40, 120, "GA07 20190001234")]
    for i, (label, value) in enumerate(columns):
        items += [(40 + 300 * i, y, label), (40 + 300 * i, y + 30, value)]
    return items


ISSUED = ("Issue Date", "05-03-2019")
PRIVATE = ("Validity (NT)", "04-03-2039")
TRANSPORT = ("Validity (TR)", "04-03-2029")


@pytest.mark.parametrize(
    "items",
    [
        licence(ISSUED, PRIVATE, TRANSPORT),
        licence(ISSUED, TRANSPORT, PRIVATE),
        licence(PRIVATE, ISSUED),
        licence(ISSUED, TRANSPORT, ("Valid Upto", "04-03-2039")),
        rows("Validity (TR): 04-03-2029", "Name: A TESTCASE", "Valid Upto: 04-03-2039"),
        rows("Valid Till: 04-03-2029 (TR)", "Valid Till: 04-03-2039 (NT)"),
        licence(ISSUED, ("Validity(NT)", "04-03-2039")),
        rows("DOI : 05-03-2019", "Valid Till : 04-03-2039 (NT)"),
        [
            *rows("DOI : 05-03-2019", "Valid Till : 04-03-2039 (NT)"),
            (520, 140, "04-03-2029 (TR)"),
        ],
        rows("Issue Date: 05-03-2019", "Validity: 05-03-2019 to 04-03-2039"),
        [
            (40, 100, "Date of Issue"),
            (300, 100, "05-03-2019"),
            (40, 140, "Date of Expiry"),
            (300, 140, "04-03-2039"),
        ],
    ],
)
def test_a_licence_is_valid_until_its_validity_date(items):
    assert read("DRIVING_LICENCE", items, "valid_until") == ("2039-03-04", SURE)


def test_two_validity_dates_that_nothing_tells_apart_are_marked():
    items = licence(ISSUED, ("Valid Upto", "04-03-2039"), ("Validity", "04-03-2029"))
    found = read("DRIVING_LICENCE", items, "valid_until")
    assert found == ("2039-03-04", MARKED)


def test_a_transport_only_licence_gives_that_date():
    items = licence(ISSUED, TRANSPORT)
    assert read("DRIVING_LICENCE", items, "valid_until") == ("2029-03-04", SURE)


def test_a_licence_with_an_empty_validity_never_takes_the_issue_date_for_sure():
    items = [
        (40, 180, "Issue Date"),
        (340, 180, "Validity (NT)"),
        (40, 210, "05-03-2019"),
    ]
    value, confidence = read("DRIVING_LICENCE", items, "valid_until")
    assert value is None or confidence <= MARKED


# ---------- a PUC certificate, a permit, a fitness certificate ----------


@pytest.mark.parametrize("key", ["valid_until", "pucc_valid_until"])
@pytest.mark.parametrize(
    "items",
    [
        [
            (40, 120, "Registration No."),
            (400, 120, "Date"),
            (700, 120, "Validity Upto"),
            (40, 150, REG),
            (400, 150, "06/07/2026"),
            (700, 150, "05/01/2027"),
        ],
        rows("Date of Testing: 06/07/2026", "Certificate valid upto", "05/01/2027"),
        [
            (40, 100, "Valid Upto"),
            (400, 100, "Tested On"),
            (40, 130, "05/01/2027"),
            (400, 130, "06/07/2026"),
        ],
        rows("Validity: 06/07/2026 to 05/01/2027"),
    ],
)
def test_a_puc_is_valid_until_its_validity_date(items, key):
    assert read("PUC", items, key) == ("2027-01-05", SURE)


@pytest.mark.parametrize("kind", ["PERMIT", "FITNESS", "TAX"])
def test_a_period_on_another_vehicle_paper(kind):
    items = rows("Issue Date: 01/02/2026", "Valid from 10/02/2026", "to 09/02/2031")
    assert read(f.vehicle_code(kind), items, "valid_until") == ("2031-02-09", SURE)


# ---------- the older Goa RC card and book ----------


@pytest.mark.parametrize(
    "engine, chassis",
    [
        ("E. NO.", "CH. NO."),
        ("E.NO", "CH.NO"),
        ("E NO :", "CH NO :"),
        ("Eng. No.", "Ch. No."),
    ],
)
def test_the_short_labels_of_the_older_card(engine, chassis):
    items = [
        (40, 100, "COLOUR: RED"),
        (560, 100, engine),
        (700, 100, FAKE_ENGINE),
        (40, 130, "MFR: SAMPLE MOTORS LTD"),
        (560, 130, chassis),
        (700, 130, FAKE_CHASSIS),
    ]
    found = read("RC", items, "engine_number", "chassis_number")
    assert found["engine_number"] == (FAKE_ENGINE, MARKED)
    assert found["chassis_number"] == (FAKE_CHASSIS, SURE)


@pytest.mark.parametrize("join", [":", " : ", "", ". "])
def test_the_number_in_the_labels_own_box(join):
    items = rows(f"CH.NO{join}{FAKE_CHASSIS}", f"E.NO{join}{FAKE_ENGINE}")
    found = read("RC", items, "engine_number", "chassis_number")
    assert found["engine_number"] == (FAKE_ENGINE, MARKED)
    assert found["chassis_number"] == (FAKE_CHASSIS, SURE)


@pytest.mark.parametrize(
    "text",
    ["PHONE NO: 98765 43210", "HOUSE NO 12345A", "CHD SERIAL NO 12345", "TECHNO 45678"],
)
def test_other_numbers_are_no_engine_number(text):
    found = read("RC", rows(text), "engine_number", "chassis_number")
    assert found == {"engine_number": NOT_FOUND, "chassis_number": NOT_FOUND}


def test_the_class_is_not_the_body_type():
    items = [(560, 100, "BODY TYPE SOLO"), (40, 140, "CLASS: M/CYCLE")]
    assert read("RC", items, "vehicle_class") == ("M/CYCLE", MARKED)
    assert read("RC", items[:1], "vehicle_class") == ("SOLO", MARKED)


# ---------- an address proof on a job ----------

PROOFS = {
    name: paper
    for name, paper in {**PAPERS, **MORE_PAPERS}.items()
    if name
    in (
        "voter_id",
        "electricity_bill",
        "residence_certificate",
        "ration_card",
        "passbook",
        "water_bill",
        "gas_book",
        "rent_agreement",
    )
}


@pytest.mark.parametrize("name", PROOFS)
def test_an_address_proof_gives_the_same_person_as_the_customer_form(name):
    paper = PROOFS[name]
    found = read("ADDRESS_PROOF", paper.items, "name", "address")
    assert found["name"][0] == paper.name
    assert (found["address"][0] or "").replace(",", "") == (
        paper.address or ""
    ).replace(",", "")
    # Nothing on such a paper can be checked: always for a person.
    assert all(c is None or c <= MARKED for _, c in found.values())


def test_an_address_ends_before_the_next_rows():
    items = [
        (40, 100, "Name"),
        (300, 100, OWNER),
        (40, 140, "Address"),
        (300, 140, "H NO 12/A TEST WADDO MAPUSA"),
        (40, 180, "Due Date"),
        (300, 180, "17-12-2026"),
        (40, 220, "This is a computer generated bill"),
    ]
    found = read("ADDRESS_PROOF", items, "name", "address")
    assert found["name"][0] == OWNER
    assert found["address"][0] == "H NO 12/A TEST WADDO MAPUSA"


# ---------- a PAN that is no PAN ----------

PAN_CARD = ("INCOME TAX DEPARTMENT", "Permanent Account Number Card")


@pytest.mark.parametrize(
    "texts",
    [
        (*PAN_CARD, "ABC1234567", "Name", "ASHA TESTCASE"),
        ("INCOME TAX DEPARTMENT", "ASHA TESTCASE", "14/08/1991", "ABC1234567"),
        ("PAN: ABC1234567",),
    ],
)
def test_a_number_that_fails_the_pan_format_is_shown_and_marked(texts):
    assert read("PAN", rows(*texts), "pan_number") == ("ABC1234567", 0.4)


@pytest.mark.parametrize(
    "texts",
    [
        # Not a PAN card, and no PAN label.
        ("Reference", "ABC1234567"),
        # Two such numbers: no guess.
        ("INCOME TAX DEPARTMENT", "ABC1234567", "XYZ7654321"),
        # A phone number, a date, a vehicle, a word.
        (*PAN_CARD, "9876543210"),
        (*PAN_CARD, "14/08/1991"),
        (*PAN_CARD, "GA07AB1234"),
        (*PAN_CARD, "GOVERNMENT"),
    ],
)
def test_nothing_else_is_shown_as_a_pan(texts):
    assert read("PAN", rows(*texts), "pan_number") == NOT_FOUND


def test_a_right_pan_wins_over_one_that_is_not():
    items = rows(*PAN_CARD, "ABC1234567", "ABCPV1234K")
    assert read("PAN", items, "pan_number") == ("ABCPV1234K", SURE)
