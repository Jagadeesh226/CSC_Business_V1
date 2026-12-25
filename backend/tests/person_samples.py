"""Synthetic, FAKE papers a customer may bring, for the new-customer form:
the vehicle's (RC, policy, permit, receipts) and any other.

Every name, number and address is made up. The layouts imitate how each
paper is arranged (label above or beside the value, one or two columns),
drawn with Pillow's bundled font like ``ocr_samples``.
"""

from dataclasses import dataclass, field

from ocr_samples import FAKE_CHASSIS, FAKE_ENGINE, font
from PIL import Image, ImageDraw

REG = "GA07AB1234"
OWNER = "RICARDO TESTCASE NAIK"
ADDRESS = ("H NO 12/A TEST WADDO", "NEAR SAMPLE CHAPEL MAPUSA", "GOA 403507")
FULL_ADDRESS = " ".join(ADDRESS)

Item = tuple  # (x, y, text) or (x, y, text, font size)


@dataclass(frozen=True)
class Paper:
    """``items``: what is printed where. The rest: what must be read."""

    items: list[Item]
    kind: str | None = None
    name: str | None = OWNER
    address: str | None = FULL_ADDRESS
    mobile: str | None = None
    other: dict = field(default_factory=dict)
    size: tuple[int, int] = (1100, 700)


def rows(x: int, y: int, texts, gap: int = 40, size: int = 24) -> list[Item]:
    return [(x, y + i * gap, text, size) for i, text in enumerate(texts)]


def table(x: int, x2: int, y: int, pairs, gap: int = 42, size: int = 24) -> list[Item]:
    """Label at ``x``, value at ``x2``; a value of several lines goes on
    under itself."""
    out: list[Item] = []
    for label, value in pairs:
        if label:
            out.append((x, y, label, size))
        for line in (value,) if isinstance(value, str) else value:
            out.append((x2, y, line, size))
            y += gap
    return out


PAPERS: dict[str, Paper] = {
    # The smart card: every value under its label, several in one row.
    "rc_card": Paper(
        kind="RC",
        items=[
            (170, 20, "Indian Union Vehicle Registration Certificate", 30),
            (330, 60, "Issued by Government of Goa", 24),
            *[
                (x, 120, t, 20)
                for x, t in (
                    (30, "Regn. Number"),
                    (300, "Date of Regn."),
                    (560, "Regn. Validity"),
                    (860, "Owner Serial"),
                )
            ],
            *[
                (x, 148, t, 26)
                for x, t in (
                    (30, REG),
                    (300, "12-Mar-2019"),
                    (560, "11-Mar-2034"),
                    (860, "1"),
                )
            ],
            (30, 200, "Chassis Number", 20),
            (30, 226, FAKE_CHASSIS, 26),
            (560, 200, "Engine / Motor Number", 20),
            (560, 226, FAKE_ENGINE, 26),
            (30, 280, "Owner Name", 20),
            (30, 306, OWNER, 26),
            (560, 280, "Fuel", 20),
            (560, 306, "PETROL", 26),
            (30, 356, "Son / Daughter / Wife of (In case of Individual Owner)", 20),
            (30, 382, "SURESH SAMPLE NAIK", 26),
            (30, 432, "Address", 20),
            *rows(30, 458, ADDRESS, gap=32, size=24),
            (760, 432, "Emission Norms", 20),
            (760, 458, "BHARAT STAGE IV", 24),
        ],
    ),
    # The old book (Form 23): long labels with the value beside or under.
    "rc_book": Paper(
        kind="RC",
        size=(1100, 800),
        items=[
            (420, 20, "FORM 23", 28),
            (320, 56, "CERTIFICATE OF REGISTRATION", 28),
            *table(
                30,
                520,
                120,
                (
                    ("Registration Mark", "GA-07-C-4321"),
                    ("Full Name of the Registered Owner", OWNER),
                    ("Son/Wife/Daughter of", "SURESH SAMPLE NAIK"),
                    ("Permanent Address", ADDRESS),
                    ("Class of Vehicle", "M/CYCLE"),
                    ("Maker's Name", "SAMPLE MOTORS LTD"),
                    ("Chassis No.", FAKE_CHASSIS),
                    ("Engine No.", FAKE_ENGINE),
                    ("Seating Capacity", "2"),
                ),
                gap=48,
            ),
        ],
    ),
    # Older laminated cards say just "NAME".
    "rc_name_only": Paper(
        kind="RC",
        items=rows(
            30,
            30,
            (
                "GOVERNMENT OF GOA - TRANSPORT DEPARTMENT",
                "REGISTRATION CERTIFICATE",
                "REGN.NO : GA 07 C 4321    REG.DT : 01/01/2010",
                f"CH.NO : {FAKE_CHASSIS}",
                f"E.NO : {FAKE_ENGINE}",
                f"NAME : {OWNER}",
                "S/W/D OF : SURESH SAMPLE NAIK",
                f"ADDRESS : {ADDRESS[0]}",
                *ADDRESS[1:],
                "MFR : SAMPLE MOTORS LTD    MODEL : TEST 110",
            ),
            gap=52,
            size=28,
        ),
    ),
    # DigiLocker: a table in two columns.
    "rc_digilocker": Paper(
        kind="RC",
        size=(1300, 760),
        items=[
            (380, 20, "REGISTRATION CERTIFICATE (FORM 23)", 30),
            *table(
                30,
                270,
                110,
                (
                    ("Regn. No", REG),
                    ("Owner Name", OWNER),
                    ("Son/Wife/Daughter of", "SURESH SAMPLE NAIK"),
                    ("Full Address", ADDRESS),
                    ("Regd. Date", "12-03-2019"),
                    ("Tax Upto", "11-03-2034"),
                ),
                gap=52,
            ),
            *table(
                700,
                930,
                110,
                (
                    ("Owner Sr. No", "1"),
                    ("Vehicle Class", "Motor Car"),
                    ("Maker's Name", "SAMPLE MOTORS LTD"),
                    ("Colour", "SILKY SILVER"),
                    ("Fuel Used", "PETROL"),
                    ("Chassis No", FAKE_CHASSIS),
                    ("Engine No", FAKE_ENGINE),
                    ("Financier", "TEST BANK LTD"),
                ),
                gap=52,
            ),
        ],
    ),
    "insurance": Paper(
        kind="INSURANCE_POLICY",
        size=(1400, 900),
        mobile="9876543210",
        items=[
            (420, 20, "TEST GENERAL INSURANCE COMPANY LIMITED", 28),
            (300, 60, "Certificate of Insurance cum Policy Schedule", 26),
            (30, 100, "Policy Issuing Office: 3rd Floor, Test Tower, Panaji", 22),
            (30, 134, "Address: Test Tower, 18th June Road, Panaji Goa 403001", 22),
            *table(
                30,
                270,
                200,
                (
                    ("Policy No.", "TST/2026/1234567"),
                    ("Insured's Name", f"MR. {OWNER}"),
                    ("Address", ADDRESS),
                    ("Mobile No.", "9876543210"),
                    ("Nominee Name", "SITA SAMPLE NAIK"),
                    ("Period of Insurance", "01-02-2026 to 31-01-2027"),
                ),
                gap=48,
            ),
            *table(
                800,
                1080,
                200,
                (
                    ("Registration No.", REG),
                    ("Make / Model", "SAMPLE / TEST 110"),
                    ("Chassis No.", FAKE_CHASSIS),
                    ("Engine No.", FAKE_ENGINE),
                    ("Seating Capacity", "5"),
                    ("Agent Name", "PETER AGENT"),
                    ("Agent Mobile", "9845012345"),
                ),
                gap=48,
            ),
            (30, 700, "Toll free 1800 123 4567  Email: support@example.com", 22),
        ],
    ),
    "insurance_name_and_address": Paper(
        kind="INSURANCE_POLICY",
        size=(1200, 700),
        items=[
            (300, 20, "TWO WHEELER PACKAGE POLICY - CERTIFICATE OF INSURANCE", 24),
            (30, 90, "Name & Address of the Insured", 24),
            (30, 130, f"Mr {OWNER}", 24),
            *rows(30, 166, ADDRESS, gap=36),
            *table(
                700,
                930,
                90,
                (
                    ("Policy No", "TST1234567890"),
                    ("Vehicle No", REG),
                    ("Engine No", FAKE_ENGINE),
                    ("Chassis No", FAKE_CHASSIS),
                    ("Premium", "1,234.00"),
                ),
                gap=40,
            ),
        ],
    ),
    "puc": Paper(
        kind="PUC",
        address=None,
        items=rows(
            30,
            20,
            (
                "POLLUTION UNDER CONTROL CERTIFICATE",
                "Test Emission Centre, Mapusa  Ph: 9845012345",
                f"Vehicle No : {REG}",
                f"Owner Name : {OWNER}",
                "Fuel : PETROL",
                "CO % : 0.2   HC ppm : 120",
                "Valid Upto : 15-06-2027",
            ),
            gap=60,
            size=28,
        ),
    ),
    "permit": Paper(
        kind="PERMIT",
        items=table(
            30,
            430,
            30,
            (
                ("GOVERNMENT OF GOA", ()),
                ("CONTRACT CARRIAGE PERMIT", ()),
                ("", ""),
                ("Permit No", "GA/2026/123"),
                ("Name of the Permit Holder", OWNER),
                ("Father's / Husband's Name", "SURESH SAMPLE NAIK"),
                ("Address", ADDRESS),
                ("Registration Mark", REG),
                ("Valid Upto", "30-09-2030"),
            ),
            gap=52,
            size=26,
        ),
    ),
    "tax_receipt": Paper(
        kind="TAX",
        address=None,
        items=rows(
            30,
            20,
            (
                "DIRECTORATE OF TRANSPORT GOA",
                "ROAD TAX RECEIPT",
                "Receipt No : 12345   Date : 01/04/2026",
                f"Received From : SHRI {OWNER}",
                f"Vehicle No : {REG}",
                "Tax Paid Upto : 31-03-2027",
                "Amount : 1,200.00   Paid by : CASH",
            ),
            gap=60,
            size=28,
        ),
    ),
    "invoice": Paper(
        mobile="9876543210",
        size=(1200, 760),
        items=[
            (420, 20, "TEST MOTORS PVT LTD", 32),
            (330, 62, "Showroom: NH 66, Porvorim Goa 403521", 22),
            (480, 100, "TAX INVOICE", 28),
            (30, 160, f"Customer Name : {OWNER}", 24),
            (30, 200, f"Address : {ADDRESS[0]}", 24),
            *rows(30, 240, ADDRESS[1:]),
            (30, 320, "Mobile No : 9876543210", 24),
            (760, 160, "Invoice No : TM/123", 24),
            (760, 200, "Date : 01-04-2026", 24),
            (30, 420, "Item", 24),
            (760, 420, "Amount", 24),
            (30, 460, "TEST 110 SCOOTER", 24),
            (760, 460, "90,000.00", 24),
        ],
    ),
    "voter_id": Paper(
        address=None,
        other={"gender": "male", "date_of_birth": "1990-01-01"},
        items=rows(
            30,
            30,
            (
                "ELECTION COMMISSION OF INDIA",
                "IDENTITY CARD        TST1234567",
                f"Elector's Name : {OWNER}",
                "Father's Name : SURESH SAMPLE NAIK",
                "Sex : MALE",
                "Date of Birth : 01/01/1990",
            ),
            gap=70,
            size=30,
        ),
    ),
    "passport": Paper(
        name="RICARDO TESTCASE NAIK",
        address=None,
        other={"gender": "male", "date_of_birth": "1990-01-01"},
        items=[
            (380, 20, "REPUBLIC OF INDIA", 30),
            (400, 80, "Type", 18),
            (400, 104, "P", 26),
            (560, 80, "Country Code", 18),
            (560, 104, "IND", 26),
            (780, 80, "Passport No.", 18),
            (780, 104, "T1234567", 26),
            (400, 160, "Surname", 18),
            (400, 184, "NAIK", 26),
            (400, 230, "Given Name(s)", 18),
            (400, 254, "RICARDO TESTCASE", 26),
            (400, 300, "Nationality", 18),
            (400, 324, "INDIAN", 26),
            (600, 300, "Sex", 18),
            (600, 324, "M", 26),
            (780, 300, "Date of Birth", 18),
            (780, 324, "01/01/1990", 26),
            (400, 370, "Place of Birth", 18),
            (400, 394, "MAPUSA, GOA", 26),
        ],
    ),
    "electricity_bill": Paper(
        size=(1200, 700),
        items=[
            (380, 20, "GOA ELECTRICITY DEPARTMENT", 30),
            (30, 100, "Name & Address", 24),
            (30, 140, OWNER, 24),
            *rows(30, 176, ADDRESS, gap=36),
            *table(
                700,
                960,
                100,
                (
                    ("CA No", "60012345678"),
                    ("Bill Date", "05-12-2026"),
                    ("Due Date", "20-12-2026"),
                    ("Tariff", "LTD/Domestic"),
                    ("Amount Payable", "1,234.00"),
                ),
                gap=40,
            ),
        ],
    ),
    "residence_certificate": Paper(
        address=None,
        size=(1300, 560),
        items=[
            (420, 20, "GOVERNMENT OF GOA", 30),
            (440, 64, "RESIDENCE CERTIFICATE", 28),
            *rows(
                60,
                150,
                (
                    f"This is to certify that Shri {OWNER} son of",
                    "Shri SURESH SAMPLE NAIK is a resident of Mapusa village",
                    "in Bardez Taluka of the State of Goa for the last 25 years.",
                ),
                gap=50,
                size=28,
            ),
        ],
    ),
    "ration_card": Paper(
        items=table(
            30,
            420,
            40,
            (
                ("RATION CARD", ()),
                ("", ""),
                ("Card No", "123456789012"),
                ("Name of Head of Family", OWNER),
                ("Address", ADDRESS),
                ("Shop No", "12"),
            ),
            gap=56,
            size=28,
        ),
    ),
    "passbook": Paper(
        mobile="9876543210",
        items=[
            (330, 20, "TEST CO-OPERATIVE BANK LTD", 30),
            (30, 70, "Branch: Mapusa   IFSC: TEST0001234", 24),
            *table(
                30,
                330,
                130,
                (
                    ("Account Holder Name", f"Mr. {OWNER}"),
                    ("Account No", "912010012345678"),
                    ("Address", ADDRESS),
                    ("Mobile", "98765 43210"),
                ),
                gap=52,
                size=26,
            ),
        ],
    ),
    "letter": Paper(
        size=(1200, 620),
        items=[
            (60, 30, "TEST LIFE INSURANCE LIMITED", 28),
            (60, 110, "To,", 26),
            (60, 150, f"MR {OWNER}", 26),
            *rows(60, 190, ADDRESS, gap=38, size=26),
            (60, 340, "Dear Customer,", 26),
            (60, 390, "Your policy number 123456789 is due for payment.", 26),
        ],
    ),
    # Whose is it? The owner of a rented house is not the customer here.
    "rent_agreement": Paper(
        name=None,
        address=None,
        items=rows(
            30,
            30,
            (
                "LEAVE AND LICENCE AGREEMENT",
                "Owner Name : PETER LANDLORD",
                "Monthly rent : 8,000",
                "Period : 11 months from 01-04-2026",
            ),
            gap=70,
            size=30,
        ),
    ),
}


BUYER_NAME = "VALLABH SAMPLE GAUDE"
BUYER_ADDRESS = ("FLAT 4 TEST RESIDENCY", "2ND LANE ALTO TESTPUR", "NORTH GOA 403511")
BUYER_REG = "GA 03 K 8765"
RIDER_NAME = "MARIA TESTINA FERNANDES"
RIDER_ADDRESS = (
    "H.NO 77 SAMPLE VADDO",
    "OPP TEST CHURCH CALANGUTE",
    "BARDEZ GOA 403516",
)
RIDER_REG = "GA03AH4321"

# Papers drawn after the reader was written, to see how it does on layouts it
# was not made for.
MORE_PAPERS: dict[str, Paper] = {
    "rc_form23a": Paper(
        kind="RC",
        name=BUYER_NAME,
        address=" ".join(BUYER_ADDRESS),
        size=(1300, 800),
        items=[
            (450, 20, "FORM 23A", 26),
            (300, 56, "CERTIFICATE OF REGISTRATION IN ELECTRONIC MEDIUM", 24),
            (30, 120, "Registration No.", 18),
            (30, 146, BUYER_REG, 28),
            (500, 120, "Regn. Date", 18),
            (500, 146, "04-06-2015", 28),
            (900, 120, "Valid Till", 18),
            (900, 146, "03-06-2030", 28),
            (30, 200, "Chassis No.", 18),
            (30, 226, FAKE_CHASSIS, 28),
            (500, 200, "Engine No.", 18),
            (500, 226, FAKE_ENGINE, 28),
            (30, 280, "Name of Registered Owner", 18),
            (30, 306, BUYER_NAME, 28),
            (900, 280, "Ownership", 18),
            (900, 306, "INDIVIDUAL", 28),
            (30, 360, "S/D/W of", 18),
            (30, 386, "RAMDAS SAMPLE GAUDE", 28),
            (30, 440, "Address", 18),
            *rows(30, 466, BUYER_ADDRESS, 34, 24),
            (900, 440, "Issuing Authority", 18),
            (900, 466, "RTO MAPUSA", 24),
        ],
    ),
    "rc_colon_boxes": Paper(
        kind="RC",
        name=BUYER_NAME,
        address=" ".join(BUYER_ADDRESS),
        size=(1200, 800),
        items=[(330, 20, "REGISTRATION CERTIFICATE", 30)]
        + [
            (x, y, t, 24)
            for i, (l, v) in enumerate(
                (
                    ("REGN NO", BUYER_REG),
                    ("CLASS", "LMV-CAR"),
                    ("OWNER", BUYER_NAME),
                    ("S/O", "RAMDAS SAMPLE GAUDE"),
                    ("ADD", BUYER_ADDRESS[0]),
                    ("", BUYER_ADDRESS[1]),
                    ("", BUYER_ADDRESS[2]),
                    ("MAKER", "SAMPLE MOTORS"),
                    ("CH NO", FAKE_CHASSIS),
                    ("ENG NO", FAKE_ENGINE),
                )
            )
            for x, y, t in (
                (30, 100 + i * 50, l),
                (260, 100 + i * 50, ":" if l else ""),
                (300, 100 + i * 50, v),
            )
            if t
        ],
    ),
    "insurance_letter": Paper(
        kind="INSURANCE_POLICY",
        name=BUYER_NAME,
        address=" ".join(BUYER_ADDRESS),
        size=(1300, 900),
        items=[
            (60, 30, "SAMPLE GENERAL INSURANCE CO. LTD.", 28),
            (60, 70, "Regd. Office: Sample House, Nariman Point, Mumbai 400021", 20),
            (60, 130, "To", 24),
            (60, 166, "Mr. " + BUYER_NAME, 24),
            *rows(60, 202, BUYER_ADDRESS, 36, 24),
            (
                60,
                340,
                "Motor Insurance Certificate cum Policy Schedule - Private Car",
                24,
            ),
            *table(
                60,
                420,
                400,
                (
                    ("Policy Number", "SMP/77/001234"),
                    ("Vehicle Registration No", BUYER_REG),
                    ("Chassis Number", FAKE_CHASSIS),
                    ("Engine Number", FAKE_ENGINE),
                    ("Policy Period", "From 05-06-2026 To 04-06-2027"),
                    ("Nominee", "LATA SAMPLE GAUDE"),
                    ("Intermediary", "TEST BROKERS PVT LTD"),
                ),
                44,
            ),
        ],
    ),
    "noc": Paper(
        kind=None,
        name=BUYER_NAME,
        address=None,
        size=(1200, 600),
        items=[
            (330, 20, "NO OBJECTION CERTIFICATE", 30),
            *rows(
                60,
                120,
                (
                    f"This is to certify that Smt. {BUYER_NAME}, wife of",
                    "Shri RAMDAS SAMPLE GAUDE, residing at Testpur has no dues",
                    "pending with this Panchayat as on date.",
                ),
                50,
                26,
            ),
        ],
    ),
    "form30_transfer": Paper(
        kind=None,
        name=BUYER_NAME,
        address=None,
        size=(1200, 700),
        items=[
            (500, 20, "FORM 30", 28),
            *table(
                40,
                520,
                100,
                (
                    ("Name of the Transferor", "PETER SELLER"),
                    ("Name of the Transferee", BUYER_NAME),
                    ("Vehicle No", BUYER_REG),
                    ("Chassis No", FAKE_CHASSIS),
                ),
                60,
            ),
        ],
    ),
    "water_bill": Paper(
        name=BUYER_NAME,
        address=" ".join(BUYER_ADDRESS),
        size=(1200, 700),
        items=[
            (330, 20, "PUBLIC WORKS DEPARTMENT - WATER BILL", 26),
            *table(
                40,
                300,
                100,
                (
                    ("Consumer No", "7712345"),
                    ("Consumer Name", BUYER_NAME),
                    ("Address", BUYER_ADDRESS),
                    ("Bill Amount", "345.00"),
                ),
                50,
            ),
            *table(
                760,
                960,
                100,
                (
                    ("Bill No", "998877"),
                    ("Bill Date", "02-12-2026"),
                    ("Due Date", "17-12-2026"),
                ),
                50,
            ),
        ],
    ),
    "pay_slip": Paper(
        name=BUYER_NAME,
        address=None,
        size=(1200, 600),
        items=[
            (380, 20, "SAMPLE SHIPPING LTD", 30),
            (480, 60, "Pay Slip - Nov 2026", 24),
            *table(
                40,
                320,
                130,
                (
                    ("Employee Name", BUYER_NAME),
                    ("Employee Code", "E-1021"),
                    ("Designation", "FITTER"),
                    ("Bank A/c No", "001234567890"),
                ),
                50,
            ),
            *table(
                700,
                900,
                130,
                (
                    ("Department", "DOCK YARD"),
                    ("Days Worked", "26"),
                    ("Net Pay", "24,000.00"),
                ),
                50,
            ),
        ],
    ),
    "leaving_cert": Paper(
        name=BUYER_NAME,
        address=None,
        other={"date_of_birth": "2008-03-05"},
        size=(1200, 650),
        items=[
            (330, 20, "SAMPLE HIGH SCHOOL, TESTPUR", 28),
            (400, 60, "LEAVING CERTIFICATE", 28),
            *table(
                40,
                520,
                140,
                (
                    ("1. Name of the Student in full", BUYER_NAME),
                    ("2. Mother's Name", "LATA"),
                    ("3. Date of Birth", "05/03/2008"),
                    ("4. Date of leaving the school", "30/04/2024"),
                    ("5. Conduct", "GOOD"),
                ),
                60,
            ),
        ],
    ),
    "gas_book": Paper(
        name=BUYER_NAME,
        address=" ".join(BUYER_ADDRESS),
        mobile="9123456780",
        size=(1100, 650),
        items=rows(
            40,
            30,
            (
                "SAMPLE GAS AGENCY",
                "Distributor: Test Gas Service, Ph 0832-2212345",
                "Consumer No : 600123",
                f"Name : Mr. {BUYER_NAME}",
                f"Address : {BUYER_ADDRESS[0]}",
                BUYER_ADDRESS[1],
                BUYER_ADDRESS[2],
                "Mobile : 9123456780",
            ),
            66,
            28,
        ),
    ),
    "mv_challan": Paper(
        kind=None,
        name=BUYER_NAME,
        address=None,
        size=(1100, 600),
        items=rows(
            40,
            30,
            (
                "TRAFFIC CHALLAN RECEIPT",
                "Challan No : 55667788",
                f"Vehicle Number : {BUYER_REG}",
                f"Owner Name : {BUYER_NAME}",
                "Offence : No parking",
                "Amount : 500",
            ),
            70,
            28,
        ),
    ),
    "udyam": Paper(
        name=BUYER_NAME,
        address=None,
        size=(1200, 600),
        items=[
            (330, 20, "UDYAM REGISTRATION CERTIFICATE", 30),
            *table(
                40,
                520,
                110,
                (
                    ("Name of Enterprise", "SAMPLE STORES"),
                    ("Name of Proprietor", BUYER_NAME),
                    ("Type of Enterprise", "MICRO"),
                    ("Date of Registration", "01/04/2023"),
                ),
                60,
            ),
        ],
    ),
    "fitness_cert": Paper(
        kind="FITNESS",
        name=BUYER_NAME,
        address=None,
        size=(1100, 650),
        items=[
            (430, 20, "FORM 38", 28),
            (330, 60, "CERTIFICATE OF FITNESS", 28),
            *table(
                40,
                430,
                140,
                (
                    ("Vehicle Registration No", BUYER_REG),
                    ("Owner's Name", BUYER_NAME),
                    ("Inspected On", "10-10-2026"),
                    ("Certificate valid upto", "09-10-2027"),
                ),
                60,
            ),
        ],
    ),
    "mparivahan_print": Paper(
        kind="RC",
        name=RIDER_NAME,
        address=" ".join(RIDER_ADDRESS),
        size=(1100, 900),
        items=[
            (250, 20, "e-Vahan  VIRTUAL REGISTRATION CERTIFICATE", 26),
            *table(
                40,
                480,
                100,
                (
                    ("Vehicle No.", RIDER_REG),
                    ("Owner Name", RIDER_NAME),
                    ("Ownership Serial", "1"),
                    ("Father/Husband Name", "ANTONIO FERNANDES"),
                    ("Present Address", RIDER_ADDRESS),
                    ("Permanent Address", RIDER_ADDRESS),
                    ("Vehicle Class", "Scooter"),
                    ("Chassis No", FAKE_CHASSIS),
                    ("Engine No", FAKE_ENGINE),
                ),
                48,
            ),
        ],
    ),
    "rc_old_two_col": Paper(
        kind="RC",
        name=RIDER_NAME,
        address=" ".join(RIDER_ADDRESS),
        size=(1300, 700),
        items=[
            (400, 20, "CERTIFICATE OF REGISTRATION", 28),
            (40, 90, f"Regd. No: {RIDER_REG}", 24),
            (700, 90, "Date: 11/02/2011", 24),
            (40, 140, f"Regd. Owner: {RIDER_NAME}", 24),
            (700, 140, "Mfg. Dt: 01/2011", 24),
            (40, 190, "W/o: ANTONIO FERNANDES", 24),
            (700, 190, "Fuel: PETROL", 24),
            (40, 240, f"Address: {RIDER_ADDRESS[0]}", 24),
            (700, 240, f"Ch. No: {FAKE_CHASSIS}", 24),
            (40, 276, RIDER_ADDRESS[1], 24),
            (700, 290, f"E. No: {FAKE_ENGINE}", 24),
            (40, 312, RIDER_ADDRESS[2], 24),
            (700, 340, "Colour: BLACK", 24),
        ],
    ),
    "cover_note": Paper(
        kind="INSURANCE_POLICY",
        name=RIDER_NAME,
        address=" ".join(RIDER_ADDRESS),
        mobile="9000012345",
        size=(1300, 800),
        items=[
            (300, 20, "TWO WHEELER LIABILITY ONLY POLICY", 28),
            (40, 90, "Insured Details", 24),
            (700, 90, "Vehicle Details", 24),
            *table(
                40,
                240,
                140,
                (
                    ("Name", "Ms. " + RIDER_NAME),
                    ("Address", RIDER_ADDRESS),
                    ("Mobile No", "9000012345"),
                    ("GSTIN", "NA"),
                ),
                46,
            ),
            *table(
                700,
                950,
                140,
                (
                    ("Registration No", RIDER_REG),
                    ("Make", "SAMPLE"),
                    ("Model", "TEST 125"),
                    ("Engine No", FAKE_ENGINE),
                    ("Chassis No", FAKE_CHASSIS),
                ),
                46,
            ),
            (40, 560, "Policy Period: 01-01-2026 to 31-12-2026", 24),
            (40, 600, "Previous Policy No: 998877", 24),
        ],
    ),
    "puc_two_col": Paper(
        kind="PUC",
        name=RIDER_NAME,
        address=None,
        size=(1200, 700),
        items=[
            (230, 20, "POLLUTION UNDER CONTROL CERTIFICATE", 28),
            *table(
                40,
                300,
                110,
                (
                    ("Certificate SL. No.", "GA00100001"),
                    ("Registration No.", RIDER_REG),
                    ("Date of Registration", "11/02/2019"),
                    ("Owner Name", RIDER_NAME),
                    ("Mobile Number", "*******345"),
                    ("Emission Norms", "BHARAT STAGE IV"),
                    ("Fuel", "PETROL"),
                ),
                50,
            ),
            *table(
                700,
                950,
                110,
                (
                    ("PUC Code", "GA0010"),
                    ("Fees", "70.00"),
                    ("Valid upto", "10/06/2027"),
                ),
                50,
            ),
        ],
    ),
    "tax_card": Paper(
        kind="TAX",
        name=RIDER_NAME,
        address=None,
        size=(1100, 600),
        items=[
            (350, 20, "MOTOR VEHICLE TAX RECEIPT", 28),
            *table(
                40,
                380,
                100,
                (
                    ("Receipt No", "GA2026/778"),
                    ("Vehicle No", RIDER_REG),
                    ("Name of the Owner", "SMT " + RIDER_NAME),
                    ("Tax From", "01-04-2026"),
                    ("Tax Upto", "31-03-2027"),
                    ("Total", "2,340.00"),
                ),
                56,
            ),
        ],
    ),
    "scholarship_form": Paper(
        name=RIDER_NAME,
        address=" ".join(RIDER_ADDRESS),
        mobile="9000012345",
        other={"date_of_birth": "2005-07-09", "gender": "female"},
        size=(1100, 800),
        items=[
            (330, 20, "APPLICATION FORM", 30),
            *table(
                40,
                420,
                100,
                (
                    ("Applicant's Name", RIDER_NAME),
                    ("Father's Name", "ANTONIO FERNANDES"),
                    ("Date of Birth", "09/07/2005"),
                    ("Gender", "Female"),
                    ("Residential Address", RIDER_ADDRESS),
                    ("Contact Mobile", "9000012345"),
                    ("College", "SAMPLE COLLEGE"),
                ),
                56,
            ),
        ],
    ),
    # Nothing says whose name it is: left empty, never guessed.
    "lic_receipt": Paper(
        name=None,
        address=None,
        size=(1200, 700),
        items=[
            (300, 20, "SAMPLE LIFE CORPORATION", 28),
            (380, 60, "RENEWAL PREMIUM RECEIPT", 24),
            (40, 130, RIDER_NAME, 24),
            *rows(40, 166, RIDER_ADDRESS, 36, 24),
            (700, 130, "Policy No: 951234567", 24),
            (700, 170, "Instalment Premium: 3,210.00", 24),
        ],
    ),
    "job_card": Paper(
        name=RIDER_NAME,
        address=None,
        mobile="9000012345",
        size=(1200, 600),
        items=[
            (400, 20, "SAMPLE MOTORS - JOB CARD", 28),
            (40, 110, f"Customer: {RIDER_NAME}", 24),
            (700, 110, f"Reg No: {RIDER_REG}", 24),
            (40, 160, "Mob: 9000012345", 24),
            (700, 160, "Odometer: 12345", 24),
            (40, 210, "Service Advisor: PETER", 24),
        ],
    ),
}


def draw(paper: Paper, tilt: float = 0) -> Image.Image:
    """``tilt``: degrees, as a phone photo is never quite straight."""
    image = Image.new("RGB", paper.size, (250, 250, 245))
    pen = ImageDraw.Draw(image)
    for x, y, text, *size in paper.items:
        pen.text((x, y), text, fill=(20, 20, 20), font=font(size[0] if size else 24))
    if tilt:
        image = image.rotate(
            tilt, expand=True, fillcolor=(120, 110, 100), resample=Image.BICUBIC
        )
    return image
