"""Electricity bills (owner, 27 Dec 2026): the photo's number, the search
done in the background, the list, the Excel file and the reminders 10 and 5
days before the due date.

The site is the fake one (``FakeElectricityProvider``): the last two digits
of a number are the days until the bill is due. Every value is FAKE.
"""

import io
import json
from datetime import timedelta

import pytest
from flow_helpers import run_worker
from openpyxl import load_workbook
from sqlalchemy import func, select, text, update
from test_migration_performance import alembic  # noqa: F401

from app.models import (
    AuditLog,
    BackgroundTask,
    DailyRun,
    ElectricityBill,
    ElectricityLookup,
    Notification,
)
from app.repositories.readiness_repository import business_today
from app.services import electricity_service as service
from app.services.integration import electricity
from app.services.integration.electricity import FIELDS, FoundBill
from app.workers import (
    document_read_handler,  # noqa: F401 - registers its task
    electricity_jobs,  # noqa: F401 - registers its task
)

API = "/api/v1"
BILLS = f"{API}/electricity-bills"
READS = f"{API}/document-reads"
PNG = b"\x89PNG\r\n\x1a\n"


def account(days: int, start: str = "600123456") -> str:
    return f"{start}{days:02d}"


def search(client, number):
    response = client.post(f"{BILLS}/lookups", json={"contract_account": number})
    assert response.status_code == 202, response.text
    return response.json()


@pytest.fixture
def add(db_session):
    """Search for a bill and let the worker find it; returns the bill."""

    def _add(client, number):
        lookup = search(client, number)
        run_worker(db_session, 1)
        done = client.get(f"{BILLS}/lookups/{lookup['id']}").json()
        assert done["status"] == "done", done
        return done["bill"]

    return _add


def reminders(db, user=None, unread=True):
    stmt = select(Notification).where(Notification.kind == "electricity_bill_due")
    if user is not None:
        stmt = stmt.where(Notification.user_id == user.id)
    if unread:
        stmt = stmt.where(Notification.read_at.is_(None))
    return db.scalars(stmt.order_by(Notification.id)).all()


def move_due_date(db, bill_id, days):
    """As if days had passed: the bill is now due in ``days``."""
    db.execute(
        update(ElectricityBill)
        .where(ElectricityBill.id == bill_id)
        .values(due_date=business_today(db) + timedelta(days=days))
    )
    db.query(DailyRun).delete()
    db.flush()
    db.expire_all()


def actions(db):
    return db.scalars(
        select(AuditLog.action)
        .where(AuditLog.action.like("electricity%"))
        .order_by(AuditLog.id)
    ).all()


# ---------- the photo ----------


def photo(raw_text):
    return PNG + b"FAKEOCR:" + json.dumps({"raw_text": raw_text}).encode()


def read_photo(client, db, raw_text):
    response = client.post(
        READS,
        files={"file": ("bill.png", _real_png(raw_text), "image/png")},
        data={"document_type": "electricity_bill"},
    )
    assert response.status_code == 202, response.text
    run_worker(db, 1)
    return client.get(f"{READS}/{response.json()['id']}").json()


def _real_png(raw_text):
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", (40, 40), "white").save(out, format="PNG")
    return out.getvalue() + photo(raw_text)[len(PNG) :]


def test_a_photo_gives_the_number(employee_client, db_session):
    read = read_photo(
        employee_client, db_session, "ELECTRICITY\nContract Account No 60012345610"
    )
    assert read["status"] == "done"
    assert read["document_type"] == "electricity_bill"
    assert read["bill_fields"] == {
        "contract_account": {"value": "60012345610", "confidence": 0.95}
    }
    # It fills no form.
    assert "vehicle_fields" not in read
    assert not any(read["fields"].values())


def test_a_photo_without_a_number(employee_client, db_session):
    read = read_photo(employee_client, db_session, "A LETTER\nDear customer")
    assert (read["status"], read["bill_fields"]) == ("done", {"contract_account": None})


def test_other_reads_have_no_bill_fields(employee_client, db_session):
    response = employee_client.post(
        READS, files={"file": ("a.png", _real_png("Name\nASHA"), "image/png")}
    )
    run_worker(db_session, 1)
    read = employee_client.get(f"{READS}/{response.json()['id']}").json()
    assert "bill_fields" not in read


def test_a_bill_photo_makes_no_customer_and_no_vehicle(
    employee_client, db_session, make_customer
):
    read = read_photo(employee_client, db_session, "CA No 60012345610")
    response = employee_client.post(
        f"{API}/customers", json={"name": "Asha Sample", "document_read_id": read["id"]}
    )
    assert response.status_code == 422
    assert "electricity bill" in response.json()["detail"]
    response = employee_client.post(
        f"{API}/vehicles",
        json={
            "customer_id": make_customer().id,
            "registration_number": "GA 07 AB 1234",
            "category": "private_four_wheeler",
            "document_read_id": read["id"],
        },
    )
    assert response.status_code == 422


# ---------- the search ----------


def test_every_detail_is_shown_and_saved(employee_client, db_session, employee_user):
    lookup = search(employee_client, account(8))
    assert (lookup["status"], lookup["bill"]) == ("pending", None)
    run_worker(db_session, 1)
    lookup = employee_client.get(f"{BILLS}/lookups/{lookup['id']}").json()
    assert (lookup["status"], lookup["failure_reason"]) == ("done", None)
    bill = lookup["bill"]
    due = business_today(db_session) + timedelta(days=8)
    assert bill["contract_account"] == account(8)
    assert bill["name"] == "SAMPLE CONSUMER 5608"
    assert (bill["amount"], bill["days_left"]) == ("1250.50", 8)
    assert bill["due_date"] == due.isoformat()
    assert bill["created_by_name"] == employee_user.name
    assert (bill["paid_at"], bill["can_remove"]) == (None, True)
    shown = {d["key"]: (d["kind"], d["value"]) for d in bill["details"]}
    # Everything the site shows, but its empty e-mail.
    assert set(shown) == {f.key for f in FIELDS} - {"email"}
    assert shown["due_date"] == ("date", due.isoformat())
    assert shown["electricity_duty"] == ("amount", "75.00")
    assert shown["division"] == ("text", "Sample Division")
    assert employee_client.get(f"{BILLS}/{bill['id']}").json() == bill
    assert actions(db_session) == [
        "electricity_bill_searched",
        "electricity_bill_added",
    ]


def test_an_unknown_number_and_a_site_that_is_down(employee_client, db_session):
    for number, words in (
        ("60000000000", "does not know"),
        ("60099000000", "did not respond"),
    ):
        lookup = search(employee_client, number)
        run_worker(db_session, 1)
        lookup = employee_client.get(f"{BILLS}/lookups/{lookup['id']}").json()
        assert (lookup["status"], lookup["bill"]) == ("failed", None)
        assert words in lookup["failure_reason"]
    assert db_session.scalar(select(func.count()).select_from(ElectricityBill)) == 0
    # An answer, not a broken task: the admins are not alarmed.
    assert set(db_session.scalars(select(BackgroundTask.status))) == {"succeeded"}


@pytest.mark.parametrize(
    "number", ["", "6001234567", "600123456789", "6001234567a", "६००१२३४५६७८"]
)
def test_only_eleven_digits(employee_client, number):
    response = employee_client.post(
        f"{BILLS}/lookups", json={"contract_account": number}
    )
    assert response.status_code == 422


def test_the_same_search_twice_is_one_and_only_a_few_wait(employee_client):
    first = search(employee_client, account(20))
    assert search(employee_client, account(20))["id"] == first["id"]
    search(employee_client, account(21))
    search(employee_client, account(22))
    response = employee_client.post(
        f"{BILLS}/lookups", json={"contract_account": account(23)}
    )
    assert response.status_code == 409


def test_a_day_has_a_limit(employee_client, db_session, add, monkeypatch):
    monkeypatch.setattr(service, "MAX_PER_DAY", 1)
    add(employee_client, account(20))
    response = employee_client.post(
        f"{BILLS}/lookups", json={"contract_account": account(21)}
    )
    assert response.status_code == 409
    assert "today" in response.json()["detail"]


def test_the_same_bill_again_brings_it_up_to_date(
    employee_client, db_session, add, monkeypatch
):
    bill = add(employee_client, account(30))
    real = electricity.FakeElectricityProvider.find

    def changed(self, number):
        found = real(self, number)
        return FoundBill(found.details | {"bill_amount": "99.00"})

    monkeypatch.setattr(electricity.FakeElectricityProvider, "find", changed)
    again = add(employee_client, account(30))
    assert (again["id"], again["amount"]) == (bill["id"], "99.00")

    def next_month(self, number):
        found = real(self, number)
        return FoundBill(found.details | {"bill_no": "NEXT"})

    monkeypatch.setattr(electricity.FakeElectricityProvider, "find", next_month)
    later = add(employee_client, account(30))
    assert later["id"] != bill["id"]
    assert employee_client.get(BILLS).json()["total"] == 2


def test_bills_without_a_number_are_told_apart_by_their_due_date(
    employee_client, add, monkeypatch
):
    due = {"due_date": "2026-12-01"}

    def nameless(self, number):
        return FoundBill({"contract_account": number, "bill_amount": "10.00"} | due)

    monkeypatch.setattr(electricity.FakeElectricityProvider, "find", nameless)
    first = add(employee_client, account(30))
    employee_client.patch(f"{BILLS}/{first['id']}", json={"paid": True})
    assert add(employee_client, account(30))["id"] == first["id"]
    due["due_date"] = "2027-01-01"
    later = add(employee_client, account(30))
    assert (later["id"] != first["id"], later["paid_at"]) == (True, None)


def test_a_search_whose_task_vanished_fails(employee_client, db_session):
    lookup = search(employee_client, account(20))
    db_session.query(BackgroundTask).delete()
    assert service.recover_stuck(db_session) == 0  # only just asked
    db_session.execute(
        update(ElectricityLookup).values(
            created_at=func.now() - text("interval '5 minutes'")
        )
    )
    assert service.recover_stuck(db_session) == 1
    db_session.flush()
    db_session.expire_all()
    done = employee_client.get(f"{BILLS}/lookups/{lookup['id']}").json()
    assert done["status"] == "failed"


# ---------- who sees what ----------


def test_an_employee_sees_only_the_bills_they_searched(
    client, employee_client, make_user, make_client, add, db_session
):
    bill = add(employee_client, account(20))
    other = make_client(make_user())
    url = f"{BILLS}/{bill['id']}"
    lookup_id = db_session.scalar(select(ElectricityLookup.id))
    assert other.get(BILLS).json()["total"] == 0
    for response in (
        other.get(url),
        other.patch(url, json={"paid": True}),
        other.delete(url),
        other.get(f"{BILLS}/lookups/{lookup_id}"),
        other.get(f"{BILLS}/999999"),
    ):
        assert response.status_code == 404
    assert actions(db_session).count("electricity_bill_access_denied") == 3
    # The admin sees it. The other employee too, once they searched for it.
    assert client.get(BILLS).json()["total"] == 1
    assert client.get(url).json()["can_remove"] is True
    again = add(other, account(20))
    assert (again["id"], again["can_remove"]) == (bill["id"], False)
    response = other.delete(url)
    assert response.status_code == 403
    assert "person who added" in response.json()["detail"]


def test_the_list(employee_client, add):
    for days in (30, 3, 12):
        add(employee_client, account(days))
    listed = employee_client.get(BILLS, params={"state": "to_pay"}).json()
    assert [b["days_left"] for b in listed["items"]] == [3, 12, 30]
    first = listed["items"][0]
    employee_client.patch(f"{BILLS}/{first['id']}", json={"paid": True})

    def found(**params):
        items = employee_client.get(BILLS, params=params).json()["items"]
        return [b["days_left"] for b in items]

    assert found(state="to_pay") == [12, 30]
    assert found(state="paid") == [3]
    assert len(found()) == 3
    assert found(search="consumer 5612") == [12]
    assert found(search=account(30)) == [30]
    assert found(search="%") == []
    page = employee_client.get(BILLS, params={"page_size": 2, "page": 2}).json()
    assert (len(page["items"]), page["total"], page["total_pages"]) == (1, 3, 2)


def test_a_removed_bill_is_gone_and_can_be_added_again(
    employee_client, client, db_session, add
):
    bill = add(employee_client, account(4))
    assert len(reminders(db_session)) == 2
    assert employee_client.delete(f"{BILLS}/{bill['id']}").status_code == 204
    assert employee_client.get(f"{BILLS}/{bill['id']}").status_code == 404
    assert client.get(BILLS).json()["total"] == 0
    assert reminders(db_session) == []
    lookup_id = db_session.scalar(select(ElectricityLookup.id))
    assert employee_client.get(f"{BILLS}/lookups/{lookup_id}").json()["bill"] is None
    assert add(employee_client, account(4))["id"] != bill["id"]
    assert "electricity_bill_removed" in actions(db_session)


# ---------- paid, and the reminders ----------


@pytest.mark.parametrize(
    ("days", "stage"),
    [(11, None), (10, 10), (6, 10), (5, 5), (1, 5), (0, 5), (-1, None)],
)
def test_stages(days, stage):
    assert service.stage_for(days) == stage


def test_reminders_ten_and_five_days_before(
    client, employee_client, make_user, admin_user, employee_user, add, db_session
):
    make_user()  # another employee is told nothing
    make_user("admin", is_active=False)
    bill = add(employee_client, account(11))
    service.run_daily(db_session)
    assert reminders(db_session) == []

    move_due_date(db_session, bill["id"], 10)
    assert service.run_daily(db_session) == 2
    assert service.run_daily(db_session) == 0  # once a day
    db_session.query(DailyRun).delete()
    assert service.run_daily(db_session) == 0  # and once a stage
    told = reminders(db_session)
    assert {n.user_id for n in told} == {admin_user.id, employee_user.id}
    assert told[0].title == "Electricity bill due in 10 days: SAMPLE CONSUMER 5611"
    assert "Rs 1,250.50. Due on " in told[0].body
    shown = client.get(f"{API}/notifications").json()["items"][0]
    assert shown["electricity_bill_id"] == bill["id"]

    # Five days before: a new one, and the first is no longer unread.
    move_due_date(db_session, bill["id"], 5)
    assert service.run_daily(db_session) == 2
    told = reminders(db_session, employee_user)
    assert [n.title for n in told] == [
        "Electricity bill due in 5 days: SAMPLE CONSUMER 5611"
    ]

    # The due date has passed: nothing new, nothing left unread.
    move_due_date(db_session, bill["id"], -1)
    assert service.run_daily(db_session) == 0
    assert reminders(db_session) == []


def test_a_bill_found_late_reminds_at_once(
    employee_client, add, db_session, admin_user, employee_user
):
    add(employee_client, account(3))
    told = reminders(db_session)
    assert {n.user_id for n in told} == {admin_user.id, employee_user.id}
    assert "due in 3 days" in told[0].title
    add(employee_client, account(3))  # looked up again: told once
    assert len(reminders(db_session, unread=False)) == 2


def test_a_colleague_who_looks_it_up_is_reminded_too(
    employee_client, make_user, make_client, add, db_session
):
    add(employee_client, account(9))
    colleague = make_user()
    add(make_client(colleague), account(9))
    assert len(reminders(db_session, colleague)) == 1


def test_a_paid_bill_reminds_nobody(client, employee_client, add, db_session):
    bill = add(employee_client, account(4))
    url = f"{BILLS}/{bill['id']}"
    assert len(reminders(db_session)) == 2
    paid = client.patch(url, json={"paid": True}).json()
    assert paid["paid_at"]
    assert paid["paid_by_name"] == "Admin Test"
    assert reminders(db_session) == []
    assert client.patch(url, json={"paid": True}).json()["paid_at"] == paid["paid_at"]
    db_session.query(DailyRun).delete()
    assert service.run_daily(db_session) == 0
    add(employee_client, account(4))  # still paid when looked up again
    assert employee_client.get(url).json()["paid_at"]
    # Not paid after all: the reminders are unread again.
    assert client.patch(url, json={"paid": False}).json()["paid_at"] is None
    assert len(reminders(db_session)) == 2
    assert actions(db_session).count("electricity_bill_paid") == 1
    assert actions(db_session).count("electricity_bill_unpaid") == 1


@pytest.mark.parametrize(
    "changes", [{"bill_amount": "0.00"}, {"bill_amount": "20.00-"}, {"due_date": "?"}]
)
def test_nothing_to_pay_or_no_date_reminds_nobody(
    employee_client, add, db_session, monkeypatch, changes
):
    real = electricity.FakeElectricityProvider.find
    monkeypatch.setattr(
        electricity.FakeElectricityProvider,
        "find",
        lambda self, number: FoundBill(real(self, number).details | changes),
    )
    bill = add(employee_client, account(4))
    assert reminders(db_session) == []
    if "due_date" in changes:
        # Shown as the site wrote it, and first to be seen as without a date.
        assert (bill["due_date"], bill["days_left"]) == (None, None)
        shown = {d["key"]: d for d in bill["details"]}
        assert shown["due_date"]["kind"] == "text"


def test_old_failed_searches_are_cleared(employee_client, db_session, add):
    add(employee_client, account(20))
    lookup = search(employee_client, "60000000000")
    run_worker(db_session, 1)
    db_session.execute(
        update(ElectricityLookup).values(
            created_at=func.now() - text("interval '31 days'")
        )
    )
    db_session.query(DailyRun).delete()
    service.run_daily(db_session)
    kept = db_session.scalars(select(ElectricityLookup.id)).all()
    assert len(kept) == 1 and lookup["id"] not in kept


# ---------- Excel ----------


def test_excel_has_every_detail(
    client, employee_client, make_user, make_client, add, db_session, monkeypatch
):
    real = electricity.FakeElectricityProvider.find
    monkeypatch.setattr(
        electricity.FakeElectricityProvider,
        "find",
        lambda self, number: FoundBill(
            real(self, number).details | {"name": "=1+1", "payment_channel": "@x"}
        ),
    )
    bill = add(employee_client, account(12))
    monkeypatch.undo()
    add(client, account(40))
    client.patch(f"{BILLS}/{bill['id']}", json={"paid": True})

    def download(who, **params):
        response = who.get(f"{API}/reports/electricity-bills.xlsx", params=params)
        assert response.status_code == 200, response.text
        assert ".xlsx" in response.headers["content-disposition"]
        ws = load_workbook(io.BytesIO(response.content)).worksheets[0]
        headers = [c.value for c in ws[1]]
        return [dict(zip(headers, row, strict=True)) for row in ws.iter_rows(min_row=2)]

    rows = download(client)
    assert len(rows) == 2
    row = next(r for r in rows if r["Contract account no."].value == account(12))
    assert list(row)[: len(FIELDS)] == [f.label for f in FIELDS]
    # A formula from the site stays text.
    assert (row["Name"].value, row["Name"].data_type) == ("'=1+1", "s")
    assert row["Payment channel"].value == "'@x"
    assert row["Bill amount"].value == 1250.5
    due = business_today(db_session) + timedelta(days=12)
    assert row["Due date"].value.date() == due
    # Capital letters mean other things to Apple Numbers (day of the year).
    for column in ("Bill date", "Due date", "Added on"):
        assert row[column].number_format == "dd-mm-yyyy"
    assert row["Paid"].value == "Yes"
    assert row["Added by"].value == "Employee Test"
    other = next(r for r in rows if r is not row)
    assert (other["Days left"].value, other["Paid"].value) == (40, "No")
    # The list's filters, and each person's own bills.
    assert len(download(client, state="to_pay")) == 1
    assert len(download(employee_client)) == 1
    assert download(make_client(make_user())) == []
    exported = db_session.scalars(
        select(AuditLog).where(AuditLog.action == "electricity_bills_exported")
    ).all()
    assert [json.loads(a.details)["rows"] for a in exported] == [2, 1, 1, 0]


# ---------- migration ----------


def test_the_migration_goes_down_and_up(alembic, test_engine):  # noqa: F811
    from sqlalchemy import inspect

    alembic("b7c8d9e0f1a3", down=True)
    assert "electricity_bills" not in inspect(test_engine).get_table_names()
    columns = {c["name"] for c in inspect(test_engine).get_columns("notifications")}
    assert "electricity_bill_id" not in columns
    alembic("c8d9e0f1a2b4")
    assert "electricity_lookups" in inspect(test_engine).get_table_names()
