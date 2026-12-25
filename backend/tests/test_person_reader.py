"""Owner, 25 Dec 2026: "while creating new customer some people might come
with rc or any vehicle related documents ... make it compatible with any
documents". Whose document it is, whatever the label is called.

Every name, number and address is FAKE (``person_samples``).
"""

import person_samples as p
import pytest
from ocr_samples import png

from app.services.integration import document_kind as kinds
from app.services.integration import ocr_fields as f
from app.services.integration import ocr_local, person_reader
from app.services.integration.ocr import FieldSpec
from app.services.integration.ocr_fields import NOT_FOUND, Line

NAME = "Ricardo Testcase"


def lines(*texts, conf=0.95):
    return kinds.lines_from_text("\n".join(texts), conf)


def name(*texts, kind=None):
    return person_reader.name(lines(*texts), kind)[0]


def address(*texts, kind=None):
    return person_reader.address(lines(*texts), kind)[0]


# ---------- how papers name their person ----------


@pytest.mark.parametrize(
    "text",
    [
        "Owner Name: {}",
        "OWNER'S NAME : {}",
        "Owner : {}",
        "OwnerName {}",
        "Name of Owner {}",
        "Name of the Registered Owner: {}",
        "Full Name of Registered Owner - {}",
        "Regd. Owner: {}",
        "Registered Owner's Name: {}",
        "Vehicle Owner Name: {}",
        "Owner Name: Mr. {}",
        "Owner Name: MRS {} W/O Suresh Sample",
        "Owner Name: {} S/O: Suresh Sample",
        "Owner Name: {} (1)",
        "Regn No: GA07AB1234  Owner Name: {}  Fuel: PETROL",
        "Name: Shri. {}",
        "NAME {}",
    ],
)
def test_the_owner_on_an_rc(text):
    assert name(text.format(NAME), kind="RC") == NAME


@pytest.mark.parametrize(
    "kind, text",
    [
        ("INSURANCE_POLICY", "Insured Name: {}"),
        ("INSURANCE_POLICY", "Insured's Name : Mr {}"),
        ("INSURANCE_POLICY", "Name of the Insured {}"),
        ("INSURANCE_POLICY", "Policyholder Name: {}"),
        ("INSURANCE_POLICY", "Name of Policy Holder: {}"),
        ("INSURANCE_POLICY", "Proposer Name: {}"),
        ("INSURANCE_POLICY", "Insured: {}"),
        ("PERMIT", "Name of the Permit Holder: {}"),
        ("PERMIT", "Holder's Name: {}"),
        ("TAX", "Received with thanks from Shri {}"),
        ("TAX", "Paid By: {}"),
        ("FITNESS", "Name of the Owner: {}"),
        ("PUC", "Vehicle Owner Name: {}"),
    ],
)
def test_the_person_on_a_vehicles_other_papers(kind, text):
    assert name(text.format(NAME), kind=kind) == NAME


@pytest.mark.parametrize(
    "text",
    [
        "Elector's Name: {}",
        "Name of Elector: {}",
        "Head of Family: {}",
        "Name of the Head of the Household: {}",
        "Account Holder Name: {}",
        "A/C Name: {}",
        "Consumer Name: {}",
        "Customer: {}",
        "Employee Name: {}",
        "Name of Employee: {}",
        "Buyer's Name: {}",
        "Bill To: {}",
        "Name of the Licensee: {}",
        "Tax Payer Name: {}",
        "Full Name: {}",
        "Name (in English): {}",
        "Name in full: {}",
        "1. Name of the Student in full: {}",
        "Name of the Transferee: {}",
        "Name (as per Aadhaar): {}",
        "This is to certify that Shri {} son of Shri Suresh Sample",
        "Certified that Smt. {} is a resident of Mapusa",
        # No better label: an owner may be named on any paper.
        "Owner Name: {}",
    ],
)
def test_the_person_on_any_other_paper(text):
    assert name(text.format(NAME)) == NAME


def test_the_value_may_stand_under_its_label():
    assert name("Owner Name", NAME, "Son/Daughter/Wife of", "X Y", kind="RC") == NAME
    assert name("Name & Address of the Insured", f"Mr {NAME}", kind="PUC") == NAME


@pytest.mark.parametrize(
    "surname",
    ["Ricardo", "Dobariya", "Bankar", "Engineer", "Sevak", "Billu", "D'Souza"],
)
def test_names_that_have_a_printed_word_inside(surname):
    assert name(f"Name: Asha {surname}") == f"Asha {surname}"
    assert name(f"Owner Name: {surname} Naik", kind="RC") == f"{surname} Naik"


@pytest.mark.parametrize(
    "text, expected",
    [
        ("Shri Kant", "Shri Kant"),  # a name, not a title
        ("Shri Ravi Naik", "Ravi Naik"),
        ("MS Testcase", "MS Testcase"),  # initials
        ("Ms. Asha Testcase", "Asha Testcase"),
        ("Dr Asha Testcase", "Asha Testcase"),
        ("Asha Testcase, aged 34", "Asha Testcase"),
        ("Asha Testcase Mobile 9876543210", "Asha Testcase"),
        ("CASH", None),
        ("GA07AB1234", None),
        ("PETROL 110", None),
        ("Fuel", None),
    ],
)
def test_a_name_without_title_and_relation(text, expected):
    assert person_reader.clean(text) == expected


def test_a_firm_may_own_a_vehicle_but_is_not_a_customer_by_a_name_label():
    firm = "TEST TRADERS PVT LTD"
    assert name(f"Owner Name: M/S {firm}", kind="RC") == firm
    assert name(f"Insured Name: {firm}", kind="INSURANCE_POLICY") == firm
    assert name(f"Name: {firm}") is None


@pytest.mark.parametrize(
    "kind, texts",
    [
        ("RC", (f"Owner Narne: {NAME}",)),
        ("RC", (f"0wner Name: {NAME}",)),
        (None, (f"Name of Employee: {NAME}",)),
        (None, (f"This is to certfy that Shr {NAME} son of Suresh",)),
        (None, ("Sumame", "Testcase", "Given Name(s)", "Ricardo")),
        # A receipt with nobody else on it: who paid.
        (None, (f"Received with thanks from Mr {NAME}", "Paid by: CASH")),
    ],
)
def test_letters_a_poor_photo_mixes_up(kind, texts):
    assert name(*texts, kind=kind) == NAME


# ---------- never somebody else ----------


@pytest.mark.parametrize(
    "kind, texts",
    [
        ("RC", ("Son/Wife/Daughter of: Suresh Sample",)),
        ("RC", ("S/W/D of: Suresh Sample",)),
        ("RC", ("Father's Name: Suresh Sample",)),
        ("RC", ("Previous Owner Name: Suresh Sample",)),
        ("RC", ("Maker's Name: Sample Motors",)),
        ("RC", ("Financier Name: Test Bank Ltd",)),
        ("RC", ("Owner Serial: 1",)),
        ("RC", ("Owner Sr. No", "Fuel", "PETROL")),
        ("RC", ("Owner Name", "Fuel", "PETROL")),
        ("RC", ("Owner's Address: Test Waddo",)),
        ("RC", ("Owner Name: R*****O T******E",)),
        ("INSURANCE_POLICY", ("Nominee Name: Sita Sample",)),
        ("INSURANCE_POLICY", ("Agent Name: Peter Agent",)),
        ("INSURANCE_POLICY", ("Insured Declared Value: 50000",)),
        ("TAX", ("Paid by: CASH",)),
        ("TAX", ("Paid by: UPI",)),
        (None, ("Father's Name: Suresh Sample",)),
        (None, ("Name of the Father: Suresh Sample",)),
        (None, ("Landlord Name: Peter Sample",)),
        # A rent agreement's owner is the landlord.
        (None, ("RENT AGREEMENT", "Owner Name: Peter Sample")),
        # A letter without an address under it is no evidence.
        (None, ("To,", "Asha Testcase", "Dear Madam")),
        (None, ("Certified that the above is correct",)),
        (None, ("Customer Care: Peter Sample",)),
        (None, ("Customer", "Peter Sample")),  # a heading
        (None, ("Name of the Transferor: Peter Sample",)),
    ],
)
def test_never_another_person_or_a_guess(kind, texts):
    assert name(*texts, kind=kind) is None


def test_the_tenant_not_the_owner_of_a_rented_house():
    texts = ("RENT AGREEMENT", "Owner Name: Peter Sample", "Tenant Name: Asha Testcase")
    assert name(*texts) == "Asha Testcase"


def test_the_insured_not_the_nominee_or_the_agent():
    texts = (
        "Agent Name: Peter Agent",
        "Insured Name: Asha Testcase",
        "Nominee Name: Sita Sample",
    )
    assert name(*texts, kind="INSURANCE_POLICY") == "Asha Testcase"


# ---------- two columns ----------


def box(x, y, text, width=None, height=24):
    return Line(text, 0.95, x, y, x + (width or 12 * len(text)), y + height)


def test_columns_side_by_side_are_kept_apart():
    page = f.reading_order(
        [
            box(30, 100, "Owner Name"),
            box(500, 100, "Fuel"),
            box(30, 132, "ASHA TESTCASE"),
            box(500, 132, "PETROL"),
            box(30, 180, "Address"),
            box(500, 180, "Emission Norms"),
            box(30, 212, "12 TEST WADDO"),
            box(500, 212, "BHARAT STAGE IV"),
            box(30, 244, "MAPUSA GOA 403507"),
            box(500, 244, "SAMPLE MOTORS"),
        ]
    )
    assert person_reader.name(page, "RC") == ("ASHA TESTCASE", 0.79)
    assert person_reader.address(page, "RC") == (
        "12 TEST WADDO MAPUSA GOA 403507",
        0.79,
    )


def test_a_colon_in_a_box_of_its_own():
    page = []
    for y, label, value in (
        (100, "OWNER", "ASHA TESTCASE"),
        (150, "S/O", "SURESH SAMPLE"),
        (200, "ADD", "12 TEST WADDO"),
        (250, None, "MAPUSA GOA 403507"),
    ):
        if label:
            page += [box(30, y, label), box(260, y, ":")]
        page.append(box(300, y, value))
    assert person_reader.name(page, "RC")[0] == "ASHA TESTCASE"
    assert person_reader.address(page, "RC")[0] == "12 TEST WADDO MAPUSA GOA 403507"
    # Without the address the next row is not taken for it.
    assert person_reader.address(page[:6], "RC") == NOT_FOUND


def test_a_tables_next_row_is_not_part_of_the_address():
    page = [
        box(30, 100, "Address"),
        box(300, 100, "12 TEST WADDO"),
        box(300, 132, "MAPUSA GOA"),
        box(30, 164, "Colour"),
        box(300, 164, "SILVER"),
    ]
    assert person_reader.address(page, "RC")[0] == "12 TEST WADDO MAPUSA GOA"


# ---------- the address ----------


@pytest.mark.parametrize(
    "label",
    [
        "Address:",
        "Full Address:",
        "Permanent Address :",
        "Present Address -",
        "Owner's Address:",
        "Address of the Insured:",
        "Communication Address:",
        "Address (Permanent):",
    ],
)
def test_the_ways_an_address_is_labelled(label):
    assert address(f"{label} 12 Test Waddo", "Mapusa Goa 403507") == (
        "12 Test Waddo Mapusa Goa 403507"
    )


def test_the_insurers_own_address_is_not_the_customers():
    office = ("Policy Issuing Office", "Address: Test Tower, Panaji 403001")
    own = ("Insured Name: Asha Testcase", "Address: 12 Test Waddo, Mapusa 403507")
    kind = "INSURANCE_POLICY"
    assert address(*office, *own, kind=kind) == "12 Test Waddo, Mapusa 403507"
    assert address(own[0], *office, kind=kind) is None
    assert address(*office, own[0], kind=kind) is None


def test_name_and_address_in_one_block():
    texts = (
        "Name & Address",
        "Asha Testcase",
        "12 Test Waddo",
        "Mapusa Goa 403507",
        "Tariff: LTD",
    )
    assert name(*texts) == "Asha Testcase"
    assert address(*texts) == "12 Test Waddo Mapusa Goa 403507"
    line = "Name and Address: Asha Testcase, 12 Test Waddo, Mapusa 403507"
    assert name(line) == "Asha Testcase"
    assert address(line) == "12 Test Waddo, Mapusa 403507"
    # Without a PIN code nothing says that it is an address.
    assert address("Name: Asha Testcase", "Some more text") is None


# ---------- which paper it is, on the customer form ----------


@pytest.mark.parametrize(
    "texts",
    [
        ("FITNESS CERTIFICATE", "Medically inspected and found fit", "Dr Sample"),
        ("GST REGISTRATION CERTIFICATE", "Form GST REG-06", "Certificate of ..."),
        ("PROPERTY TAX RECEIPT", "Tax Paid: 1,200", "House No 12"),
        ("LIFE INSURANCE POLICY", "Policy No: 123456789", "Premium: 1,000"),
        ("PUC II YEAR MARKS CARD", "Name: Asha Testcase"),
        ("WORK PERMIT", "Permit No: 123", "Name: Asha Testcase"),
        # A vehicle app's screenshot with a starred owner.
        (
            "Registration Certificate",
            "Vehicle No: GA07AB1234",
            "Owner Name: R*****O N**K",
            "Chassis No: MA3FJEB1S00123456",
        ),
    ],
)
def test_papers_that_only_sound_like_a_vehicles(texts):
    assert kinds.classify(lines(*texts), kinds.PERSON) is None


def test_no_birth_date_gender_or_number_of_someone_else_from_a_policy():
    page = lines(
        "Insured Name: Asha Testcase",
        "Nominee: Sita Sample, FEMALE, DOB: 01/01/1960",
        "Agent Mobile: 9845012345",
        "Call 9845012346 for claims",
        "Email: customersupport@example.com",
    )
    for key in ("date_of_birth", "gender", "mobile", "email"):
        assert f.person_field(page, key, "INSURANCE_POLICY") == NOT_FOUND, key
    page = lines("Mobile No: 9876543210", "Email: asha.test@example.com")
    # A label of its own, but still for a person to check.
    assert f.person_field(page, "mobile", "RC") == ("9876543210", 0.79)
    assert f.person_field(page, "email", "RC") == ("asha.test@example.com", 0.79)


@pytest.mark.parametrize("mailbox", ["support", "customercare", "info", "no-reply"])
def test_a_help_desks_email_is_nobodys(mailbox):
    assert f.email_address(lines(f"Email: {mailbox}@example.com")) == NOT_FOUND


# ---------- the real engine on drawn papers ----------


def read(paper, tilt=0):
    return ocr_local.LocalOcrProvider().extract(
        png(p.draw(paper, tilt)),
        "image/png",
        [FieldSpec(k, label) for k, label in kinds.PERSON_FIELDS],
        60,
        document_type_code=kinds.form_code(kinds.PERSON),
    )


def same(value):
    """Spaces and commas aside: the engine now and then drops one."""
    return "".join((value or "").replace(",", " ").split())


def check(paper, out):
    expected = {
        "name": paper.name,
        "address": paper.address,
        "mobile": paper.mobile,
        **paper.other,
    }
    assert out.detected_type == paper.kind
    for key, _ in kinds.PERSON_FIELDS:
        got = out.fields[key]
        assert same(got.value) == same(expected.get(key)), key
        if key in ("name", "address") and got.value:
            assert got.confidence <= 0.79  # always for a person to check


@pytest.mark.parametrize("paper", p.PAPERS)
def test_the_real_engine_reads_every_paper(paper):
    check(p.PAPERS[paper], read(p.PAPERS[paper]))


@pytest.mark.parametrize("paper", p.MORE_PAPERS)
def test_the_real_engine_reads_layouts_it_was_not_made_for(paper):
    """Drawn after the reader was written, a little tilted."""
    check(p.MORE_PAPERS[paper], read(p.MORE_PAPERS[paper], 1.5))


@pytest.mark.parametrize(
    "paper, tilt", [("rc_card", 2), ("rc_digilocker", -3), ("insurance", 6)]
)
def test_a_photo_that_is_not_straight(paper, tilt):
    check(p.PAPERS[paper], read(p.PAPERS[paper], tilt))


def test_the_tilt_of_a_page():
    def text_box(x, y, width, height, slope):
        return [
            (x, y),
            (x + width, y + width * slope),
            (x + width, y + width * slope + height),
            (x, y + height),
        ]

    straight = [text_box(0, 40 * i, 300, 20, 0.001) for i in range(4)]
    assert ocr_local.page_tilt(straight) == 0
    assert ocr_local.straight_box(straight[0], 0) == (0, 0, 300, 20.3)
    tilted = [text_box(0, 40 * i, 300, 20, 0.05) for i in range(4)]
    assert ocr_local.page_tilt(tilted) == pytest.approx(2.86, abs=0.01)
    # Short boxes (one word, a stamp) tell nothing, nor does an empty page.
    assert ocr_local.page_tilt([text_box(0, 0, 30, 20, 0.5)]) == 0
    assert ocr_local.page_tilt([]) == 0
