"""Owner rule (6 Dec 2026): a cancelled job is read-only for everyone,
admins included. Reads, previews, downloads, receipts and reprints still
work, and an admin can still void a payment recorded before the cancel.
Completed jobs keep their rule (admins may correct them).

Shared documents: a document-level change is refused only when every job
using the document is cancelled; an action addressed to a cancelled job is
always refused."""

import itertools
import json

import pytest
from sqlalchemy import select

from app.models import (
    BackgroundTask,
    Document,
    DocumentType,
    Job,
    JobFee,
    Service,
    ServiceCategory,
    ServiceDocumentRequirement,
)
from app.workers import ocr_handler
from app.workers.registry import TaskInfo

API = "/api/v1"
CANCELLED = "This job is cancelled, so it cannot be changed."
PNG = b"\x89PNG\r\n\x1a\n" + b"fake-image-bytes"
_keys = itertools.count(1)


def ocr_scan() -> bytes:
    """A fake image whose 'OCR' result is embedded for the fake provider."""
    script = {
        "raw_text": "GOVERNMENT OF INDIA ...",
        "fields": {"name": ["Test Person", 0.97]},
    }
    return PNG + b"FAKEOCR:" + json.dumps(script).encode()


# ---------- fixtures and helpers ----------


@pytest.fixture
def catalogue(db_session):
    category = ServiceCategory(name="Identity", code="IDENTITY")
    db_session.add(category)
    db_session.flush()
    service = Service(
        category_id=category.id, name="PAN Card", code="PAN", fee_type="variable"
    )
    aadhaar = DocumentType(
        code="AADHAAR",
        name="Aadhaar card",
        sensitivity="sensitive",
        ocr_fields=[{"key": "name", "label": "Name", "sensitive": False}],
    )
    photo = DocumentType(code="PHOTO", name="Photo")  # no OCR
    db_session.add_all([service, aadhaar, photo])
    db_session.flush()
    for doc_type in (aadhaar, photo):
        db_session.add(
            ServiceDocumentRequirement(
                service_id=service.id,
                document_type_id=doc_type.id,
                allow_multiple=True,
                sort_order=doc_type.id,
            )
        )
    db_session.flush()
    return {"service": service}


@pytest.fixture
def customer(make_customer):
    return make_customer(name="Test Person", phone="9000000011")


@pytest.fixture
def make_job(client, customer, catalogue, employee_user):
    """An open job with a 100.00 fee, the employee assigned to it."""

    def _make(title="PAN"):
        job = client.post(
            f"{API}/jobs",
            json={
                "customer_id": customer.id,
                "service_id": catalogue["service"].id,
                "title": title,
            },
        )
        assert job.status_code == 201, job.text
        job = job.json()
        assigned = client.post(
            f"{API}/jobs/{job['id']}/assignments", json={"user_id": employee_user.id}
        )
        assert assigned.status_code == 201, assigned.text
        assert add_fee(client, job["id"]).status_code == 201
        return job

    return _make


@pytest.fixture
def job(make_job):
    return make_job()


@pytest.fixture
def who(request, client, employee_client):
    """Run a test once as the admin and once as the assigned employee."""
    return {"admin": client, "employee": employee_client}[request.param]


BOTH = pytest.mark.parametrize("who", ["admin", "employee"], indirect=True)


def cancel(client, job_id):
    response = client.post(
        f"{API}/jobs/{job_id}/cancel", json={"reason": "Customer withdrew"}
    )
    assert response.status_code == 200, response.text


def refused(response):
    assert response.status_code == 422, response.text
    assert response.json() == {"detail": CANCELLED}


def add_fee(client, job_id, amount="100"):
    return client.post(
        f"{API}/jobs/{job_id}/fees",
        json={"fee_type": "service", "description": "Service", "amount": amount},
    )


def pay(client, job_id, amount="40.00"):
    return client.post(
        f"{API}/jobs/{job_id}/payments",
        json={"amount": amount, "method": "cash"},
        headers={"Idempotency-Key": f"cancelled-jobs-{next(_keys):06d}"},
    )


def item_id(client, job_id, code):
    items = client.get(f"{API}/jobs/{job_id}/checklist").json()["items"]
    return next(i["id"] for i in items if i["document_type_code"] == code)


def upload(client, job, code="PHOTO", data=PNG):
    return client.post(
        f"{API}/customers/{job['customer']['id']}/documents",
        files={"file": ("scan.png", data, "image/png")},
        data={
            "job_id": str(job["id"]),
            "checklist_item_id": str(item_id(client, job["id"], code)),
        },
    )


def uploaded(client, job, code="PHOTO", data=PNG):
    response = upload(client, job, code, data)
    assert response.status_code == 201, response.text
    return response.json()


def verified_photo(client, job):
    doc = uploaded(client, job)
    assert client.post(f"{API}/documents/{doc['id']}/verify").status_code == 200
    return doc


def link(client, job_id, document_id, code="PHOTO"):
    return client.post(
        f"{API}/jobs/{job_id}/checklist/{item_id(client, job_id, code)}/documents",
        json={"document_id": document_id},
    )


def new_version(client, document_id):
    return client.post(
        f"{API}/documents/{document_id}/versions",
        files={"file": ("new.png", PNG + b"v2", "image/png")},
        data={"change_reason": "Clearer scan"},
    )


def run_ocr(db_session, document_id):
    task = db_session.scalar(
        select(BackgroundTask).where(
            BackgroundTask.idempotency_key
            == ocr_handler.idempotency_key(document_id, 1)
        )
    )
    info = TaskInfo(
        id=task.id, task_type=task.task_type, payload=task.payload, attempt=1
    )
    ocr_handler.run_document_ocr(db_session, info)
    db_session.flush()


# ---------- job details, status and assignments ----------


@BOTH
def test_job_details_cannot_be_edited(who, client, job):
    cancel(client, job["id"])
    for change in (
        {"title": "Late"},
        {"description": "Notes added later"},
        {"due_date": "2027-01-15"},
        {"vehicle_id": None},
    ):
        refused(who.patch(f"{API}/jobs/{job['id']}", json=change))
    after = client.get(f"{API}/jobs/{job['id']}").json()
    assert (after["title"], after["description"], after["due_date"]) == (
        job["title"],
        job["description"],
        job["due_date"],
    )


@BOTH
def test_status_cannot_change(who, client, job):
    cancel(client, job["id"])
    for status in ("in_progress", "submitted", "completed", "pending"):
        response = who.post(f"{API}/jobs/{job['id']}/status", json={"status": status})
        assert response.status_code == 422
        assert response.json() == {"detail": "A cancelled job cannot change status."}
    assert client.get(f"{API}/jobs/{job['id']}").json()["status"] == "cancelled"


def test_assignments_and_cancel_cannot_change(
    client, employee_client, employee_user, make_user, job
):
    cancel(client, job["id"])
    other = make_user()
    assigned = client.post(
        f"{API}/jobs/{job['id']}/assignments", json={"user_id": other.id}
    )
    assert assigned.status_code == 422
    assert assigned.json() == {"detail": "Cannot assign people to a cancelled job."}
    removed = client.delete(f"{API}/jobs/{job['id']}/assignments/{employee_user.id}")
    assert removed.status_code == 422
    assert removed.json() == {"detail": "Cannot remove people from a cancelled job."}
    again = client.post(f"{API}/jobs/{job['id']}/cancel", json={"reason": "Again"})
    assert again.status_code == 422
    # Employees are refused by the admin-only routes.
    assert (
        employee_client.post(
            f"{API}/jobs/{job['id']}/assignments", json={"user_id": other.id}
        ).status_code
        == 403
    )


# ---------- fees ----------


@BOTH
def test_fees_cannot_be_added(who, client, job, db_session):
    cancel(client, job["id"])
    refused(add_fee(who, job["id"], "25"))
    fees = db_session.scalars(select(JobFee).where(JobFee.job_id == job["id"])).all()
    assert len(fees) == 1


def test_fees_cannot_be_edited_or_removed(client, employee_client, job, db_session):
    fee_id = client.get(f"{API}/jobs/{job['id']}/fees").json()["items"][0]["id"]
    cancel(client, job["id"])
    url = f"{API}/jobs/{job['id']}/fees/{fee_id}"

    refused(client.patch(url, json={"amount": "1"}))
    refused(client.delete(url))
    # Employees never edit or remove fees (admin-only routes).
    assert employee_client.patch(url, json={"amount": "1"}).status_code == 403
    assert employee_client.delete(url).status_code == 403
    fee = db_session.get(JobFee, fee_id)
    db_session.refresh(fee)
    assert (str(fee.amount), fee.deleted_at) == ("100.00", None)


# ---------- payments ----------


@BOTH
def test_payments_cannot_be_recorded(who, client, job):
    cancel(client, job["id"])
    response = pay(who, job["id"])
    assert response.status_code == 422
    assert response.json() == {
        "detail": "Payments cannot be recorded for a cancelled job."
    }


# ---------- documents addressed to the cancelled job ----------


@BOTH
def test_documents_cannot_be_uploaded_to_it(who, client, job, db_session):
    cancel(client, job["id"])
    refused(upload(who, job))
    # Not even without a checklist item.
    response = who.post(
        f"{API}/customers/{job['customer']['id']}/documents",
        files={"file": ("scan.png", PNG, "image/png")},
        data={"job_id": str(job["id"])},
    )
    refused(response)
    assert db_session.scalars(select(Document)).all() == []


@BOTH
def test_documents_cannot_be_linked_to_its_checklist(who, client, make_job, db_session):
    active, cancelled = make_job("Active"), make_job("Cancelled")
    doc = verified_photo(client, active)
    cancel(client, cancelled["id"])

    refused(link(who, cancelled["id"], doc["id"]))
    checklist = client.get(f"{API}/jobs/{cancelled['id']}/checklist").json()
    assert all(i["documents"] == [] for i in checklist["items"])


# ---------- documents used only by cancelled jobs ----------


@BOTH
def test_document_changes_are_refused(who, client, job, db_session):
    pending = uploaded(client, job)
    done = verified_photo(client, job)
    cancel(client, job["id"])

    refused(new_version(who, pending["id"]))
    refused(who.post(f"{API}/documents/{pending['id']}/verify"))
    refused(
        who.post(f"{API}/documents/{pending['id']}/reject", json={"reason": "Blurry"})
    )
    refused(who.post(f"{API}/documents/{done['id']}/reject", json={"reason": "Old"}))
    refused(who.post(f"{API}/documents/{pending['id']}/ocr/retry"))
    refused(
        who.post(f"{API}/documents/{pending['id']}/vehicle-intake/resolve", json={})
    )
    for doc_id, status in ((pending["id"], "uploaded"), (done["id"], "verified")):
        stored = db_session.get(Document, doc_id)
        db_session.refresh(stored)
        assert (stored.status, stored.current_version) == (status, 1)


def test_admin_cannot_archive_it(client, job, db_session):
    doc = uploaded(client, job)
    cancel(client, job["id"])
    refused(client.post(f"{API}/documents/{doc['id']}/archive", json={"reason": "x"}))
    assert db_session.get(Document, doc["id"]).archived_at is None


@BOTH
def test_ocr_review_is_refused_and_nothing_is_applied(
    who, client, job, customer, db_session
):
    doc = uploaded(client, job, "AADHAAR", ocr_scan())
    run_ocr(db_session, doc["id"])
    cancel(client, job["id"])

    response = who.post(
        f"{API}/documents/{doc['id']}/ocr/review",
        json={
            "fields": {"name": "Changed Name"},
            "decision": "verify",
            "apply_to_customer": [{"customer_field": "name", "ocr_field": "name"}],
        },
    )
    refused(response)
    db_session.refresh(customer)
    assert customer.name == "Test Person"
    assert db_session.get(Document, doc["id"]).status == "needs_review"


# ---------- still allowed ----------


@BOTH
def test_reads_previews_and_downloads_still_work(who, client, job):
    doc = uploaded(client, job)
    paid = pay(client, job["id"])
    assert paid.status_code == 201, paid.text
    receipt_id = paid.json()["receipt"]["id"]
    cancel(client, job["id"])

    for url in (
        f"/jobs/{job['id']}",
        f"/jobs/{job['id']}/fees",
        f"/jobs/{job['id']}/checklist",
        f"/jobs/{job['id']}/assignments",
        f"/jobs/{job['id']}/status-history",
        f"/jobs/{job['id']}/payments",
        f"/customers/{job['customer']['id']}/documents",
        f"/documents/{doc['id']}",
        f"/receipts/{receipt_id}",
    ):
        assert who.get(f"{API}{url}").status_code == 200, url
    preview = who.get(f"{API}/documents/{doc['id']}/preview")
    download = who.get(f"{API}/documents/{doc['id']}/download")
    assert (preview.status_code, preview.content) == (200, PNG)
    assert (download.status_code, download.content) == (200, PNG)
    found = who.get(f"{API}/receipts", params={"job_id": job["id"]}).json()
    assert [r["id"] for r in found["items"]] == [receipt_id]


@BOTH
def test_receipt_reprint_still_works(who, client, job):
    paid = pay(client, job["id"])
    receipt_id = paid.json()["receipt"]["id"]
    cancel(client, job["id"])
    for _ in range(2):
        printed = who.post(f"{API}/receipts/{receipt_id}/print")
        assert printed.status_code == 200, printed.text
        assert printed.content.startswith(b"%PDF")
    assert client.get(f"{API}/receipts/{receipt_id}").json()["print_count"] == 2


def test_admin_can_void_a_payment_recorded_before_the_cancel(
    client, employee_client, job
):
    paid = pay(client, job["id"]).json()
    cancel(client, job["id"])

    url = f"{API}/payments/{paid['id']}/void"
    assert employee_client.post(url, json={"reason": "Refunded"}).status_code == 403
    voided = client.post(url, json={"reason": "Refunded"})
    assert voided.status_code == 200, voided.text
    assert voided.json()["status"] == "voided"
    receipt = client.get(f"{API}/receipts/{paid['receipt']['id']}").json()
    assert receipt["status"] == "cancelled"


# ---------- shared documents ----------


def test_shared_document_changes_through_an_active_job(client, make_job, db_session):
    """A document also used by an active job can still be changed (admin);
    actions addressed to the cancelled job stay refused."""
    active, cancelled = make_job("Active"), make_job("Cancelled")
    shared = verified_photo(client, active)
    assert link(client, cancelled["id"], shared["id"]).status_code == 201
    cancel(client, cancelled["id"])

    # Document-level changes: allowed, an active job uses it.
    assert new_version(client, shared["id"]).status_code == 201
    assert client.post(f"{API}/documents/{shared['id']}/verify").status_code == 200
    flagged = client.post(
        f"{API}/documents/{shared['id']}/reject", json={"reason": "Wrong person"}
    )
    assert flagged.status_code == 200, flagged.text
    assert flagged.json()["reusable"] is False
    archived = client.post(
        f"{API}/documents/{shared['id']}/archive", json={"reason": "Duplicate"}
    )
    assert archived.status_code == 200, archived.text

    # Addressed to the cancelled job: refused.
    other = verified_photo(client, active)
    refused(link(client, cancelled["id"], other["id"]))
    refused(upload(client, cancelled))


def test_shared_document_used_only_by_cancelled_jobs(client, make_job, db_session):
    first, second = make_job("First"), make_job("Second")
    shared, replaced = verified_photo(client, first), verified_photo(client, first)
    for doc in (shared, replaced):
        assert link(client, second["id"], doc["id"]).status_code == 201
    cancel(client, first["id"])

    # One job still active: changes still allowed.
    assert new_version(client, replaced["id"]).status_code == 201

    cancel(client, second["id"])
    # Every job using them is cancelled now: refused.
    refused(client.post(f"{API}/documents/{replaced['id']}/verify"))
    refused(new_version(client, shared["id"]))
    refused(client.post(f"{API}/documents/{shared['id']}/reject", json={"reason": "x"}))
    refused(
        client.post(f"{API}/documents/{shared['id']}/archive", json={"reason": "x"})
    )
    stored = db_session.get(Document, shared["id"])
    db_session.refresh(stored)
    assert (stored.status, stored.reuse_blocked_at, stored.archived_at) == (
        "verified",
        None,
        None,
    )


def test_customer_document_without_a_job_is_not_affected(client, job, customer):
    cancel(client, job["id"])
    loose = client.post(
        f"{API}/customers/{customer.id}/documents",
        files={"file": ("scan.png", PNG, "image/png")},
    )
    assert loose.status_code == 201, loose.text
    doc_id = loose.json()["id"]
    assert client.post(f"{API}/documents/{doc_id}/verify").status_code == 200
    assert new_version(client, doc_id).status_code == 201


# ---------- completed jobs keep today's rule ----------


def test_completed_jobs_still_allow_admin_corrections(
    client, employee_client, job, db_session
):
    db_session.get(Job, job["id"]).status = "completed"
    db_session.flush()
    fee_id = client.get(f"{API}/jobs/{job['id']}/fees").json()["items"][0]["id"]
    fee_url = f"{API}/jobs/{job['id']}/fees/{fee_id}"

    # Employees: read-only, with the existing messages.
    edit = employee_client.patch(f"{API}/jobs/{job['id']}", json={"title": "Late"})
    assert edit.json() == {"detail": "A completed job cannot be edited."}
    fee = add_fee(employee_client, job["id"], "5")
    assert fee.json() == {"detail": "Fees cannot be added to a completed job."}
    assert upload(employee_client, job).status_code == 422

    # Admins: may correct.
    assert (
        client.patch(f"{API}/jobs/{job['id']}", json={"title": "Fixed"}).status_code
        == 200
    )
    assert add_fee(client, job["id"], "5").status_code == 201
    assert client.patch(fee_url, json={"amount": "90"}).status_code == 200
    assert client.delete(fee_url).status_code == 204
    doc = uploaded(client, job)
    assert client.post(f"{API}/documents/{doc['id']}/verify").status_code == 200
    assert new_version(client, doc["id"]).status_code == 201
