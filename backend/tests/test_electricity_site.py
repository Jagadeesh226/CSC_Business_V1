"""Electricity bills: the number on a bill's photo, and the payment site.

Every name and number here is FAKE. The site's page is imitated; no test
touches the internet. The browser part is skipped only when Chromium for
Playwright is not installed on this machine.
"""

import json
from datetime import date
from decimal import Decimal

import pytest
from person_samples import PAPERS, Paper, draw, table
from pydantic import ValidationError

from app.core.config import Settings
from app.services.integration import document_kind as kinds
from app.services.integration import electricity as e
from app.services.integration import ocr_local
from app.services.integration.electricity_reader import read_account
from app.services.integration.electricity_site import GoaElectricityProvider
from app.services.integration.ocr_fields import NOT_FOUND, Line

ACCOUNT = "60012345678"


# ---------- the site's words ----------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("05/01/2027", date(2027, 1, 5)),
        ("5-1-2027", date(2027, 1, 5)),
        ("05.01.2027", date(2027, 1, 5)),
        ("05-Jan-2027", date(2027, 1, 5)),
        ("5 January 2027", date(2027, 1, 5)),
        ("05/01/27", date(2027, 1, 5)),
        ("2027-01-05", date(2027, 1, 5)),
        ("2027-01-05T00:00:00", date(2027, 1, 5)),
        ("20270105", date(2027, 1, 5)),
        ("20270105093000", date(2027, 1, 5)),
        ("05/01/2027 00:00:00", date(2027, 1, 5)),
        ("01/25/2027", None),  # not day first: never guessed
        ("31/02/2027", None),
        ("05-Foo-2027", None),
        ("soon", None),
        ("00000000", None),
        ("", None),
        (None, None),
    ],
)
def test_dates_of_the_site(text, expected):
    assert e.parse_date(text) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("1250.5", Decimal("1250.50")),
        ("Rs. 1,250.50", Decimal("1250.50")),
        ("\u20b9 12,34,567", Decimal("1234567.00")),
        ("0", Decimal("0.00")),
        ("-12.00", Decimal("-12.00")),
        ("12.00-", Decimal("-12.00")),
        ("abc", None),
        ("12 units", None),
        ("", None),
        (None, None),
    ],
)
def test_amounts_of_the_site(text, expected):
    assert e.parse_amount(text) == expected


def answer(**changes):
    return {
        "Status": "Success",
        "ContractAccount": ACCOUNT,
        "Name": "  ASHA \n SAMPLE ",
        "BillNo": "912345678",
        "Bill_Amount": 1250.5,
        "Due_Date": "05/01/2027",
        "Issue_date": "20/12/2026",
        "Mobile": None,
        "Email": "NA",
        "Response": "ignored",
    } | changes


def test_the_answer_becomes_a_bill():
    bill = e.read_answer(answer(), ACCOUNT)
    assert bill.details == {
        "contract_account": ACCOUNT,
        "name": "ASHA SAMPLE",
        "bill_no": "912345678",
        "bill_amount": "1250.5",
        "due_date": "05/01/2027",
        "bill_date": "20/12/2026",
    }
    assert (bill.name, bill.bill_no) == ("ASHA SAMPLE", "912345678")
    assert bill.due_date == date(2027, 1, 5)
    assert bill.bill_date == date(2026, 12, 20)
    assert bill.amount == Decimal("1250.50")
    # Padded with zeros it is still the same account; a list of one too.
    assert e.read_answer([answer(ContractAccount=f"0{ACCOUNT}")], ACCOUNT).name
    assert e.read_answer(answer(Name=None), ACCOUNT).name is None


@pytest.mark.parametrize(
    ("given", "message"),
    [
        ({"Status": "Please enter the correct CA number"}, e.NOT_FOUND),
        ({"Status": "No bill due"}, 'The electricity site says: "No bill due"'),
        ({"Name": "x"}, e.PAGE_CHANGED),
        ([], e.PAGE_CHANGED),
        ("Success", e.PAGE_CHANGED),
        ({"Status": "Success"}, e.PAGE_CHANGED),
        (answer(ContractAccount="60099999999"), e.OTHER_ACCOUNT),
    ],
)
def test_an_answer_without_a_bill_says_why(given, message):
    with pytest.raises(e.ElectricitySiteError) as failed:
        e.read_answer(given, ACCOUNT)
    assert str(failed.value) == message


def test_invented_bills_are_never_shown_at_the_centre():
    def provider(**values):
        return Settings(_env_file=None, **values).effective_electricity_provider

    assert provider(app_env="production") == "goa"
    assert provider(app_env="development") == "fake"
    assert provider(app_env="development", electricity_provider=" GOA ") == "goa"
    with pytest.raises(ValidationError, match="ELECTRICITY_PROVIDER"):
        provider(electricity_provider="other")


# ---------- the number on the bill ----------


def read(*texts, conf=0.95):
    return read_account(kinds.lines_from_text("\n".join(texts), conf))


@pytest.mark.parametrize(
    "texts",
    [
        (f"Contract Account No: {ACCOUNT}",),
        (f"Contract A/C No. {ACCOUNT}",),
        (f"CA No.{ACCOUNT}",),
        ("Contract Account", ACCOUNT),
        # The other long numbers of a bill beside it.
        ("Bill No 91234567890", f"CA No {ACCOUNT}", "Meter 12345678901"),
        ("Helpline 18002331234", "Phone 08322222222", ACCOUNT),
        # The same number again on the counterfoil.
        (f"CA No {ACCOUNT}", "Due Date 05/01/2027", f"CA No {ACCOUNT}"),
    ],
)
def test_the_number_is_read(texts):
    assert read(*texts) == (ACCOUNT, 0.95)


@pytest.mark.parametrize(
    "texts",
    [
        ("CA No 6001 2345 678",),  # in groups
        ("CA No 6OO12345678",),  # letters for zeros
        (f"CA No {ACCOUNT}", "CA No 60087654321"),  # two of them
    ],
)
def test_an_unsure_number_is_for_a_person_to_check(texts):
    value, confidence = read(*texts)
    assert value == ACCOUNT if len(texts) == 1 else value.startswith("600")
    assert confidence < 0.8


def test_the_labelled_number_wins():
    value, _ = read("Ref 60087654321", "Date 05/01/2027", f"CA No {ACCOUNT}")
    assert value == ACCOUNT


def test_a_number_of_another_kind_is_checked_or_not_taken():
    # Labelled, but not starting as the department says they do.
    assert read("Contract Account No 12345678901") == ("12345678901", 0.79)
    assert read("Bill No 12345678901", "Phone 08322222222") == NOT_FOUND
    assert read("CA No 600123456", "Bill 600123456789") == NOT_FOUND
    assert read("LOCAL AREA 5", "nothing") == NOT_FOUND
    assert read_account([]) == NOT_FOUND


def test_a_poor_picture_is_checked():
    assert read(f"CA No {ACCOUNT}", conf=0.6) == (ACCOUNT, 0.6)


def test_the_label_may_be_in_a_box_of_its_own():
    boxes = [
        Line("Contract Account No", 0.9, 30, 100, 300, 130),
        Line(ACCOUNT, 0.93, 400, 102, 600, 131),
        Line("Bill No", 0.9, 30, 150, 300, 180),
        Line("60099999999", 0.99, 400, 700, 600, 730),
    ]
    value, confidence = read_account(boxes)
    assert (value, confidence) == (ACCOUNT, 0.93)


BILL = Paper(
    size=(1200, 760),
    items=[
        (330, 20, "GOVERNMENT OF GOA - ELECTRICITY DEPARTMENT", 26),
        *table(
            40,
            420,
            110,
            (
                ("Contract Account No.", ACCOUNT),
                ("Bill No.", "91234567890"),
                ("Consumer Name", "ASHA SAMPLE"),
                ("Meter No.", "GA1234567"),
                ("Bill Date", "20/12/2026"),
                ("Due Date", "05/01/2027"),
                ("Amount Payable", "1,250.50"),
            ),
            gap=52,
        ),
        (40, 560, "Helpline 1912   Phone 0832-2222222", 22),
    ],
)


@pytest.mark.parametrize("tilt", [0, 3])
@pytest.mark.parametrize("name", ["labelled", "short_label"])
def test_the_real_engine_reads_the_number(name, tilt):
    paper = BILL if name == "labelled" else PAPERS["electricity_bill"]
    import io

    out = io.BytesIO()
    draw(paper, tilt).save(out, format="PNG")
    found = ocr_local.LocalOcrProvider().extract(
        out.getvalue(),
        "image/png",
        [ocr_local.FieldSpec("contract_account", "Contract account number")],
        timeout_seconds=120,
        document_type_code=kinds.form_code(kinds.BILL, kinds.ELECTRICITY_BILL),
    )
    field = found.fields["contract_account"]
    assert field.value == ACCOUNT
    assert field.confidence >= 0.8


# ---------- the page, in a real browser ----------

PAGE = """<!doctype html><title>Zatanna</title>
<input type="number" placeholder="Enter Contract Account">
<input type="button" value="SEARCH">
<input type="text" placeholder="Contract Account No." readonly>
<input type="button" value="PAY NOW" onclick="fetch('/pay', {method: 'POST'})">
<script>
document.querySelector('[value=SEARCH]').onclick = () => fetch(
  '/v1/zatanna/webExecutor/execute/abc', {method: 'POST', body: JSON.stringify(
    {payload: {contractAccount: document.querySelector('input').value}})})
</script>"""


@pytest.fixture
def site():
    """A provider whose requests are answered here: ``site(answer)``."""
    asked = []

    def make(status=200, body=None, page=PAGE, **options):
        def handle(route):
            request = route.request
            asked.append((request.method, request.url, request.post_data))
            if request.method == "POST":
                route.fulfill(
                    status=status,
                    content_type="application/json",
                    body=body if isinstance(body, str) else json.dumps(body),
                )
            else:
                route.fulfill(status=200, content_type="text/html", body=page)

        return GoaElectricityProvider(handle=handle, **options)

    make.asked = asked
    from playwright.sync_api import sync_playwright

    try:
        with sync_playwright() as playwright:
            playwright.chromium.launch(headless=True).close()
    except Exception as exc:  # noqa: BLE001 - only a missing browser skips
        pytest.skip(f"Chromium for Playwright is not installed ({type(exc).__name__})")
    return make


def test_the_number_is_typed_and_searched_and_nothing_else(site):
    bill = site(body=answer()).find(ACCOUNT)
    assert bill.name == "ASHA SAMPLE"
    posts = [a for a in site.asked if a[0] == "POST"]
    assert len(posts) == 1  # SEARCH only: never a payment
    assert "/webExecutor/execute/" in posts[0][1]
    assert json.loads(posts[0][2]) == {"payload": {"contractAccount": ACCOUNT}}


def test_an_unknown_number(site):
    with pytest.raises(e.ElectricitySiteError, match="does not know"):
        site(body={"Status": "Please enter the correct CA number"}).find("60000000000")


@pytest.mark.parametrize(
    ("options", "message"),
    [
        ({"status": 500, "body": {}}, e.NOT_RESPONDED),
        ({"body": "not json"}, e.PAGE_CHANGED),
        ({"page": "<h1>Closed</h1>", "page_timeout_ms": 800}, e.NOT_RESPONDED),
        (
            {"page": PAGE.replace("fetch(", "void ("), "answer_timeout_ms": 800},
            e.NOT_RESPONDED,
        ),
    ],
)
def test_a_site_in_trouble(site, options, message):
    with pytest.raises(e.ElectricitySiteError) as failed:
        site(**options).find(ACCOUNT)
    assert str(failed.value) == message
