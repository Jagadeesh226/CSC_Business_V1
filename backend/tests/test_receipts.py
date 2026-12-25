"""Phase 3.1: receipt details, search and printable PDF."""

import io
import itertools
import json
import re
from datetime import datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest
from pypdf import PdfReader
from sqlalchemy import select

from app.core.config import get_settings
from app.core.money_words import number_in_words, rupees_in_words
from app.models import AuditLog, Receipt
from app.repositories.readiness_repository import business_today

API = "/api/v1"
_keys = itertools.count(1)


@pytest.fixture
def customer(make_customer):
    return make_customer(name="Ravi Kumar", phone="9876543210")


@pytest.fixture
def make_job(client, customer, make_service):
    service = make_service(name="RC Renewal")  # fixed 100.00

    def _make(title="RC renewal", who=None):
        job = (
            (who or client)
            .post(
                f"{API}/jobs",
                json={
                    "customer_id": customer.id,
                    "service_id": service.id,
                    "title": title,
                },
            )
            .json()
        )
        client.post(
            f"{API}/jobs/{job['id']}/fees",
            json={"fee_type": "department", "description": "RTO fee", "amount": "57"},
        )
        return job

    return _make


def pay(client, job_id, amount="100.00", method="cash", **extra):
    response = client.post(
        f"{API}/jobs/{job_id}/payments",
        json={"amount": amount, "method": method, **extra},
        headers={"Idempotency-Key": f"receipt-test-{next(_keys):06d}"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def pdf_text(response) -> str:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    reader = PdfReader(io.BytesIO(response.content))
    return "\n".join(page.extract_text() for page in reader.pages)


# ---------- amount in words ----------


@pytest.mark.parametrize(
    "amount, words",
    [
        ("0", "Rupees Zero Only"),
        ("7", "Rupees Seven Only"),
        ("157.00", "Rupees One Hundred Fifty Seven Only"),
        ("1250.50", "Rupees One Thousand Two Hundred Fifty and Paise Fifty Only"),
        ("100000", "Rupees One Lakh Only"),
        (
            "2345678.05",
            (
                "Rupees Twenty Three Lakh Forty Five Thousand Six Hundred "
                "Seventy Eight and Paise Five Only"
            ),
        ),
        ("10000000", "Rupees One Crore Only"),
        (
            "999999999.99",
            (
                "Rupees Ninety Nine Crore Ninety Nine Lakh Ninety Nine "
                "Thousand Nine Hundred Ninety Nine and Paise Ninety Nine Only"
            ),
        ),
    ],
)
def test_rupees_in_words(amount, words):
    assert rupees_in_words(Decimal(amount)) == words


def test_number_in_words_edges():
    assert number_in_words(19) == "Nineteen"
    assert number_in_words(20) == "Twenty"
    assert number_in_words(101) == "One Hundred One"
    assert number_in_words(100_001) == "One Lakh One"


# ---------- detail ----------


def test_receipt_detail(client, admin_user, make_job):
    job = make_job()
    payment = pay(
        client, job["id"], "100.00", method="upi", reference_number="400000000042"
    )
    receipt_id = payment["receipt"]["id"]

    body = client.get(f"{API}/receipts/{receipt_id}").json()

    assert body["receipt_number"] == payment["receipt"]["receipt_number"]
    assert body["status"] == "issued"
    assert (body["payment_id"], body["job_id"]) == (payment["id"], job["id"])
    assert body["issued_by"]["id"] == admin_user.id
    assert body["print_count"] == 0
    assert body["amount_in_words"] == "Rupees One Hundred Only"
    snapshot = body["snapshot"]
    assert snapshot["customer"] == {
        "id": job["customer"]["id"],
        "name": "Ravi Kumar",
        # Owner decision (12 Dec 2026): nothing masked.
        "phone": "9876543210",
    }
    assert (snapshot["fees_total"], snapshot["amount"], snapshot["balance_after"]) == (
        "157.00",
        "100.00",
        "57.00",
    )
    assert (snapshot["method"], snapshot["reference_number"]) == ("upi", "400000000042")
    assert client.get(f"{API}/receipts/999999").status_code == 404


# ---------- PDF ----------


def test_every_print_looks_the_same_and_is_counted(client, make_job, db_session):
    job = make_job()
    first_payment = pay(client, job["id"], "100.00")
    second_payment = pay(
        client, job["id"], "57.00", method="card", reference_number="AUTH07"
    )
    receipt_id = second_payment["receipt"]["id"]
    url = f"{API}/receipts/{receipt_id}/print"

    original = client.post(url)
    text = pdf_text(original)
    assert original.headers["cache-control"] == "no-store"
    assert (
        original.headers["content-disposition"]
        == f'inline; filename="{second_payment["receipt"]["receipt_number"]}.pdf"'
    )
    for expected in (
        second_payment["receipt"]["receipt_number"],
        "RC Renewal",
        "Ravi Kumar",
        "9876543210",  # in full (owner decision, 12 Dec 2026)
        # New receipts print the new labels (12 Dec 2026).
        "Expense: RC Renewal",
        "Department: RTO fee",
        "Rs. 157.00",  # total fees
        "Rs. 100.00",  # paid earlier
        "Rs. 57.00",  # received now
        "Rs. 0.00",  # balance
        "Rupees Fifty Seven Only",
        "Card (ref. AUTH07)",
        "Admin Test",
        "not a tax invoice",
    ):
        assert expected in text, expected
    # The top is the shop's name alone; no job number and no time of day
    # (owner request, 25 Dec 2026).
    lines = text.splitlines()
    assert lines[0].strip() == "TS COMPUTERS"
    assert lines[1].startswith("Customer")
    assert "PAYMENT RECEIPT" not in text
    assert get_settings().centre_name not in text
    assert "Job no" not in text and job["job_number"] not in text
    issued = datetime.fromisoformat(second_payment["receipt"]["issued_at"])
    day = issued.astimezone(ZoneInfo("Asia/Kolkata")).strftime("%d-%m-%Y")
    assert day in text
    assert not re.search(r"\d:\d\d|\b[AP]M\b", text)

    again = pdf_text(client.post(url))
    # Another copy is not marked as one (owner request, 25 Dec 2026); that
    # it was printed again is in the count and in the audit log.
    assert again == text
    assert "DUPLICATE" not in text.upper()
    assert client.get(f"{API}/receipts/{receipt_id}").json()["print_count"] == 2
    entries = db_session.scalars(
        select(AuditLog)
        .where(AuditLog.action == "receipt_printed")
        .order_by(AuditLog.id)
    ).all()
    assert [json.loads(e.details) for e in entries] == [
        {
            "receipt_number": second_payment["receipt"]["receipt_number"],
            "copy": 1,
            "duplicate": False,
        },
        {
            "receipt_number": second_payment["receipt"]["receipt_number"],
            "copy": 2,
            "duplicate": True,
        },
    ]
    assert {e.entity_type for e in entries} == {"receipt"}
    assert first_payment["receipt"]["id"] != receipt_id


def test_reprint_shows_the_receipt_as_issued(client, make_job, customer):
    job = make_job()
    payment = pay(client, job["id"], "100.00")
    client.patch(f"{API}/customers/{customer.id}", json={"name": "Ravi K Kumar"})
    fees = client.get(f"{API}/jobs/{job['id']}/fees").json()["items"]
    client.patch(
        f"{API}/jobs/{job['id']}/fees/{fees[1]['id']}", json={"amount": "60.00"}
    )
    text = pdf_text(client.post(f"{API}/receipts/{payment['receipt']['id']}/print"))
    assert "Ravi Kumar" in text and "Ravi K Kumar" not in text
    assert "Rs. 157.00" in text


def test_cancelled_receipt_prints_cancelled(client, make_job):
    job = make_job()
    payment = pay(client, job["id"])
    client.post(
        f"{API}/payments/{payment['id']}/void", json={"reason": "Entered twice"}
    )
    text = pdf_text(client.post(f"{API}/receipts/{payment['receipt']['id']}/print"))
    assert [line.strip() for line in text.splitlines()[:2]] == [
        "TS COMPUTERS",
        "CANCELLED",
    ]
    assert "Reason: Entered twice" in text
    detail = client.get(f"{API}/receipts/{payment['receipt']['id']}").json()
    assert (detail["status"], detail["cancel_reason"]) == ("cancelled", "Entered twice")


def test_names_outside_the_builtin_font_still_print(
    client, make_customer, make_service
):
    hindi = make_customer(name="रवि Kumar", phone="9000000001")
    job = client.post(
        f"{API}/jobs",
        json={"customer_id": hindi.id, "service_id": make_service().id, "title": "T"},
    ).json()
    payment = pay(client, job["id"], "100.00")
    text = pdf_text(client.post(f"{API}/receipts/{payment['receipt']['id']}/print"))
    assert "Kumar" in text  # unprintable letters become "?", the print works


def test_failed_render_is_not_counted(client, make_job, db_session, monkeypatch):
    from app.services import receipt_pdf

    job = make_job()
    payment = pay(client, job["id"])

    def broken(**_):
        raise RuntimeError("printer on fire")

    monkeypatch.setattr(receipt_pdf, "render", broken)
    # An unexpected error is answered with the safe 500 (Phase 6.7 step 7.1).
    response = client.post(f"{API}/receipts/{payment['receipt']['id']}/print")
    assert response.status_code == 500
    assert "printer on fire" not in response.text
    db_session.rollback()
    receipt = db_session.get(Receipt, payment["receipt"]["id"])
    db_session.refresh(receipt)
    assert receipt.print_count == 0


# ---------- access ----------


def test_employees_see_only_receipts_of_their_jobs(
    client, make_job, make_user, make_client
):
    mine_user, other_user = make_user("employee"), make_user("employee")
    mine, other = make_client(mine_user), make_client(other_user)
    my_job = make_job("mine", who=mine)
    their_job = make_job("theirs", who=other)
    my_receipt = pay(mine, my_job["id"])["receipt"]
    their_receipt = pay(other, their_job["id"])["receipt"]

    listed = mine.get(f"{API}/receipts").json()
    assert [r["id"] for r in listed["items"]] == [my_receipt["id"]]
    assert mine.get(f"{API}/receipts/{their_receipt['id']}").status_code == 404
    assert mine.post(f"{API}/receipts/{their_receipt['id']}/print").status_code == 404
    assert mine.post(f"{API}/receipts/{my_receipt['id']}/print").status_code == 200
    # Filters never reach into other people's jobs.
    for params in ({"job_id": their_job["id"]}, {"search": their_job["job_number"]}):
        assert mine.get(f"{API}/receipts", params=params).json()["total"] == 0
    # Admins see both.
    assert client.get(f"{API}/receipts").json()["total"] == 2

    # Taken off the job: the receipt is no longer theirs to see.
    client.delete(f"{API}/jobs/{my_job['id']}/assignments/{mine_user.id}")
    assert mine.get(f"{API}/receipts/{my_receipt['id']}").status_code == 404
    assert mine.get(f"{API}/receipts").json()["total"] == 0


def test_receipts_need_sign_in(anon_client):
    assert anon_client.get(f"{API}/receipts").status_code == 401
    assert anon_client.post(f"{API}/receipts/1/print").status_code == 401


# ---------- search ----------


def test_receipt_search(
    client, admin_user, make_job, make_customer, make_service, db_session
):
    job = make_job("first")
    cash = pay(client, job["id"], "100.00")
    upi = pay(client, job["id"], "57.00", method="upi", reference_number="400000000001")
    other_customer = make_customer(name="Meena Devi", phone="9000000002")
    other_job = client.post(
        f"{API}/jobs",
        json={
            "customer_id": other_customer.id,
            "service_id": make_service().id,
            "title": "Other",
        },
    ).json()
    other = pay(client, other_job["id"], "10.00")
    client.post(f"{API}/payments/{other['id']}/void", json={"reason": "Mistake"})

    def ids(**params):
        response = client.get(f"{API}/receipts", params=params)
        assert response.status_code == 200, response.text
        return [r["id"] for r in response.json()["items"]]

    newest_first = [other["receipt"]["id"], upi["receipt"]["id"], cash["receipt"]["id"]]
    assert ids() == newest_first
    assert ids(search=cash["receipt"]["receipt_number"]) == [cash["receipt"]["id"]]
    assert ids(search=other_job["job_number"]) == [other["receipt"]["id"]]
    assert ids(search="meena") == [other["receipt"]["id"]]
    # "_" and "%" are literal: "RCP_" must not match "RCP-".
    assert ids(search="RCP_") == []
    assert ids(search="RCP%2026") == []
    assert ids(customer_id=other_customer.id) == [other["receipt"]["id"]]
    assert ids(job_id=job["id"]) == newest_first[1:]
    assert ids(method="upi") == [upi["receipt"]["id"]]
    assert ids(status="cancelled") == [other["receipt"]["id"]]
    assert ids(status="issued") == newest_first[1:]
    today = business_today(db_session)
    assert ids(date_from=today.isoformat(), date_to=today.isoformat()) == newest_first
    assert ids(date_from=(today + timedelta(days=1)).isoformat()) == []
    assert ids(date_to=(today - timedelta(days=1)).isoformat()) == []

    item = client.get(f"{API}/receipts", params={"method": "upi"}).json()["items"][0]
    assert item == {
        "id": upi["receipt"]["id"],
        "receipt_number": upi["receipt"]["receipt_number"],
        "status": "issued",
        "issued_at": item["issued_at"],
        "job_id": job["id"],
        "job_number": job["job_number"],
        "customer_id": job["customer"]["id"],
        "customer_name": "Ravi Kumar",
        "amount": "57.00",
        "method": "upi",
        "service_name": "RC Renewal",
        "balance_after": "0.00",
        "issued_by": {"id": admin_user.id, "name": admin_user.name},
    }
    page = client.get(f"{API}/receipts", params={"page_size": 2, "page": 2}).json()
    assert (page["total"], page["total_pages"], len(page["items"])) == (3, 2, 1)
    assert client.get(f"{API}/receipts", params={"method": "gold"}).status_code == 422


def test_an_admin_picks_out_what_one_employee_issued(
    client, admin_user, make_job, make_user, make_client
):
    asha, ravi = make_user("employee", name="Asha"), make_user("employee", name="Ravi")
    asha_client, ravi_client = make_client(asha), make_client(ravi)
    job = make_job("shared", who=asha_client)
    client.post(f"{API}/jobs/{job['id']}/assignments", json={"user_id": ravi.id})
    by_asha = pay(asha_client, job["id"], "40.00")["receipt"]["id"]
    by_ravi = pay(ravi_client, job["id"], "30.00")["receipt"]["id"]
    asha_upi = pay(
        asha_client,
        job["id"],
        "20.00",
        method="upi",
        reference_number="400000000002",
    )["receipt"]["id"]
    by_admin = pay(client, job["id"], "10.00")["receipt"]["id"]

    def found(**params):
        response = client.get(f"{API}/receipts", params=params)
        assert response.status_code == 200, response.text
        return response.json()

    def ids(**params):
        return [r["id"] for r in found(**params)["items"]]

    assert ids() == [by_admin, asha_upi, by_ravi, by_asha]
    assert ids(issued_by=asha.id) == [asha_upi, by_asha]
    assert ids(issued_by=ravi.id) == [by_ravi]
    assert ids(issued_by=admin_user.id) == [by_admin]
    # Together with the other filters, and across pages.
    assert ids(issued_by=asha.id, method="upi") == [asha_upi]
    first = found(issued_by=asha.id, page_size=1)
    assert (first["total"], first["total_pages"]) == (2, 2)
    # Every row says who issued it.
    assert [r["issued_by"]["name"] for r in found()["items"]] == [
        admin_user.name,
        "Asha",
        "Ravi",
        "Asha",
    ]
    # Someone who issued nothing (or does not exist) has an empty list.
    assert found(issued_by=2_000_000_000)["total"] == 0
    for wrong in (0, -1, "asha", 2**31):
        response = client.get(f"{API}/receipts", params={"issued_by": wrong})
        assert response.status_code == 422, wrong


def test_only_admins_choose_whose_payments_to_see(
    client, make_job, make_user, make_client
):
    asha = make_user("employee")
    asha_client = make_client(asha)
    pay(asha_client, make_job("hers", who=asha_client)["id"], "10.00")
    for who in (asha.id, 1):
        response = asha_client.get(f"{API}/receipts", params={"issued_by": who})
        assert response.status_code == 403
        assert response.json() == {"detail": "Admin access required."}
    # Without the option nothing changes for them.
    assert asha_client.get(f"{API}/receipts").json()["total"] == 1


# ---------- review fixes ----------


def test_printing_is_a_post_with_csrf(client, make_job):
    """Reloads, prefetches and links from other sites use GET: they must
    never be counted as a print."""
    payment = pay(client, make_job()["id"])
    receipt_id = payment["receipt"]["id"]
    assert client.get(f"{API}/receipts/{receipt_id}/print").status_code == 405
    assert client.get(f"{API}/receipts/{receipt_id}/pdf").status_code == 404
    token = client.headers.pop("X-CSRF-Token")
    assert client.post(f"{API}/receipts/{receipt_id}/print").status_code == 403
    client.headers["X-CSRF-Token"] = token
    assert client.get(f"{API}/receipts/{receipt_id}").json()["print_count"] == 0
    pdf_text(client.post(f"{API}/receipts/{receipt_id}/print"))
    assert client.get(f"{API}/receipts/{receipt_id}").json()["print_count"] == 1


def test_long_text_wraps_instead_of_overlapping(
    client, make_customer, make_service, db_session
):
    long_name = "Venkata " * 20 + "Subramanian"
    customer = make_customer(name=long_name.strip(), phone="9000000003")
    job = client.post(
        f"{API}/jobs",
        json={
            "customer_id": customer.id,
            "service_id": make_service().id,
            "title": "T",
        },
    ).json()
    description = "Government portal convenience charge for online application " * 4
    client.post(
        f"{API}/jobs/{job['id']}/fees",
        json={"fee_type": "expense", "description": description, "amount": "1250"},
    )
    payment = pay(client, job["id"], "100.00")
    response = client.post(f"{API}/receipts/{payment['receipt']['id']}/print")
    text = pdf_text(response)
    # The amount stays in its own column, whole and readable.
    assert "Rs. 1,250.00" in text
    assert "Subramanian" in text
    assert len(PdfReader(io.BytesIO(response.content)).pages) == 1


def test_fee_without_description_prints_only_its_type(client, make_job):
    job = make_job()
    for fee_type, amount in (("expense", "41.00"), ("department", "42.00")):
        added = client.post(
            f"{API}/jobs/{job['id']}/fees",
            json={"fee_type": fee_type, "amount": amount},
        )
        assert added.status_code == 201, added.text
    payment = pay(client, job["id"], "10.00")
    receipt = payment["receipt"]["id"]
    text = pdf_text(client.post(f"{API}/receipts/{receipt}/print"))
    # Only the type, with no dangling colon where the description would be.
    assert "Expense Rs. 41.00" in text
    assert "Department Rs. 42.00" in text


def test_the_number_and_the_mark_repeat_on_every_page(client, make_job, db_session):
    job = make_job()
    for n in range(40):
        client.post(
            f"{API}/jobs/{job['id']}/fees",
            json={"fee_type": "expense", "description": f"Item {n}", "amount": "1"},
        )
    payment = pay(client, job["id"], "10.00")
    receipt_id = payment["receipt"]["id"]
    voided = client.post(
        f"{API}/payments/{payment['id']}/void", json={"reason": "x" * 1000}
    )
    assert voided.status_code == 200, voided.text
    client.post(f"{API}/receipts/{receipt_id}/print")
    reader = PdfReader(
        io.BytesIO(client.post(f"{API}/receipts/{receipt_id}/print").content)
    )
    assert len(reader.pages) > 1
    for page in reader.pages[1:]:
        text = page.extract_text()
        assert payment["receipt"]["receipt_number"] in text
        assert "CANCELLED" in text and "DUPLICATE" not in text
    # A very long reason is shortened on paper (kept in full in the record).
    assert "x" * 400 not in reader.pages[0].extract_text().replace("\n", "")


def test_missing_font_file_falls_back(client, make_job, monkeypatch):
    monkeypatch.setattr(get_settings(), "receipt_font_path", "/nonexistent/font.ttf")
    payment = pay(client, make_job()["id"])
    text = pdf_text(client.post(f"{API}/receipts/{payment['receipt']['id']}/print"))
    assert "TS COMPUTERS" in text


def test_negative_amounts_have_no_words():
    with pytest.raises(ValueError):
        rupees_in_words(Decimal("-5.50"))
    with pytest.raises(ValueError):
        number_in_words(-1)


def test_old_receipts_load_even_if_names_change_later(client, make_job, db_session):
    payment = pay(client, make_job()["id"])
    receipt = db_session.get(Receipt, payment["receipt"]["id"])
    receipt.snapshot = {
        **receipt.snapshot,
        "method": "demand_draft",  # a method that no longer exists
        "fees": [{"fee_type": "stamp_duty", "description": "Old", "amount": "1.00"}],
    }
    db_session.flush()
    assert client.get(f"{API}/receipts/{receipt.id}").status_code == 200
    text = pdf_text(client.post(f"{API}/receipts/{receipt.id}/print"))
    assert "demand_draft" in text and "stamp_duty: Old" in text
    assert client.get(f"{API}/receipts").status_code == 200


def test_search_finds_the_printed_and_the_current_name(client, make_job, customer):
    payment = pay(client, make_job()["id"])
    client.patch(f"{API}/customers/{customer.id}", json={"name": "Ravi Prakash"})

    def found(term):
        items = client.get(f"{API}/receipts", params={"search": term}).json()["items"]
        return [i["id"] for i in items]

    assert found("Ravi Kumar") == [payment["receipt"]["id"]]  # as printed
    assert found("Prakash") == [payment["receipt"]["id"]]  # as now


def test_date_filter_follows_the_centres_calendar(client, make_job, db_session):
    from datetime import UTC, datetime

    payment = pay(client, make_job()["id"])
    receipt = db_session.get(Receipt, payment["receipt"]["id"])
    # 19:00 UTC on 1 March is 00:30 on 2 March in India.
    receipt.issued_at = datetime(2026, 3, 1, 19, 0, tzinfo=UTC)
    db_session.flush()

    def found(**params):
        return client.get(f"{API}/receipts", params=params).json()["total"]

    assert found(date_from="2026-03-02", date_to="2026-03-02") == 1
    assert found(date_from="2026-03-01", date_to="2026-03-01") == 0
    assert found(date_to="2026-03-01") == 0
    assert found(date_from="2026-03-03") == 0

    # Exactly midnight in India (18:30 UTC) belongs to the new day only.
    receipt.issued_at = datetime(2026, 3, 2, 18, 30, tzinfo=UTC)
    db_session.flush()
    assert found(date_to="2026-03-02") == 0
    assert found(date_from="2026-03-03", date_to="2026-03-03") == 1
