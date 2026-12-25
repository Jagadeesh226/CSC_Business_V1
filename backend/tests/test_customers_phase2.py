"""Client Phase 2 (customers): date of birth and gender, regular customers
first, filling a new customer from an Aadhaar/PAN read, birthdays with a
WhatsApp greeting, and the payments list fields. Fake data only."""

import importlib.util
import json
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import quote

import pytest
from alembic.operations import Operations
from alembic.runtime.migration import MigrationContext
from sqlalchemy import func, select, text, update

from app.models import (
    AuditLog,
    BackgroundTask,
    Customer,
    Document,
    DocumentRead,
    DocumentType,
    Job,
    Notification,
    OcrResult,
)
from app.repositories.readiness_repository import business_today
from app.schemas.document_read import DocumentReadType
from app.services import birthday_service, document_read_service
from app.services.integration import ocr_fields
from app.services.integration.ocr_fields import Line
from app.workers import document_read_handler
from app.workers.registry import PermanentTaskError, TaskInfo

API = "/api/v1"
CUSTOMERS = f"{API}/customers"
READS = f"{API}/document-reads"
PNG = b"\x89PNG\r\n\x1a\n"
FAKE_AADHAAR = "2345 6789 0124"  # test value, not a real person's number


def scan(fields=None, error=None) -> bytes:
    """A fake image whose 'OCR' result is embedded for the fake provider."""
    script = {"raw_text": "GOVERNMENT OF INDIA (TEST CARD)"}
    if fields is not None:
        script["fields"] = fields
    if error:
        script["error"] = error
    return PNG + b"FAKEOCR:" + json.dumps(script).encode()


AADHAAR_SCAN = scan(
    {
        "name": ["Asha Testcase", 0.79],
        "aadhaar_number": [FAKE_AADHAAR, 0.95],
        "date_of_birth": ["14/08/1991", 0.99],
        "address": ["12 Test Lane, Testpur", 0.79],
        "gender": ["female", 0.99],
    }
)
PAN_SCAN = scan(
    {
        "name": ["ASHA TESTCASE", 0.7],
        "pan_number": ["ABCDE1234F", 0.9],
        "date_of_birth": ["14/08/1991", 0.85],
        # Not on a PAN card: ignored even if a reader returned it.
        "address": ["Somewhere", 0.5],
    }
)


# ---------- fixtures ----------


@pytest.fixture
def id_types(db_session):
    aadhaar = DocumentType(
        code="AADHAAR",
        name="Aadhaar card",
        sensitivity="sensitive",
        ocr_fields=[
            {"key": "name", "label": "Name", "sensitive": False},
            {"key": "aadhaar_number", "label": "Aadhaar number", "sensitive": True},
            {"key": "date_of_birth", "label": "Date of birth", "sensitive": False},
            {"key": "address", "label": "Address", "sensitive": False},
        ],
    )
    pan = DocumentType(
        code="PAN_CARD",  # an alias: the PAN reader is still chosen
        name="PAN card",
        sensitivity="sensitive",
        ocr_fields=[
            {"key": "pan_number", "label": "PAN", "sensitive": True},
            {"key": "name", "label": "Name", "sensitive": False},
        ],
    )
    db_session.add_all([aadhaar, pan])
    db_session.flush()
    return {"aadhaar": aadhaar, "pan": pan}


def upload_read(c, data=AADHAAR_SCAN, kind="aadhaar"):
    return c.post(
        READS,
        files={"file": ("card.png", data, "image/png")},
        data={"document_type": kind},
    )


def run_read(db_session, read_id):
    read = db_session.get(DocumentRead, read_id)
    task = db_session.get(BackgroundTask, read.task_id)
    info = TaskInfo(
        id=task.id, task_type=task.task_type, payload=task.payload, attempt=1
    )
    result = document_read_handler.run_document_read_ocr(db_session, info)
    db_session.flush()
    return result


def read_done(c, db_session, data=AADHAAR_SCAN, kind="aadhaar"):
    created = upload_read(c, data, kind)
    assert created.status_code == 202, created.text
    run_read(db_session, created.json()["id"])
    return created.json()["id"]


def actions(db_session, entity_type=None):
    stmt = select(AuditLog.action).order_by(AuditLog.id)
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)
    return db_session.scalars(stmt).all()


# ---------- 1. date of birth and gender ----------


def test_date_of_birth_and_gender_are_saved_read_and_cleared(client, db_session):
    created = client.post(
        CUSTOMERS,
        json={
            "name": "Asha Testcase",
            "date_of_birth": "1991-08-14",
            "gender": "female",
        },
    )
    assert created.status_code == 201, created.text
    customer = created.json()["customer"]
    assert (customer["date_of_birth"], customer["gender"]) == ("1991-08-14", "female")
    url = f"{CUSTOMERS}/{customer['id']}"
    assert client.get(url).json()["gender"] == "female"

    changed = client.patch(url, json={"gender": "other", "date_of_birth": "1990-01-02"})
    assert changed.status_code == 200, changed.text
    assert (changed.json()["gender"], changed.json()["date_of_birth"]) == (
        "other",
        "1990-01-02",
    )
    cleared = client.patch(url, json={"gender": None, "date_of_birth": None}).json()
    assert (cleared["gender"], cleared["date_of_birth"]) == (None, None)
    # Audited like other customer fields: names only, never the values.
    entries = db_session.scalars(
        select(AuditLog.details).where(AuditLog.action == "customer_updated")
    ).all()
    assert [json.loads(d)["fields"] for d in entries] == [
        ["date_of_birth", "gender"],
        ["date_of_birth", "gender"],
    ]
    assert all("1990" not in d for d in entries)


def test_both_are_optional(client):
    customer = client.post(CUSTOMERS, json={"name": "No Birthday"}).json()["customer"]
    assert (customer["date_of_birth"], customer["gender"]) == (None, None)
    # A patch of other fields leaves them alone.
    body = client.patch(
        f"{CUSTOMERS}/{customer['id']}", json={"notes": "walk-in"}
    ).json()
    assert body["date_of_birth"] is None


@pytest.mark.parametrize(
    "field, value",
    [
        ("date_of_birth", "1899-12-31"),
        ("date_of_birth", "2999-01-01"),
        ("date_of_birth", "14/08/1991"),
        ("gender", "M"),
        ("gender", "unknown"),
    ],
)
def test_invalid_birth_dates_and_genders_are_refused(client, field, value):
    assert client.post(CUSTOMERS, json={"name": "X", field: value}).status_code == 422
    customer = client.post(CUSTOMERS, json={"name": "Valid One"}).json()["customer"]
    assert (
        client.patch(f"{CUSTOMERS}/{customer['id']}", json={field: value}).status_code
        == 422
    )


def test_tomorrow_is_in_the_future_and_1900_is_allowed(client):
    tomorrow = (date.today() + timedelta(days=2)).isoformat()
    assert (
        client.post(
            CUSTOMERS, json={"name": "A", "date_of_birth": tomorrow}
        ).status_code
        == 422
    )
    ok = client.post(CUSTOMERS, json={"name": "B", "date_of_birth": "1900-01-01"})
    assert ok.status_code == 201


def test_employees_set_them_too(employee_client):
    created = employee_client.post(
        CUSTOMERS, json={"name": "Desk Made", "gender": "male"}
    )
    assert created.status_code == 201
    assert created.json()["customer"]["gender"] == "male"


# ---------- 2. regular customers first ----------


@pytest.fixture
def visits(client, db_session, make_customer, make_service):
    """Four customers: Regular (3 jobs this year), Occasional (1 recent),
    Lapsed (1 job 400 days ago), Never (no jobs), Cancelled-only."""
    service = make_service()

    def jobs(customer, n, days_ago=0, status=None):
        for _ in range(n):
            job = client.post(
                f"{API}/jobs",
                json={
                    "customer_id": customer.id,
                    "service_id": service.id,
                    "title": "T",
                },
            ).json()
            values = {"created_at": func.now() - timedelta(days=days_ago)}
            if status:
                values["status"] = status
            db_session.execute(update(Job).where(Job.id == job["id"]).values(**values))
        db_session.flush()

    people = {
        name: make_customer(name=name)
        for name in (
            "Aaron Never",
            "Bina Lapsed",
            "Chetan Occasional",
            "Deepa Regular",
            "Esha Cancelled",
        )
    }
    jobs(people["Deepa Regular"], 3, days_ago=10)
    jobs(people["Chetan Occasional"], 1, days_ago=1)
    jobs(people["Bina Lapsed"], 1, days_ago=400)
    jobs(people["Esha Cancelled"], 2, days_ago=1, status="cancelled")
    return people


def names(c, **params):
    body = c.get(CUSTOMERS, params={"page_size": 100, **params}).json()
    return [i["name"] for i in body["items"]]


def test_regular_customers_come_first_by_default(client, visits):
    assert names(client) == [
        "Deepa Regular",  # 3 visits
        "Chetan Occasional",  # 1 visit
        "Bina Lapsed",  # 0 this year, but seen before
        "Aaron Never",  # never seen (cancelled jobs do not count)
        "Esha Cancelled",
    ]
    assert names(client, sort="regular") == names(client)
    items = {
        i["name"]: i
        for i in client.get(CUSTOMERS, params={"page_size": 100}).json()["items"]
    }
    assert items["Deepa Regular"]["visit_count"] == 3
    assert items["Bina Lapsed"]["visit_count"] == 0
    assert items["Bina Lapsed"]["last_visit_at"] is not None
    assert items["Esha Cancelled"]["visit_count"] == 0
    assert items["Esha Cancelled"]["last_visit_at"] is None
    assert items["Aaron Never"]["last_visit_at"] is None
    # The same numbers on the customer's own record.
    one = client.get(f"{CUSTOMERS}/{visits['Deepa Regular'].id}").json()
    assert one["visit_count"] == 3
    assert one["last_visit_at"] == items["Deepa Regular"]["last_visit_at"]


def test_other_orders(client, visits):
    alphabetical = sorted(p for p in visits)
    assert names(client, sort="name") == alphabetical
    # Newest customer first (made in the order of the fixture's list).
    assert names(client, sort="recent") == list(reversed(list(visits)))
    assert client.get(CUSTOMERS, params={"sort": "oldest"}).status_code == 422


def test_ties_fall_back_to_latest_visit_then_name(
    client, make_customer, make_service, db_session
):
    service = make_service()
    older, newer = make_customer(name="Zed Older"), make_customer(name="Yan Newer")
    for customer, days in ((older, 30), (newer, 2)):
        job = client.post(
            f"{API}/jobs",
            json={"customer_id": customer.id, "service_id": service.id, "title": "T"},
        ).json()
        db_session.execute(
            update(Job)
            .where(Job.id == job["id"])
            .values(created_at=func.now() - timedelta(days=days))
        )
    db_session.flush()
    assert names(client)[:2] == ["Yan Newer", "Zed Older"]


def test_search_and_paging_are_unchanged(client, visits):
    assert names(client, search="regular") == ["Deepa Regular"]
    page = client.get(CUSTOMERS, params={"page_size": 2, "page": 2}).json()
    assert (page["total"], page["total_pages"]) == (5, 3)
    assert [i["name"] for i in page["items"]] == ["Bina Lapsed", "Aaron Never"]
    assert names(client, search="12") == []  # under 4 digits: nothing


def test_employees_get_the_same_order(employee_client, visits):
    assert names(employee_client)[0] == "Deepa Regular"


def test_the_order_uses_one_query_for_the_page(client, visits, db_session):
    """The visit numbers come with the page (no query per customer)."""
    from sqlalchemy import event

    statements = []

    def count(*args):
        statements.append(args[2])

    engine = db_session.get_bind().engine
    event.listen(engine, "before_cursor_execute", count)
    try:
        client.get(CUSTOMERS, params={"page_size": 100})
    finally:
        event.remove(engine, "before_cursor_execute", count)
    selects = [s for s in statements if "FROM customers" in s and "jobs" in s]
    assert len(selects) == 1


# ---------- 3. document reads ----------


def test_aadhaar_read_fills_the_form(client, db_session, id_types):
    created = upload_read(client)
    assert created.status_code == 202, created.text
    body = created.json()
    assert body["status"] == "pending"
    pending = client.get(f"{READS}/{body['id']}").json()
    assert pending["status"] == "pending"
    assert pending["fields"] == {
        "name": None,
        "address": None,
        "date_of_birth": None,
        "gender": None,
    }

    assert run_read(db_session, body["id"]) == {
        "document_read_id": body["id"],
        "fields": 5,
    }
    done = client.get(f"{READS}/{body['id']}").json()
    assert done == {
        "id": body["id"],
        "document_type": "aadhaar",
        "document_type_id": id_types["aadhaar"].id,
        "status": "done",
        "fields": {
            "name": {"value": "Asha Testcase", "confidence": 0.79},
            "address": {"value": "12 Test Lane, Testpur", "confidence": 0.79},
            "date_of_birth": {"value": "1991-08-14", "confidence": 0.99},
            "gender": {"value": "female", "confidence": 0.99},
        },
    }
    read = db_session.get(DocumentRead, body["id"])
    assert read.document_type_id == id_types["aadhaar"].id
    assert FAKE_AADHAAR.encode() not in read.extraction_sealed  # encrypted
    assert "document_read_uploaded" in actions(db_session, "document_read")
    assert "document_read_viewed" in actions(db_session, "document_read")
    # Nothing read goes into the audit log.
    trail = json.dumps(db_session.scalars(select(AuditLog.details)).all())
    assert "Asha" not in trail and "2345" not in trail


def test_pan_read_gives_name_and_date_of_birth(client, db_session, id_types):
    read_id = read_done(client, db_session, PAN_SCAN, "pan")
    body = client.get(f"{READS}/{read_id}").json()
    assert body["document_type"] == "pan"
    assert body["fields"] == {
        "name": {"value": "ASHA TESTCASE", "confidence": 0.7},
        "address": None,
        "date_of_birth": {"value": "1991-08-14", "confidence": 0.85},
        "gender": None,
    }
    read = db_session.get(DocumentRead, read_id)
    assert read.document_type_id == id_types["pan"].id
    assert [s["key"] for s in read.field_specs] == [
        "pan_number",
        "name",
        "date_of_birth",
    ]


def test_only_the_uploader_or_an_admin_sees_a_read(
    client, employee_client, make_client, make_user, db_session, id_types
):
    read_id = read_done(employee_client, db_session)
    assert employee_client.get(f"{READS}/{read_id}").status_code == 200
    assert client.get(f"{READS}/{read_id}").status_code == 200  # admin
    other = make_client(make_user("employee"))
    assert other.get(f"{READS}/{read_id}").status_code == 404
    assert other.get(f"{READS}/999999").status_code == 404
    assert "document_read_access_denied" in actions(db_session, "document_read")


def test_reads_need_sign_in_and_a_known_type(anon_client, client, id_types):
    assert upload_read(anon_client).status_code == 401
    assert anon_client.get(f"{READS}/1").status_code == 401
    assert upload_read(client, kind="passport").status_code == 422


def test_reads_use_the_document_upload_checks(client, id_types):
    bad = client.post(
        READS,
        files={"file": ("card.png", b"not an image", "image/png")},
        data={"document_type": "aadhaar"},
    )
    assert bad.status_code == 422
    empty = client.post(
        READS,
        files={"file": ("card.png", b"", "image/png")},
        data={"document_type": "aadhaar"},
    )
    assert empty.status_code == 422


def test_a_card_needs_its_document_type_in_the_catalogue(client, db_session):
    response = upload_read(client)
    assert response.status_code == 422
    assert "Aadhaar" in response.json()["detail"]
    assert db_session.scalar(select(func.count()).select_from(DocumentRead)) == 0


def test_without_ocr_the_read_fails_but_the_file_can_still_be_used(
    client, db_session, id_types, monkeypatch
):
    monkeypatch.delenv("OCR_PROVIDER")
    created = upload_read(client).json()
    assert created["status"] == "failed"
    assert client.get(f"{READS}/{created['id']}").json()["fields"]["name"] is None
    customer = client.post(
        CUSTOMERS, json={"name": "Typed By Hand", "document_read_id": created["id"]}
    )
    assert customer.status_code == 201, customer.text
    document = db_session.scalar(
        select(Document).where(
            Document.customer_id == customer.json()["customer"]["id"]
        )
    )
    assert document.status == "uploaded"  # no OCR to wait for


def test_unreadable_cards_fail_for_good(client, db_session, id_types):
    created = upload_read(client, scan(error="unsupported")).json()
    with pytest.raises(PermanentTaskError):
        run_read(db_session, created["id"])
    read = db_session.get(DocumentRead, created["id"])
    task = db_session.get(BackgroundTask, read.task_id)
    document_read_handler.on_read_failed(
        db_session,
        TaskInfo(id=task.id, task_type=task.task_type, payload=task.payload, attempt=3),
        "The OCR service could not read this file.",
    )
    assert client.get(f"{READS}/{created['id']}").json()["status"] == "failed"


def test_creating_the_customer_attaches_the_card_without_reading_it_again(
    client, db_session, id_types
):
    read_id = read_done(client, db_session)
    response = client.post(
        CUSTOMERS,
        json={
            # What the employee typed after checking: saved as typed.
            "name": "Asha Testcase Corrected",
            "date_of_birth": "1991-08-14",
            "gender": "female",
            "document_read_id": read_id,
        },
    )
    assert response.status_code == 201, response.text
    customer = response.json()["customer"]
    assert customer["name"] == "Asha Testcase Corrected"
    stored = db_session.get(Customer, customer["id"])
    assert stored.address is None  # nothing copied from the reading

    [document] = db_session.scalars(
        select(Document).where(Document.customer_id == customer["id"])
    ).all()
    assert document.document_type_id == id_types["aadhaar"].id
    assert document.status == "needs_review"  # the normal check follows
    read = db_session.get(DocumentRead, read_id)
    assert document.storage_key == read.storage_key
    assert (read.consumed_at is not None, read.customer_id, read.document_id) == (
        True,
        customer["id"],
        document.id,
    )
    # The OCR result came with it: no document OCR task was queued.
    result = db_session.scalar(
        select(OcrResult).where(OcrResult.document_id == document.id)
    )
    assert result.status == "completed"
    assert (
        db_session.scalar(
            select(func.count())
            .select_from(BackgroundTask)
            .where(BackgroundTask.task_type == "document_ocr")
        )
        == 0
    )
    ocr = client.get(f"{API}/documents/{document.id}/ocr").json()
    values = {f["key"]: f["value"] for f in ocr["fields"]}
    assert values["aadhaar_number"] == FAKE_AADHAAR
    assert values["gender"] == "female"
    assert ocr["ocr_status"] == "completed"
    # The file is the same one that was uploaded.
    download = client.get(f"{API}/documents/{document.id}/download")
    assert download.content == AADHAAR_SCAN
    assert {"document_read_attached"} <= set(actions(db_session, "document_read"))
    assert "document_uploaded" in actions(db_session, "document")


def test_a_read_is_used_once(client, db_session, id_types):
    read_id = read_done(client, db_session)
    first = client.post(CUSTOMERS, json={"name": "First", "document_read_id": read_id})
    assert first.status_code == 201
    again = client.post(CUSTOMERS, json={"name": "Second", "document_read_id": read_id})
    assert again.status_code == 409
    assert "already used" in again.json()["detail"]
    assert (
        db_session.scalar(
            select(func.count()).select_from(Customer).where(Customer.name == "Second")
        )
        == 0
    )


def test_another_persons_read_cannot_be_used(
    client, employee_client, make_client, make_user, db_session, id_types
):
    read_id = read_done(client, db_session)  # the admin's
    response = employee_client.post(
        CUSTOMERS, json={"name": "Not Mine", "document_read_id": read_id}
    )
    assert response.status_code == 404
    assert db_session.get(DocumentRead, read_id).consumed_at is None
    assert (
        employee_client.post(
            CUSTOMERS, json={"name": "Nope", "document_read_id": 999999}
        ).status_code
        == 404
    )
    # The employee's own read works for them.
    own = read_done(employee_client, db_session)
    created = employee_client.post(
        CUSTOMERS, json={"name": "Mine", "document_read_id": own}
    )
    assert created.status_code == 201


def test_a_refused_duplicate_does_not_use_the_read(
    client, db_session, id_types, make_customer
):
    make_customer(name="Asha Testcase", phone="9876500001")
    read_id = read_done(client, db_session)
    refused = client.post(
        CUSTOMERS, json={"name": "Asha Testcase", "document_read_id": read_id}
    )
    assert refused.status_code == 409
    assert db_session.get(DocumentRead, read_id).consumed_at is None


def test_a_read_still_pending_is_read_by_the_normal_document_ocr(
    client, db_session, id_types
):
    read_id = upload_read(client).json()["id"]
    customer = client.post(
        CUSTOMERS, json={"name": "In A Hurry", "document_read_id": read_id}
    ).json()["customer"]
    document = db_session.scalar(
        select(Document).where(Document.customer_id == customer["id"])
    )
    assert document.status == "processing"
    assert (
        db_session.scalar(
            select(func.count())
            .select_from(BackgroundTask)
            .where(BackgroundTask.task_type == "document_ocr")
        )
        == 1
    )
    # The read's own task then does nothing.
    assert run_read(db_session, read_id) == {"skipped": "not pending"}


def test_unused_reads_and_their_files_go_after_a_day(client, db_session, id_types):
    from app.core.storage import get_storage

    unused = read_done(client, db_session)
    used = read_done(client, db_session)
    fresh = read_done(client, db_session)
    client.post(CUSTOMERS, json={"name": "Kept File", "document_read_id": used})
    unused_key = db_session.get(DocumentRead, unused).storage_key
    used_key = db_session.get(DocumentRead, used).storage_key
    db_session.execute(
        update(DocumentRead)
        .where(DocumentRead.id.in_([unused, used]))
        .values(created_at=func.now() - timedelta(hours=25))
    )
    db_session.flush()
    db_session.expire_all()
    # Past its day: gone for its owner too, even before the clean-up.
    assert client.get(f"{READS}/{unused}").status_code == 404
    assert (
        client.post(
            CUSTOMERS, json={"name": "Late", "document_read_id": unused}
        ).status_code
        == 404
    )

    assert document_read_service.delete_expired(db_session) == 2
    db_session.flush()
    remaining = db_session.scalars(select(DocumentRead.id)).all()
    assert remaining == [fresh]
    storage = get_storage()
    assert not storage.exists(unused_key)
    assert storage.exists(used_key)  # now the customer's document
    assert "document_reads_expired" in actions(db_session)
    assert document_read_service.delete_expired(db_session) == 0


def test_a_read_whose_task_failed_is_marked_failed(client, db_session, id_types):
    read_id = upload_read(client).json()["id"]
    read = db_session.get(DocumentRead, read_id)
    db_session.get(BackgroundTask, read.task_id).status = "failed"
    db_session.flush()
    assert document_read_service.recover_stuck(db_session) == 1
    db_session.flush()
    assert client.get(f"{READS}/{read_id}").json()["status"] == "failed"


def test_finding_the_catalogue_type(db_session, id_types):
    assert (
        document_read_service.document_type_for(db_session, DocumentReadType.PAN).id
        == id_types["pan"].id
    )
    id_types["pan"].is_active = False
    db_session.flush()
    with pytest.raises(Exception, match="PAN"):
        document_read_service.document_type_for(db_session, DocumentReadType.PAN)


# ---------- gender in the Aadhaar reader ----------


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("M", "male"),
        ("F", "female"),
        ("T", "other"),
        ("Female", "female"),
        ("पुरुष / MALE", "male"),
        ("Transgender", "other"),
        ("", None),
        ("X", None),
    ],
)
def test_normalize_gender(raw, expected):
    assert ocr_fields.normalize_gender(raw) == expected


def test_aadhaar_reader_takes_gender_from_the_qr_or_the_text():
    from types import SimpleNamespace

    lines = [
        Line("Asha Testcase", 0.95),
        Line("DOB: 14/08/1991", 0.95),
        Line("FEMALE", 0.97),
    ]
    specs = [("gender", "Gender")]
    # From the printed word: no check behind it, so always flagged.
    assert ocr_fields.read_aadhaar(lines, specs, None) == {"gender": ("female", 0.79)}
    qr = SimpleNamespace(
        name=None, date_of_birth=None, address=None, gender="F", aadhaar_last4=None
    )
    assert ocr_fields.read_aadhaar(lines, specs, qr)["gender"] == (
        "female",
        ocr_fields.QR_CONFIDENCE,
    )
    assert ocr_fields.read_aadhaar([Line("Asha", 0.9)], specs, None) == {
        "gender": (None, None)
    }


# ---------- 4. birthdays ----------


def born(make_customer, db_session, name, dob, phone="9876500001"):
    customer = make_customer(name=name, phone=phone)
    customer.date_of_birth = dob
    db_session.flush()
    return customer


def birthdays(c, on=None):
    response = c.get(f"{CUSTOMERS}/birthdays", params={"on": on} if on else {})
    assert response.status_code == 200, response.text
    return response.json()


def test_birthdays_on_a_date(client, make_customer, db_session):
    asha = born(make_customer, db_session, "Asha Testcase", date(1991, 8, 14))
    born(make_customer, db_session, "Other Day", date(1991, 8, 15))
    born(
        make_customer,
        db_session,
        "Landline Lal",
        date(1980, 8, 14),
        phone="080 2345 6789",
    )
    make_customer(name="No Birthday")

    body = birthdays(client, "2026-08-14")
    assert body["on"] == "2026-08-14"
    assert [i["name"] for i in body["items"]] == ["Asha Testcase", "Landline Lal"]
    first, landline = body["items"]
    assert first == {
        "id": asha.id,
        "name": "Asha Testcase",
        "phone": "9876500001",
        "date_of_birth": "1991-08-14",
        "age": 35,
        "whatsapp_url": "https://wa.me/919876500001?text="
        + quote(
            "Happy birthday, Asha Testcase! Best wishes from Common Service Centre.",
            safe="",
        ),
    }
    assert landline["whatsapp_url"] is None  # no valid Indian mobile
    assert landline["age"] == 46


def test_29_february_birthdays(client, make_customer, db_session):
    born(make_customer, db_session, "Leap Day", date(2000, 2, 29))
    born(make_customer, db_session, "Feb Twenty Eight", date(1999, 2, 28))
    # Not a leap year: shown on the 28th, with the 28th's own birthdays.
    assert [i["name"] for i in birthdays(client, "2027-02-28")["items"]] == [
        "Feb Twenty Eight",
        "Leap Day",
    ]
    assert birthdays(client, "2027-03-01")["items"] == []
    # A leap year: on the 29th only.
    assert [i["name"] for i in birthdays(client, "2028-02-28")["items"]] == [
        "Feb Twenty Eight"
    ]
    [leap] = birthdays(client, "2028-02-29")["items"]
    assert (leap["name"], leap["age"]) == ("Leap Day", 28)


def test_no_birthday_before_the_first(client, make_customer, db_session):
    today = business_today(db_session)
    born(make_customer, db_session, "Born Today", today)
    assert birthdays(client)["items"] == []
    assert birthdays(client)["on"] == today.isoformat()


def test_birthdays_default_to_today_and_are_for_staff(
    employee_client, anon_client, make_customer, db_session
):
    today = business_today(db_session)
    try:
        dob = today.replace(year=1990)
    except ValueError:  # 29 Feb
        dob = date(1992, 2, 29)
    born(make_customer, db_session, "Today Person", dob)
    assert [i["name"] for i in birthdays(employee_client)["items"]] == ["Today Person"]
    assert anon_client.get(f"{CUSTOMERS}/birthdays").status_code == 401
    assert (
        employee_client.get(
            f"{CUSTOMERS}/birthdays", params={"on": "2026-02-30"}
        ).status_code
        == 422
    )


def test_greeting_default_and_admin_edit(
    client, employee_client, make_customer, db_session, admin_user
):
    url = f"{API}/settings/birthday-greeting"
    default = employee_client.get(url).json()
    assert default == {
        "template": "Happy birthday, {name}! Best wishes from Common Service Centre.",
        "is_default": True,
        "updated_at": None,
        "updated_by": None,
    }
    text = "Many happy returns, {name}! {Team} Test Centre & Co."
    assert employee_client.put(url, json={"template": text}).status_code == 403
    saved = client.put(url, json={"template": f"  {text}  "})
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert (body["template"], body["is_default"]) == (text, False)
    assert body["updated_by"] == {"id": admin_user.id, "name": admin_user.name}
    assert employee_client.get(url).json()["template"] == text
    entry = db_session.scalar(
        select(AuditLog).where(AuditLog.action == "setting_updated")
    )
    assert json.loads(entry.details) == {
        "key": "birthday_greeting",
        "length": len(text),
    }

    born(make_customer, db_session, "Ravi Testcase", date(1990, 5, 6))
    [item] = birthdays(client, "2026-05-06")["items"]
    assert item["whatsapp_url"] == "https://wa.me/919876500001?text=" + quote(
        "Many happy returns, Ravi Testcase! {Team} Test Centre & Co.", safe=""
    )


@pytest.mark.parametrize(
    "template",
    ["Happy birthday!", "", "   ", "{name}" + "x" * 500, "{Name} hello"],
)
def test_greeting_validation(client, template):
    response = client.put(
        f"{API}/settings/birthday-greeting", json={"template": template}
    )
    assert response.status_code == 422


def test_greeting_needs_sign_in(anon_client):
    assert anon_client.get(f"{API}/settings/birthday-greeting").status_code == 401


def test_daily_birthday_notification(
    db_session, make_customer, make_user, admin_user, employee_user
):
    today = business_today(db_session)
    inactive = make_user("employee", is_active=False)
    for n in range(2):
        try:
            dob = today.replace(year=1980 + n)
        except ValueError:
            dob = date(1980 + 4 * n, 2, 29)
        born(make_customer, db_session, f"Birthday {n}", dob)

    created = birthday_service.run_daily(db_session)
    db_session.flush()
    notes = db_session.scalars(
        select(Notification).where(Notification.kind == "birthdays")
    ).all()
    users = {n.user_id for n in notes}
    assert {admin_user.id, employee_user.id} <= users
    assert inactive.id not in users
    assert created == len(notes)
    assert {n.body for n in notes} == {"2 customers have a birthday today"}
    assert {n.event_key for n in notes} == {f"birthdays:{today.isoformat()}"}
    # Once a day.
    assert birthday_service.run_daily(db_session) == 0


def test_no_notification_without_birthdays(db_session, admin_user):
    assert birthday_service.run_daily(db_session) == 0
    assert (
        db_session.scalar(
            select(func.count())
            .select_from(Notification)
            .where(Notification.kind == "birthdays")
        )
        == 0
    )


def test_notifications_are_listed(client, db_session, make_customer, admin_user):
    today = business_today(db_session)
    try:
        dob = today.replace(year=1975)
    except ValueError:
        dob = date(1976, 2, 29)
    born(make_customer, db_session, "One Birthday", dob)
    birthday_service.run_daily(db_session)
    db_session.flush()
    items = client.get(f"{API}/notifications").json()["items"]
    [note] = [i for i in items if i["kind"] == "birthdays"]
    assert note["body"] == "1 customer has a birthday today"


# ---------- 6. payments list fields ----------


def test_payment_and_receipt_lists_carry_service_and_balance(
    client, make_customer, make_service
):
    customer = make_customer(name="Pay Testcase")
    service = make_service(name="Income Certificate")
    job = client.post(
        f"{API}/jobs",
        json={"customer_id": customer.id, "service_id": service.id, "title": "T"},
    ).json()
    paid = client.post(
        f"{API}/jobs/{job['id']}/payments",
        json={"amount": "40.00", "method": "cash"},
        headers={"Idempotency-Key": "test-key-0001"},
    )
    assert paid.status_code == 201, paid.text
    assert paid.json()["balance_after"] == "60.00"
    listed = client.get(f"{API}/jobs/{job['id']}/payments").json()["items"]
    assert listed[0]["balance_after"] == "60.00"
    [receipt] = client.get(f"{API}/receipts").json()["items"]
    assert (receipt["service_name"], receipt["balance_after"]) == (
        "Income Certificate",
        "60.00",
    )


# ---------- review follow-ups ----------


def test_attached_reads_end_like_a_normal_upload(client, db_session, id_types):
    """Review N-4: a type that needs no check is not read on a normal
    upload, so an attached read of it stays 'uploaded' with no result."""
    id_types["aadhaar"].needs_verification = False
    db_session.flush()
    read_id = read_done(client, db_session)
    customer = client.post(
        CUSTOMERS, json={"name": "No Check", "document_read_id": read_id}
    ).json()["customer"]
    document = db_session.scalar(
        select(Document).where(Document.customer_id == customer["id"])
    )
    assert document.status == "uploaded"
    assert (
        db_session.scalar(select(OcrResult).where(OcrResult.document_id == document.id))
        is None
    )
    assert (
        db_session.scalar(
            select(func.count())
            .select_from(BackgroundTask)
            .where(BackgroundTask.task_type == "document_ocr")
        )
        == 0
    )


def test_attached_result_names_no_task(client, db_session, id_types):
    """Review S-1: the read's task is not copied onto the document's result."""
    read_id = read_done(client, db_session)
    customer = client.post(
        CUSTOMERS, json={"name": "Task Free", "document_read_id": read_id}
    ).json()["customer"]
    result = db_session.scalar(
        select(OcrResult)
        .join(Document, Document.id == OcrResult.document_id)
        .where(Document.customer_id == customer["id"])
    )
    assert result.task_id is None


def test_a_day_without_birthdays_is_not_claimed(db_session, make_customer, admin_user):
    """Review N-7: nothing to announce does not use up the day."""
    assert birthday_service.run_daily(db_session) == 0
    today = business_today(db_session)
    try:
        dob = today.replace(year=1985)
    except ValueError:
        dob = date(1984, 2, 29)
    born(make_customer, db_session, "Added Later", dob)
    assert birthday_service.run_daily(db_session) >= 1
    assert birthday_service.run_daily(db_session) == 0


MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "c7d8e9f0a1b2_customers_phase2.py"
)


def test_migration_downgrades_with_attached_reads_and_upgrades_again(
    client, db_session, id_types
):
    """Review S-1: downgrade works even when a result names a read's task
    (as results attached before the fix did)."""
    spec = importlib.util.spec_from_file_location("customers_phase2", MIGRATION)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    read_id = read_done(client, db_session)
    customer = client.post(
        CUSTOMERS, json={"name": "Before Downgrade", "document_read_id": read_id}
    ).json()["customer"]
    task_id = db_session.get(DocumentRead, read_id).task_id
    db_session.execute(
        update(OcrResult)
        .where(
            OcrResult.document_id.in_(
                select(Document.id).where(Document.customer_id == customer["id"])
            )
        )
        .values(task_id=task_id)
    )
    db_session.flush()
    connection = db_session.connection()
    # The newest migration goes down first and takes its own tasks with it.
    connection.execute(
        text("DELETE FROM background_tasks WHERE task_type = 'customer_photo'")
    )
    # Inside this test's transaction (rolled back afterwards).
    with Operations.context(MigrationContext.configure(connection)):
        migration.downgrade()
    assert (
        connection.execute(text("SELECT to_regclass('document_reads')")).scalar()
        is None
    )
    assert (
        connection.execute(
            text("SELECT count(*) FROM background_tasks WHERE id = :t"), {"t": task_id}
        ).scalar()
        == 0
    )
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()
    assert connection.execute(text("SELECT to_regclass('document_reads')")).scalar()
