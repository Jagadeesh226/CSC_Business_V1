"""Owner rule (7 Dec 2026): document types that need no check.

A passport-size photo is kept, shown and replaceable, but never verified.
Its type has ``needs_verification`` false: the checklist item is "received"
once a document is uploaded, it counts as done for progress (the checklist
is informational since 12 Dec 2026), its documents cannot be verified or rejected, and they never wait in
the review queue. Types that need checking are unchanged. All data is fake.
"""

import importlib.util
import io
import itertools
import json
from pathlib import Path

import pytest
from alembic.operations import Operations
from alembic.runtime.migration import MigrationContext
from openpyxl import load_workbook
from sqlalchemy import select, text

from app.models import (
    AuditLog,
    BackgroundTask,
    Document,
    DocumentType,
    Job,
    JobChecklistItem,
    JobDocument,
    Notification,
    Service,
    ServiceCategory,
    ServiceDocumentRequirement,
)
from app.services import export_service, notification_service
from app.workers import ocr_handler
from app.workers.registry import TaskInfo

API = "/api/v1"
PNG = b"\x89PNG\r\n\x1a\n"
_unique = itertools.count(1)
NO_CHECK = "This document does not need checking."
NOT_YOUR_CHECK = (
    "Only the employee assigned to a job that needs this document checked, "
    "or an admin, can verify or reject it."
)
STILL_NEEDS_CHECKING = (
    "This document still needs checking for another job, so it cannot be reused yet."
)
SKIP_NEEDS_NO_OCR = "Only document types that OCR does not read can skip checking."


def image() -> bytes:
    return PNG + f"fake-image-{next(_unique)}".encode()


def ok(response, code=200):
    assert response.status_code == code, response.text
    return response.json()


# ---------- fixtures ----------


@pytest.fixture
def catalogue(db_session):
    category = ServiceCategory(name="Identity", code="IDENTITY")
    db_session.add(category)
    db_session.flush()
    service = Service(
        category_id=category.id,
        name="PAN card: new application",
        code="PAN-NEW",
        fee_type="variable",
    )
    # Checked by hand (no OCR fields), so these tests need no worker.
    aadhaar = DocumentType(code="AADHAAR", name="Aadhaar card", sensitivity="sensitive")
    photo = DocumentType(
        code="PHOTO", name="Passport-size photo", needs_verification=False
    )
    signature = DocumentType(code="SIGN", name="Signature", needs_verification=False)
    db_session.add_all([service, aadhaar, photo, signature])
    db_session.flush()
    for doc_type, required in ((aadhaar, True), (photo, True), (signature, False)):
        db_session.add(
            ServiceDocumentRequirement(
                service_id=service.id,
                document_type_id=doc_type.id,
                is_required=required,
                allow_multiple=False,
                sort_order=doc_type.id,
            )
        )
    db_session.flush()
    return {"service": service, "aadhaar": aadhaar, "photo": photo}


@pytest.fixture
def make_job(client, make_customer, catalogue):
    def _make(title="PAN card"):
        customer = make_customer(name="Asha Fakename")
        return ok(
            client.post(
                f"{API}/jobs",
                json={
                    "customer_id": customer.id,
                    "service_id": catalogue["service"].id,
                    "title": title,
                },
            ),
            201,
        )

    return _make


@pytest.fixture
def job(make_job):
    return make_job()


def checklist(client, job):
    return ok(client.get(f"{API}/jobs/{job['id']}/checklist"))


def item(client, job, code):
    return next(
        i for i in checklist(client, job)["items"] if i["document_type_code"] == code
    )


def upload(client, job, code):
    return ok(
        client.post(
            f"{API}/customers/{job['customer']['id']}/documents",
            files={"file": (f"{code.lower()}.png", image(), "image/png")},
            data={
                "job_id": str(job["id"]),
                "checklist_item_id": str(item(client, job, code)["id"]),
            },
        ),
        201,
    )


def progress(client, job):
    return ok(client.get(f"{API}/jobs/{job['id']}"))["document_progress"]


def move(client, job, status, **extra):
    return client.post(
        f"{API}/jobs/{job['id']}/status", json={"status": status, **extra}
    )


def freeze(db_session, job, code, value):
    """Set a job's frozen value directly, as for a job created while the
    document type had that setting."""
    row = db_session.scalar(
        select(JobChecklistItem).where(
            JobChecklistItem.job_id == job["id"],
            JobChecklistItem.document_type_code == code,
        )
    )
    row.needs_verification = value
    db_session.flush()


def set_needs_verification(client, doc_type, value):
    return ok(
        client.patch(
            f"{API}/document-types/{doc_type.id}", json={"needs_verification": value}
        )
    )


# ---------- migration and setting ----------


def test_migration_adds_column_defaulting_to_true(db_session):
    column = db_session.execute(
        text(
            "SELECT is_nullable, column_default FROM information_schema.columns "
            "WHERE table_name = 'document_types' "
            "AND column_name = 'needs_verification'"
        )
    ).one()
    assert column.is_nullable == "NO"
    assert column.column_default == "true"
    # A row written without the column (as every row before the migration)
    # gets true, so existing behaviour is unchanged.
    value = db_session.execute(
        text(
            "INSERT INTO document_types (code, name, is_active, sort_order) "
            "VALUES ('OLDROW', 'Old row', true, 0) RETURNING needs_verification"
        )
    ).scalar_one()
    assert value is True


def test_setting_create_update_read_and_audit(client, admin_user, db_session):
    base = {"code": "VOTER", "name": "Voter ID"}
    created = ok(client.post(f"{API}/document-types", json=base), 201)
    assert created["needs_verification"] is True
    photo = ok(
        client.post(
            f"{API}/document-types",
            json={"code": "PHOTO2", "name": "Photo", "needs_verification": False},
        ),
        201,
    )
    assert photo["needs_verification"] is False

    url = f"{API}/document-types/{created['id']}"
    updated = ok(client.patch(url, json={"needs_verification": False}))
    assert updated["needs_verification"] is False
    listed = {t["code"]: t for t in ok(client.get(f"{API}/document-types"))}
    assert listed["VOTER"]["needs_verification"] is False
    assert listed["PHOTO2"]["needs_verification"] is False

    entry = db_session.scalar(
        select(AuditLog)
        .where(
            AuditLog.action == "document_type_updated",
            AuditLog.entity_id == created["id"],
        )
        .order_by(AuditLog.id.desc())
    )
    assert entry.user_id == admin_user.id
    assert json.loads(entry.details) == {
        "fields": ["needs_verification"],
        "needs_verification": {"from": True, "to": False},
    }

    # Not nullable, and not a string.
    assert client.patch(url, json={"needs_verification": None}).status_code == 422
    assert client.patch(url, json={"needs_verification": "maybe"}).status_code == 422


def test_audit_records_the_direction_of_the_change(client, catalogue, db_session):
    photo = catalogue["photo"]
    set_needs_verification(client, photo, True)
    set_needs_verification(client, photo, False)
    # Another field only: no needs_verification entry.
    ok(
        client.patch(
            f"{API}/document-types/{photo.id}", json={"name": "Passport photo"}
        )
    )
    details = [
        json.loads(d)
        for d in db_session.scalars(
            select(AuditLog.details)
            .where(
                AuditLog.action == "document_type_updated",
                AuditLog.entity_id == photo.id,
            )
            .order_by(AuditLog.id)
        )
    ]
    assert details == [
        {
            "fields": ["needs_verification"],
            "needs_verification": {"from": False, "to": True},
        },
        {
            "fields": ["needs_verification"],
            "needs_verification": {"from": True, "to": False},
        },
        {"fields": ["name"]},
    ]


OCR_FIELDS = [{"key": "name", "label": "Name", "sensitive": False}]
RC_FIELDS = [
    {"key": "registration_number", "label": "Registration number", "sensitive": False}
]


@pytest.mark.parametrize(
    "extra",
    [
        {"ocr_fields": OCR_FIELDS},
        {"vehicle_role": "registration_certificate", "ocr_fields": RC_FIELDS},
    ],
)
def test_create_refuses_skipping_the_check_for_types_ocr_reads(client, extra):
    response = client.post(
        f"{API}/document-types",
        json={"code": "READ", "name": "Read", "needs_verification": False, **extra},
    )
    assert response.status_code == 422
    assert SKIP_NEEDS_NO_OCR in json.dumps(response.json())
    # The same type that keeps its check is fine.
    ok(
        client.post(
            f"{API}/document-types", json={"code": "READ", "name": "Read", **extra}
        ),
        201,
    )


def test_update_refuses_skipping_the_check_for_types_ocr_reads(
    client, catalogue, db_session
):
    aadhaar_url = f"{API}/document-types/{catalogue['aadhaar'].id}"
    ok(client.patch(aadhaar_url, json={"ocr_fields": OCR_FIELDS}))
    refused = client.patch(aadhaar_url, json={"needs_verification": False})
    assert refused.status_code == 422
    assert refused.json()["detail"] == SKIP_NEEDS_NO_OCR

    rc = ok(
        client.post(
            f"{API}/document-types",
            json={
                "code": "RCX",
                "name": "RC",
                "vehicle_role": "registration_certificate",
                "ocr_fields": RC_FIELDS,
            },
        ),
        201,
    )
    refused = client.patch(
        f"{API}/document-types/{rc['id']}", json={"needs_verification": False}
    )
    assert refused.status_code == 422
    assert refused.json()["detail"] == SKIP_NEEDS_NO_OCR

    # Adding OCR fields or a vehicle role to a type that skips checking.
    photo_url = f"{API}/document-types/{catalogue['photo'].id}"
    for change in (
        {"ocr_fields": OCR_FIELDS},
        {"vehicle_role": "registration_certificate", "ocr_fields": RC_FIELDS},
    ):
        refused = client.patch(photo_url, json=change)
        assert refused.status_code == 422, change
        assert refused.json()["detail"] == SKIP_NEEDS_NO_OCR
    db_session.expire_all()
    photo = db_session.get(DocumentType, catalogue["photo"].id)
    assert (photo.needs_verification, photo.ocr_fields, photo.vehicle_role) == (
        False,
        [],
        None,
    )
    # Both in one request, turning the check back on, is fine.
    body = ok(
        client.patch(
            photo_url, json={"needs_verification": True, "ocr_fields": OCR_FIELDS}
        )
    )
    assert (body["needs_verification"], len(body["ocr_fields"])) == (True, 1)


def test_only_admins_change_the_setting(employee_client, catalogue):
    response = employee_client.patch(
        f"{API}/document-types/{catalogue['photo'].id}",
        json={"needs_verification": True},
    )
    assert response.status_code == 403


# ---------- checklist ----------


def test_checklist_received_for_types_that_need_no_check(client, job):
    body = checklist(client, job)
    states = {
        i["document_type_code"]: (i["needs_verification"], i["state"])
        for i in body["items"]
    }
    assert states == {
        "AADHAAR": (True, "missing"),
        "PHOTO": (False, "missing"),
        "SIGN": (False, "missing"),
    }
    assert (body["required_total"], body["required_verified"]) == (2, 0)

    upload(client, job, "PHOTO")
    body = checklist(client, job)
    assert item(client, job, "PHOTO")["state"] == "received"
    assert (body["required_verified"], body["complete"]) == (1, False)

    aadhaar = upload(client, job, "AADHAAR")
    assert item(client, job, "AADHAAR")["state"] == "pending"  # still needs a check
    assert checklist(client, job)["complete"] is False
    ok(client.post(f"{API}/documents/{aadhaar['id']}/verify"))
    body = checklist(client, job)
    assert (body["required_total"], body["required_verified"]) == (2, 2)
    assert body["complete"] is True


def test_checklist_rejected_only_and_archived_only(client, job, db_session):
    # Rejected while this job's photo item still needed a check; then the
    # item is no-check (as on a job created with that value): only a
    # rejected document is left, so the item is rejected.
    freeze(db_session, job, "PHOTO", True)
    doc = upload(client, job, "PHOTO")
    ok(client.post(f"{API}/documents/{doc['id']}/reject", json={"reason": "Blurry"}))
    freeze(db_session, job, "PHOTO", False)
    photo_item = item(client, job, "PHOTO")
    assert (photo_item["needs_verification"], photo_item["state"]) == (
        False,
        "rejected",
    )
    assert checklist(client, job)["required_verified"] == 0

    # Archived documents are not part of the checklist, so with only an
    # archived one the item is missing again (as for every other item).
    ok(client.post(f"{API}/documents/{doc['id']}/archive", json={"reason": "Old"}))
    assert item(client, job, "PHOTO")["state"] == "missing"


def test_turning_the_setting_off_affects_new_jobs_only(client, catalogue, make_job):
    # Owner decision (7 Dec 2026): a job keeps the value its checklist item
    # froze when the job was made.
    photo = catalogue["photo"]
    set_needs_verification(client, photo, True)
    old = make_job("old")
    upload(client, old, "PHOTO")
    assert item(client, old, "PHOTO")["state"] == "pending"
    set_needs_verification(client, photo, False)
    old_item = item(client, old, "PHOTO")
    assert (old_item["needs_verification"], old_item["state"]) == (True, "pending")
    new = make_job("new")
    assert item(client, new, "PHOTO")["needs_verification"] is False


@pytest.mark.usefixtures("by_hand")
def test_verified_photo_reused_on_a_no_check_job_counts_as_received(
    client, catalogue, make_job
):
    photo = catalogue["photo"]
    set_needs_verification(client, photo, True)
    old = make_job("old")
    doc = upload(client, old, "PHOTO")
    ok(client.post(f"{API}/documents/{doc['id']}/verify"))
    set_needs_verification(client, photo, False)
    new = second_job(client, old, catalogue)
    ok(reuse(client, new, "PHOTO", doc["id"]), 201)
    assert item(client, new, "PHOTO")["state"] == "received"
    assert progress(client, new)["verified"] == 1
    assert item(client, old, "PHOTO")["state"] == "verified"


# ---------- job document progress ----------


def test_document_progress_counts_received_as_verified(client, job):
    upload(client, job, "PHOTO")
    assert progress(client, job) == {
        "required_total": 2,
        "verified": 1,
        "to_review": 0,
        "processing": 0,
        "rejected": 0,
        "missing": 1,
        "complete": False,
    }
    aadhaar = upload(client, job, "AADHAAR")
    assert progress(client, job)["to_review"] == 1  # only the Aadhaar
    ok(client.post(f"{API}/documents/{aadhaar['id']}/verify"))
    body = progress(client, job)
    assert (body["verified"], body["to_review"], body["complete"]) == (2, 0, True)
    assert body["complete"] == checklist(client, job)["complete"]


def test_readiness_filters_treat_received_as_done(client, make_job):
    ready = make_job("ready")
    upload(client, ready, "PHOTO")
    aadhaar = upload(client, ready, "AADHAAR")
    ok(client.post(f"{API}/documents/{aadhaar['id']}/verify"))
    photo_only = make_job("photo only")
    upload(client, photo_only, "PHOTO")

    def find(readiness):
        body = ok(client.get(f"{API}/jobs", params={"readiness": readiness}))
        return {j["id"] for j in body["items"]}

    assert find("ready_to_submit") == {ready["id"]}
    # The uploaded photo waits for nobody.
    assert photo_only["id"] not in find("needs_review")
    assert photo_only["id"] in find("missing_documents")  # the Aadhaar


# ---------- completing (no submit check since 12 Dec 2026) ----------


def accepted_without_check(db_session, job):
    return [
        (row.user_id, json.loads(row.details))
        for row in db_session.scalars(
            select(AuditLog)
            .where(
                AuditLog.action == "documents_accepted_without_check",
                AuditLog.entity_type == "job",
                AuditLog.entity_id == job["id"],
            )
            .order_by(AuditLog.id)
        )
    ]


def test_completing_with_uploaded_photo_records_it(client, admin_user, job, db_session):
    """Review S-2, kept for completion (no submit step since 12 Dec 2026):
    completing with required items only received says so."""
    upload(client, job, "PHOTO")
    aadhaar = upload(client, job, "AADHAAR")
    ok(client.post(f"{API}/documents/{aadhaar['id']}/verify"))
    assert accepted_without_check(db_session, job) == []
    assert ok(move(client, job, "completed"))["status"] == "completed"
    # The photo was only received: the completion says so.
    assert accepted_without_check(db_session, job) == [
        (admin_user.id, {"items": ["Passport-size photo"]})
    ]


def test_completing_with_every_item_verified_records_no_unchecked_items(
    client, catalogue, make_job, db_session
):
    set_needs_verification(client, catalogue["photo"], True)
    job = make_job("checked photo")
    for code in ("PHOTO", "AADHAAR"):
        doc = upload(client, job, code)
        ok(client.post(f"{API}/documents/{doc['id']}/verify"))
    ok(move(client, job, "completed"))
    assert accepted_without_check(db_session, job) == []


def test_completing_with_aadhaar_missing_still_records_received_items(
    client, job, db_session
):
    upload(client, job, "PHOTO")  # received; the Aadhaar is missing
    ok(move(client, job, "completed"))
    assert [d for _, d in accepted_without_check(db_session, job)] == [
        {"items": ["Passport-size photo"]}
    ]


def test_missing_photo_does_not_block_completing(client, job):
    aadhaar = upload(client, job, "AADHAAR")
    ok(client.post(f"{API}/documents/{aadhaar['id']}/verify"))
    assert progress(client, job)["missing"] == 1
    assert ok(move(client, job, "completed"))["status"] == "completed"


def test_unverified_aadhaar_is_not_ready_but_does_not_block(client, job):
    upload(client, job, "PHOTO")
    upload(client, job, "AADHAAR")  # uploaded, not verified
    ready = ok(client.get(f"{API}/jobs", params={"readiness": "ready_to_submit"}))
    assert job["id"] not in {j["id"] for j in ready["items"]}
    assert ok(move(client, job, "completed"))["status"] == "completed"


def test_override_flag_is_accepted_without_a_reason(client, job):
    """Deprecated: it used to need a reason; now it changes nothing."""
    response = move(client, job, "completed", override_document_check=True)
    assert response.status_code == 200


def test_assigned_employee_completes_whatever_the_documents(
    client, make_client, make_user, job
):
    employee = make_user("employee", name="Desk Employee")
    ok(
        client.post(
            f"{API}/jobs/{job['id']}/assignments", json={"user_id": employee.id}
        ),
        201,
    )
    desk = make_client(employee)
    upload(desk, job, "PHOTO")
    upload(desk, job, "AADHAAR")  # not verified yet
    assert ok(move(desk, job, "completed"))["status"] == "completed"


# ---------- verify, reject, replace ----------


def test_verify_and_reject_refused_for_types_that_need_no_check(
    client, job, db_session
):
    doc = upload(client, job, "PHOTO")
    for path, body in (("verify", None), ("reject", {"reason": "Blurry"})):
        response = client.post(f"{API}/documents/{doc['id']}/{path}", json=body)
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == NO_CHECK
    assert db_session.get(Document, doc["id"]).status == "uploaded"
    assert item(client, job, "PHOTO")["state"] == "received"


def test_ocr_review_refused_for_types_that_need_no_check(client, job, db_session):
    doc = upload(client, job, "PHOTO")
    for decision in ("verify", "reject"):
        response = client.post(
            f"{API}/documents/{doc['id']}/ocr/review",
            json={"fields": {}, "decision": decision, "reason": "Blurry"},
        )
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == NO_CHECK
    assert db_session.get(Document, doc["id"]).status == "uploaded"


def test_verify_still_works_for_types_that_need_checking(client, job):
    aadhaar = upload(client, job, "AADHAAR")
    assert ok(client.post(f"{API}/documents/{aadhaar['id']}/verify"))["status"] == (
        "verified"
    )


def test_replace_preview_download_and_archive_keep_working(client, job):
    doc = upload(client, job, "PHOTO")
    replaced = ok(
        client.post(
            f"{API}/documents/{doc['id']}/versions",
            files={"file": ("photo2.png", image(), "image/png")},
            data={"change_reason": "A clearer photo"},
        ),
        201,
    )
    assert (replaced["current_version"], replaced["status"]) == (2, "uploaded")
    assert item(client, job, "PHOTO")["state"] == "received"
    for path in ("preview", "download"):
        assert client.get(f"{API}/documents/{doc['id']}/{path}").status_code == 200
    ok(client.post(f"{API}/documents/{doc['id']}/archive", json={"reason": "Wrong"}))
    assert item(client, job, "PHOTO")["state"] == "missing"


def test_no_check_type_is_not_read_by_ocr(client, job, catalogue, db_session):
    # The API refuses OCR fields on a type that skips checking. For a row
    # that has both anyway (written directly), the type is still not read:
    # nobody would review the values, so it stays uploaded and is received.
    catalogue["photo"].ocr_fields = [{"key": "name", "label": "Name"}]
    db_session.flush()
    doc = upload(client, job, "PHOTO")
    assert doc["status"] == "uploaded"
    assert (
        db_session.scalar(
            select(BackgroundTask.id).where(
                BackgroundTask.idempotency_key.like(f"document_ocr:{doc['id']}:%")
            )
        )
        is None
    )
    assert item(client, job, "PHOTO")["state"] == "received"


def test_document_read_by_ocr_before_the_change_does_not_block(
    client, job, catalogue, db_session
):
    """OCR read the photo for a job whose item needed a check. The item is
    then "no check" (written directly, as for a row from before the OCR
    guard): the document waits in needs_review, but it counts as received,
    is not in the queue, and cannot be OCR-reviewed."""
    photo_type = catalogue["photo"]
    photo_type.needs_verification = True
    photo_type.ocr_fields = [{"key": "name", "label": "Name", "sensitive": False}]
    db_session.flush()
    freeze(db_session, job, "PHOTO", True)
    script = {"fields": {"name": ["Asha Fakename", 0.95]}, "n": next(_unique)}
    doc = ok(
        client.post(
            f"{API}/customers/{job['customer']['id']}/documents",
            files={
                "file": (
                    "photo.png",
                    PNG + b"FAKEOCR:" + json.dumps(script).encode(),
                    "image/png",
                )
            },
            data={
                "job_id": str(job["id"]),
                "checklist_item_id": str(item(client, job, "PHOTO")["id"]),
            },
        ),
        201,
    )
    assert doc["status"] == "processing"
    task = db_session.scalar(
        select(BackgroundTask).where(
            BackgroundTask.idempotency_key == ocr_handler.idempotency_key(doc["id"], 1)
        )
    )
    ocr_handler.run_document_ocr(
        db_session,
        TaskInfo(id=task.id, task_type=task.task_type, payload=task.payload, attempt=1),
    )
    db_session.flush()
    assert db_session.get(Document, doc["id"]).status == "needs_review"
    assert item(client, job, "PHOTO")["state"] == "pending"

    freeze(db_session, job, "PHOTO", False)
    assert item(client, job, "PHOTO")["state"] == "received"
    assert progress(client, job)["to_review"] == 0
    assert ok(client.get(f"{API}/review-queue"))["total"] == 0
    review = client.post(
        f"{API}/documents/{doc['id']}/ocr/review",
        json={"fields": {"name": "Asha Fakename"}, "decision": "verify"},
    )
    assert review.status_code == 422
    assert review.json()["detail"] == NO_CHECK


# ---------- review queue ----------


def test_no_check_documents_are_not_in_the_review_queue(client, job):
    photo = upload(client, job, "PHOTO")
    aadhaar = upload(client, job, "AADHAAR")
    body = ok(client.get(f"{API}/review-queue"))
    assert [i["document_id"] for i in body["items"]] == [aadhaar["id"]]
    assert body["total"] == 1
    assert photo["id"] not in [i["document_id"] for i in body["items"]]
    assert ok(client.get(f"{API}/work-queue"))["documents_to_review"] == 1
    job_view = ok(client.get(f"{API}/review-queue", params={"job_id": job["id"]}))
    assert job_view["total"] == 1


def test_queue_follows_the_jobs_frozen_value(client, job, catalogue, make_job):
    photo = upload(client, job, "PHOTO")
    assert ok(client.get(f"{API}/review-queue"))["total"] == 0
    set_needs_verification(client, catalogue["photo"], True)
    # The existing job keeps "no check": its photo stays out of the queue.
    assert ok(client.get(f"{API}/review-queue"))["total"] == 0
    new = make_job("new")
    checked = upload(client, new, "PHOTO")
    items = ok(client.get(f"{API}/review-queue"))["items"]
    assert [i["document_id"] for i in items] == [checked["id"]]
    assert photo["id"] not in [i["document_id"] for i in items]


# ---------- reusing an earlier photo on a new job ----------

REUSE_NEEDS_VERIFIED = "Only verified documents can be reused."
CANNOT_REUSE = "This document cannot be reused."


def second_job(client, job, catalogue, title="PAN card again"):
    """Another job for the same customer."""
    return ok(
        client.post(
            f"{API}/jobs",
            json={
                "customer_id": job["customer"]["id"],
                "service_id": catalogue["service"].id,
                "title": title,
            },
        ),
        201,
    )


def reuse(client, job, code, document_id):
    target = item(client, job, code)
    return client.post(
        f"{API}/jobs/{job['id']}/checklist/{target['id']}/documents",
        json={"document_id": document_id},
    )


@pytest.mark.usefixtures("by_hand")
def test_uploaded_photo_is_reused_on_another_job_as_received(
    client, job, catalogue, db_session
):
    photo = upload(client, job, "PHOTO")
    assert photo["status"] == "uploaded"
    other = second_job(client, job, catalogue)
    assert item(client, other, "PHOTO")["state"] == "missing"
    assert progress(client, other)["verified"] == 0

    body = ok(reuse(client, other, "PHOTO", photo["id"]), 201)

    linked = next(i for i in body["items"] if i["document_type_code"] == "PHOTO")
    assert linked["state"] == "received"
    assert [d["id"] for d in linked["documents"]] == [photo["id"]]
    assert progress(client, other)["verified"] == 1  # counted as done
    assert sorted(
        ok(client.get(f"{API}/documents/{photo['id']}"))["job_ids"]
    ) == sorted([job["id"], other["id"]])
    stored = db_session.get(Document, photo["id"])
    db_session.refresh(stored)
    assert (stored.status, stored.verified_at) == ("uploaded", None)  # never checked
    audit = db_session.scalars(
        select(AuditLog).where(
            AuditLog.action == "document_linked",
            AuditLog.entity_id == photo["id"],
        )
    ).all()
    assert len(audit) == 1
    assert json.loads(audit[0].details)["status"] == "uploaded"  # state at link time
    # Linking it twice is still a conflict.
    assert reuse(client, other, "PHOTO", photo["id"]).status_code == 409


@pytest.mark.usefixtures("by_hand")
@pytest.mark.parametrize("status", ["needs_review", "processing", "verified"])
def test_photo_in_other_live_states_is_reused(
    client, job, catalogue, db_session, status
):
    photo = upload(client, job, "PHOTO")
    db_session.get(Document, photo["id"]).status = status
    db_session.flush()
    other = second_job(client, job, catalogue)
    ok(reuse(client, other, "PHOTO", photo["id"]), 201)
    assert item(client, other, "PHOTO")["state"] == "received"


def test_rejected_photo_is_not_reused(client, job, catalogue):
    # Rejected on a job created while the type still needed checking; the
    # setting was then turned off and a new job made.
    set_needs_verification(client, catalogue["photo"], True)
    old = second_job(client, job, catalogue, title="old")
    photo = upload(client, old, "PHOTO")
    ok(client.post(f"{API}/documents/{photo['id']}/reject", json={"reason": "Blurry"}))
    set_needs_verification(client, catalogue["photo"], False)
    other = second_job(client, job, catalogue)

    response = reuse(client, other, "PHOTO", photo["id"])

    assert response.status_code == 422
    assert response.json()["detail"] == CANNOT_REUSE
    assert item(client, other, "PHOTO")["state"] == "missing"


def test_archived_photo_is_not_reused(client, job, catalogue):
    photo = upload(client, job, "PHOTO")
    ok(client.post(f"{API}/documents/{photo['id']}/archive", json={"reason": "Old"}))
    other = second_job(client, job, catalogue)

    response = reuse(client, other, "PHOTO", photo["id"])

    assert response.status_code == 422
    assert response.json()["detail"] == "An archived document cannot be used."


def test_reuse_blocked_photo_is_not_reused(client, job, catalogue, db_session):
    photo = upload(client, job, "PHOTO")
    stored = db_session.get(Document, photo["id"])
    stored.reuse_blocked_at = stored.created_at
    stored.reuse_block_reason = "Face not visible"
    db_session.flush()
    other = second_job(client, job, catalogue)

    response = reuse(client, other, "PHOTO", photo["id"])

    assert response.status_code == 422
    assert "Face not visible" in response.json()["detail"]
    assert item(client, other, "PHOTO")["state"] == "missing"


@pytest.mark.usefixtures("by_hand")
def test_unverified_aadhaar_still_cannot_be_reused(client, job, catalogue):
    aadhaar = upload(client, job, "AADHAAR")
    assert aadhaar["status"] == "uploaded"
    other = second_job(client, job, catalogue)

    response = reuse(client, other, "AADHAAR", aadhaar["id"])

    assert response.status_code == 422
    assert response.json()["detail"] == REUSE_NEEDS_VERIFIED
    assert item(client, other, "AADHAAR")["state"] == "missing"


def test_photo_is_not_reused_on_a_cancelled_job(client, job, catalogue):
    photo = upload(client, job, "PHOTO")
    other = second_job(client, job, catalogue)
    target = item(client, other, "PHOTO")
    ok(client.post(f"{API}/jobs/{other['id']}/cancel", json={"reason": "Withdrew"}))

    response = client.post(
        f"{API}/jobs/{other['id']}/checklist/{target['id']}/documents",
        json={"document_id": photo["id"]},
    )

    assert response.status_code == 422
    assert response.json()["detail"] == (
        "This job is cancelled, so it cannot be changed."
    )


@pytest.mark.usefixtures("by_hand")
def test_unassigned_employee_cannot_reuse_photo(
    client, make_client, make_user, job, catalogue
):
    photo = upload(client, job, "PHOTO")
    other = second_job(client, job, catalogue)
    target = item(client, other, "PHOTO")
    stranger = make_client(make_user("employee", name="Other Desk"))

    response = stranger.post(
        f"{API}/jobs/{other['id']}/checklist/{target['id']}/documents",
        json={"document_id": photo["id"]},
    )

    assert response.status_code == 404
    assert item(client, other, "PHOTO")["state"] == "missing"


def reusable(client, document_id):
    return ok(client.get(f"{API}/documents/{document_id}"))["reusable"]


def test_reusable_flag_follows_the_reuse_rule_for_no_check_types(
    client, job, catalogue, db_session
):
    live = upload(client, job, "PHOTO")
    assert live["reusable"] is True

    archived = upload(client, second_job(client, job, catalogue), "PHOTO")
    ok(client.post(f"{API}/documents/{archived['id']}/archive", json={"reason": "x"}))
    assert reusable(client, archived["id"]) is False

    stored = db_session.get(Document, live["id"])
    stored.reuse_blocked_at = stored.created_at
    stored.reuse_block_reason = "Face not visible"
    db_session.flush()
    assert reusable(client, live["id"]) is False

    third = second_job(client, job, catalogue)
    freeze(db_session, third, "PHOTO", True)
    rejected = upload(client, third, "PHOTO")
    ok(client.post(f"{API}/documents/{rejected['id']}/reject", json={"reason": "x"}))
    assert reusable(client, rejected["id"]) is True  # needs checking: old meaning
    freeze(db_session, third, "PHOTO", False)
    assert reusable(client, rejected["id"]) is False
    listed = ok(client.get(f"{API}/customers/{job['customer']['id']}/documents"))
    flags = {d["id"]: d["reusable"] for d in listed}
    assert flags[rejected["id"]] is False


def test_reusable_flag_unchanged_for_types_that_need_checking(client, job):
    aadhaar = upload(client, job, "AADHAAR")
    assert (aadhaar["status"], aadhaar["reusable"]) == ("uploaded", True)


def test_another_customers_photo_is_not_reused(client, job, make_job):
    photo = upload(client, job, "PHOTO")
    stranger_job = make_job("Someone else's job")  # a new customer

    response = reuse(client, stranger_job, "PHOTO", photo["id"])

    assert response.status_code == 404
    assert item(client, stranger_job, "PHOTO")["state"] == "missing"


def assigned_employee(client, make_client, make_user, job, name="Desk Employee"):
    employee = make_user("employee", name=name)
    ok(
        client.post(
            f"{API}/jobs/{job['id']}/assignments", json={"user_id": employee.id}
        ),
        201,
    )
    return make_client(employee)


@pytest.mark.usefixtures("by_hand")
def test_reuse_onto_a_completed_job_admin_only(
    client, make_client, make_user, job, catalogue, db_session
):
    photo = upload(client, job, "PHOTO")
    other = second_job(client, job, catalogue)
    desk = assigned_employee(client, make_client, make_user, other)
    db_session.get(Job, other["id"]).status = "completed"
    db_session.flush()

    refused = reuse(desk, other, "PHOTO", photo["id"])
    assert refused.status_code == 422
    assert refused.json()["detail"].startswith(
        "Cannot add a document used by a closed job"
    )
    assert item(client, other, "PHOTO")["state"] == "missing"

    ok(reuse(client, other, "PHOTO", photo["id"]), 201)
    assert item(client, other, "PHOTO")["state"] == "received"


@pytest.mark.usefixtures("by_hand")
def test_turning_the_check_back_on_does_not_affect_existing_jobs(
    client, job, catalogue
):
    """Was pinned to the live setting (review S-3). Owner decision (7 Dec
    2026): the setting applies to new jobs only, so an existing job with a
    reused unchecked photo stays ready to submit."""
    photo = upload(client, job, "PHOTO")
    other = second_job(client, job, catalogue)
    ok(reuse(client, other, "PHOTO", photo["id"]), 201)
    aadhaar = upload(client, other, "AADHAAR")
    ok(client.post(f"{API}/documents/{aadhaar['id']}/verify"))

    set_needs_verification(client, catalogue["photo"], True)

    assert item(client, other, "PHOTO")["state"] == "received"
    queue = ok(client.get(f"{API}/review-queue", params={"job_id": other["id"]}))
    assert queue["items"] == []
    ready = ok(client.get(f"{API}/jobs", params={"readiness": "ready_to_submit"}))
    assert other["id"] in {j["id"] for j in ready["items"]}
    # A job made after the change needs a checked photo: the unchecked one
    # cannot be reused there.
    newer = second_job(client, job, catalogue, title="newer")
    refused = reuse(client, newer, "PHOTO", photo["id"])
    assert refused.status_code == 422
    assert refused.json()["detail"] == REUSE_NEEDS_VERIFIED


@pytest.mark.usefixtures("by_hand")
def test_employee_cannot_replace_a_shared_unverified_photo(
    client, make_client, make_user, job, catalogue, db_session
):
    photo = upload(client, job, "PHOTO")
    other = second_job(client, job, catalogue)
    desk = assigned_employee(client, make_client, make_user, other)
    ok(reuse(desk, other, "PHOTO", photo["id"]), 201)

    response = desk.post(
        f"{API}/documents/{photo['id']}/versions",
        files={"file": ("photo2.png", image(), "image/png")},
        data={"change_reason": "A newer photo"},
    )

    assert response.status_code == 409
    assert response.json()["detail"] == (
        "This document is used by other jobs, so only an admin can replace "
        "its file. Upload a new document for this job instead."
    )
    stored = db_session.get(Document, photo["id"])
    db_session.refresh(stored)
    assert stored.current_version == 1  # job 1's photo is unchanged


def test_rejecting_a_shared_unverified_document_flags_it(
    client, make_client, make_user, job, catalogue, db_session
):
    # A photo shared by a job that needs it checked and an older job whose
    # item froze "no check", waiting for a check again (see mixed_photo).
    checked, photo = mixed_photo(client, job, catalogue)
    desk = assigned_employee(client, make_client, make_user, checked)

    body = ok(
        desk.post(f"{API}/documents/{photo['id']}/reject", json={"reason": "Old"})
    )

    # Not taken away from the other job: it stays uploaded, only flagged.
    assert (body["status"], body["reusable"]) == ("uploaded", False)
    assert body["reuse_block_reason"] == "Old"
    assert item(client, job, "PHOTO")["state"] == "received"
    assert item(client, checked, "PHOTO")["state"] == "pending"
    actions = db_session.scalars(
        select(AuditLog.action).where(AuditLog.entity_id == photo["id"])
    ).all()
    assert "document_reuse_blocked" in actions
    assert "document_rejected" not in actions


def post_upload(client, job, code, item_id=None):
    return client.post(
        f"{API}/customers/{job['customer']['id']}/documents",
        files={"file": (f"{code.lower()}-new.png", image(), "image/png")},
        data={
            "job_id": str(job["id"]),
            "checklist_item_id": str(item_id or item(client, job, code)["id"]),
        },
    )


@pytest.mark.usefixtures("by_hand")
def test_employee_upload_relinks_a_shared_photo_for_their_job(
    client, make_client, make_user, job, catalogue, db_session
):
    photo = upload(client, job, "PHOTO")
    other = second_job(client, job, catalogue)
    desk = assigned_employee(client, make_client, make_user, other)
    ok(reuse(desk, other, "PHOTO", photo["id"]), 201)

    new = ok(post_upload(desk, other, "PHOTO"), 201)

    assert new["id"] != photo["id"]
    assert (new["status"], new["current_version"]) == ("uploaded", 1)
    mine = item(client, other, "PHOTO")
    assert mine["state"] == "received"
    assert [d["id"] for d in mine["documents"]] == [new["id"]]
    # Job 1 keeps the old photo untouched.
    theirs = item(client, job, "PHOTO")
    assert [d["id"] for d in theirs["documents"]] == [photo["id"]]
    old = ok(client.get(f"{API}/documents/{photo['id']}"))
    assert (old["job_ids"], old["current_version"], old["status"]) == (
        [job["id"]],
        1,
        "uploaded",
    )
    assert ok(client.get(f"{API}/documents/{new['id']}"))["job_ids"] == [other["id"]]
    relinked = db_session.scalars(
        select(AuditLog).where(AuditLog.action == "document_relinked")
    ).all()
    assert len(relinked) == 1
    assert relinked[0].entity_id == photo["id"]
    assert json.loads(relinked[0].details) == {
        "job_id": other["id"],
        "checklist_item_id": mine["id"],
        "old_document_id": photo["id"],
        "new_document_id": new["id"],
    }


def test_upload_to_an_item_with_its_own_photo_adds_a_version(client, job, db_session):
    photo = upload(client, job, "PHOTO")

    body = ok(post_upload(client, job, "PHOTO"), 201)

    assert (body["id"], body["current_version"], body["status"]) == (
        photo["id"],
        2,
        "uploaded",
    )
    assert [d["id"] for d in item(client, job, "PHOTO")["documents"]] == [photo["id"]]
    actions = db_session.scalars(
        select(AuditLog.action).where(AuditLog.entity_id == photo["id"])
    ).all()
    assert "document_version_added" in actions
    assert "document_relinked" not in actions


def test_upload_to_a_full_item_still_refused_for_checked_types(client, job):
    upload(client, job, "AADHAAR")
    response = post_upload(client, job, "AADHAAR")
    assert response.status_code == 409
    assert response.json()["detail"].startswith(
        "This checklist item already has a document."
    )


@pytest.mark.usefixtures("by_hand")
def test_relink_upload_refused_on_a_cancelled_job(client, job, catalogue):
    photo = upload(client, job, "PHOTO")
    other = second_job(client, job, catalogue)
    ok(reuse(client, other, "PHOTO", photo["id"]), 201)
    target = item(client, other, "PHOTO")["id"]
    ok(client.post(f"{API}/jobs/{other['id']}/cancel", json={"reason": "Withdrew"}))

    response = post_upload(client, other, "PHOTO", item_id=target)

    assert response.status_code == 422
    assert ok(client.get(f"{API}/documents/{photo['id']}"))["job_ids"] == sorted(
        [job["id"], other["id"]]
    )


# ---------- frozen per job (owner decision, 7 Dec 2026) ----------


def export_rows(db_session, viewer):
    _, data, _ = export_service.build_jobs(db_session, viewer, max_rows=100)
    ws = load_workbook(io.BytesIO(data))["Jobs"]
    rows = list(ws.iter_rows(values_only=True))
    return [dict(zip(rows[0], r, strict=True)) for r in rows[1:]]


def test_each_job_keeps_the_value_it_was_created_with(
    client, admin_user, catalogue, make_job, db_session
):
    old = make_job("old")  # photo: no check
    set_needs_verification(client, catalogue["photo"], True)
    new = make_job("new")  # photo: needs checking
    for job in (old, new):
        upload(client, job, "PHOTO")
        aadhaar = upload(client, job, "AADHAAR")
        ok(client.post(f"{API}/documents/{aadhaar['id']}/verify"))

    # Checklist.
    old_photo, new_photo = item(client, old, "PHOTO"), item(client, new, "PHOTO")
    assert (old_photo["needs_verification"], old_photo["state"]) == (False, "received")
    assert (new_photo["needs_verification"], new_photo["state"]) == (True, "pending")
    assert checklist(client, old)["complete"] is True
    assert checklist(client, new)["complete"] is False
    # Progress.
    assert [progress(client, old)[k] for k in ("verified", "to_review")] == [2, 0]
    assert [progress(client, new)[k] for k in ("verified", "to_review")] == [1, 1]

    # Readiness filters.
    def find(readiness):
        body = ok(client.get(f"{API}/jobs", params={"readiness": readiness}))
        return {j["id"] for j in body["items"]}

    assert old["id"] in find("ready_to_submit")
    assert new["id"] not in find("ready_to_submit")
    assert new["id"] in find("needs_review")
    assert old["id"] not in find("needs_review")

    # Export.
    rows = export_rows(db_session, admin_user)
    ready = {r["Title"]: r["Documents ready"] for r in rows}
    assert (ready["old"], ready["new"]) == (2, 1)

    # Completing: never blocked (12 Dec 2026); the old job's photo is
    # recorded as accepted without a check, the new one's is not.
    ok(move(client, new, "completed"))
    assert accepted_without_check(db_session, new) == []
    ok(move(client, old, "completed"))
    assert [d for _, d in accepted_without_check(db_session, old)] == [
        {"items": ["Passport-size photo"]}
    ]


def test_turning_the_check_off_later_does_not_free_an_old_job(
    client, catalogue, make_job, db_session
):
    set_needs_verification(client, catalogue["photo"], True)
    job = make_job("old")
    upload(client, job, "PHOTO")
    aadhaar = upload(client, job, "AADHAAR")
    ok(client.post(f"{API}/documents/{aadhaar['id']}/verify"))
    set_needs_verification(client, catalogue["photo"], False)
    # Still needs its photo checked: not ready, and not "received".
    assert item(client, job, "PHOTO")["state"] == "pending"
    ready = ok(client.get(f"{API}/jobs", params={"readiness": "ready_to_submit"}))
    assert job["id"] not in {j["id"] for j in ready["items"]}
    ok(move(client, job, "completed"))
    assert accepted_without_check(db_session, job) == []


ITEMS_MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "b5e8d2f1c6a9_checklist_item_needs_verification.py"
)


def test_migration_backfills_items_from_the_current_type_value(make_job, db_session):
    spec = importlib.util.spec_from_file_location("needs_check_items", ITEMS_MIGRATION)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    job = make_job()
    connection = db_session.connection()
    # Undo the upgrade inside this test's transaction (rolled back afterwards).
    with Operations.context(MigrationContext.configure(connection)):
        migration.downgrade()
    # The types' CURRENT values decide: Aadhaar checked, photo not, and the
    # signature switched on after the job was created.
    connection.execute(
        text("UPDATE document_types SET needs_verification = true WHERE code = 'SIGN'")
    )
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()
    rows = dict(
        connection.execute(
            text(
                "SELECT document_type_code, needs_verification "
                "FROM job_checklist_items WHERE job_id = :job"
            ),
            {"job": job["id"]},
        ).all()
    )
    assert rows == {"AADHAAR": True, "PHOTO": False, "SIGN": True}
    column = connection.execute(
        text(
            "SELECT is_nullable, column_default FROM information_schema.columns "
            "WHERE table_name = 'job_checklist_items' "
            "AND column_name = 'needs_verification'"
        )
    ).one()
    assert (column.is_nullable, column.column_default) == ("NO", "true")


# ---------- the document-level rule: any job that needs checking ----------


def mixed_photo(client, job, catalogue):
    """A photo used by a job whose item needs checking and by the older
    ``job`` whose item froze "no check", and waiting for a check.

    The valid way there (review S-1): checked and verified for the new job,
    reused on the old one, then an admin replaced the file, so the new job
    needs it checked again."""
    set_needs_verification(client, catalogue["photo"], True)
    checked = second_job(client, job, catalogue, title="checked")
    photo = upload(client, checked, "PHOTO")
    ok(client.post(f"{API}/documents/{photo['id']}/verify"))
    ok(reuse(client, job, "PHOTO", photo["id"]), 201)
    replaced = ok(
        client.post(
            f"{API}/documents/{photo['id']}/versions",
            files={"file": ("photo2.png", image(), "image/png")},
            data={"change_reason": "A newer photo"},
        ),
        201,
    )
    assert replaced["status"] == "uploaded"
    return checked, photo


def doc_view(client, document_id):
    return ok(client.get(f"{API}/documents/{document_id}"))


def queued(client):
    return [i["document_id"] for i in ok(client.get(f"{API}/review-queue"))["items"]]


def test_document_needs_checking_when_any_job_does(client, job, catalogue):
    checked, photo = mixed_photo(client, job, catalogue)
    assert doc_view(client, photo["id"])["needs_verification"] is True
    assert queued(client) == [photo["id"]]
    assert ok(client.get(f"{API}/work-queue"))["documents_to_review"] == 1
    # The no-check job counts it as received; the checked one waits.
    assert item(client, job, "PHOTO")["state"] == "received"
    assert item(client, checked, "PHOTO")["state"] == "pending"
    body = ok(client.post(f"{API}/documents/{photo['id']}/verify"))
    assert body["status"] == "verified"
    assert item(client, checked, "PHOTO")["state"] == "verified"
    assert item(client, job, "PHOTO")["state"] == "received"


def test_mixed_document_can_be_rejected_and_ocr_reviewed(client, job, catalogue):
    _, photo = mixed_photo(client, job, catalogue)
    # Not refused for "no check needed": it fails later, for its own reasons.
    review = client.post(
        f"{API}/documents/{photo['id']}/ocr/review",
        json={"fields": {}, "decision": "verify"},
    )
    assert review.status_code == 422
    assert review.json()["detail"] != NO_CHECK
    body = ok(
        client.post(f"{API}/documents/{photo['id']}/reject", json={"reason": "Old"})
    )
    assert body["reuse_block_reason"] == "Old"  # shared: flagged, not rejected


def test_cancelled_jobs_do_not_count_while_another_job_uses_it(client, job, catalogue):
    checked, photo = mixed_photo(client, job, catalogue)
    ok(client.post(f"{API}/jobs/{checked['id']}/cancel", json={"reason": "Withdrew"}))

    view = doc_view(client, photo["id"])
    assert (view["needs_verification"], view["reusable"]) == (False, True)
    assert queued(client) == []
    for path, body in (("verify", None), ("reject", {"reason": "Blurry"})):
        response = client.post(f"{API}/documents/{photo['id']}/{path}", json=body)
        assert response.status_code == 422
        assert response.json()["detail"] == NO_CHECK
    review = client.post(
        f"{API}/documents/{photo['id']}/ocr/review",
        json={"fields": {}, "decision": "verify"},
    )
    assert (review.status_code, review.json()["detail"]) == (422, NO_CHECK)


def test_document_used_only_by_cancelled_jobs_keeps_their_value(
    client, catalogue, make_job
):
    set_needs_verification(client, catalogue["photo"], True)
    job = make_job("checked then cancelled")
    photo = upload(client, job, "PHOTO")
    set_needs_verification(client, catalogue["photo"], False)
    ok(client.post(f"{API}/jobs/{job['id']}/cancel", json={"reason": "Withdrew"}))
    # Still read as needing a check (its record does not change), and the
    # cancelled-job rule refuses changes.
    assert doc_view(client, photo["id"])["needs_verification"] is True
    response = client.post(f"{API}/documents/{photo['id']}/verify")
    assert response.status_code == 422
    assert response.json()["detail"] == (
        "This job is cancelled, so it cannot be changed."
    )
    # Cancelled jobs are never in the queue.
    assert queued(client) == []


def test_document_without_a_job_follows_the_type(client, job, catalogue):
    alone = ok(
        client.post(
            f"{API}/customers/{job['customer']['id']}/documents",
            files={"file": ("photo.png", image(), "image/png")},
            data={"document_type_id": str(catalogue["photo"].id)},
        ),
        201,
    )
    assert doc_view(client, alone["id"])["needs_verification"] is False
    assert alone["id"] not in queued(client)
    set_needs_verification(client, catalogue["photo"], True)
    assert doc_view(client, alone["id"])["needs_verification"] is True
    assert alone["id"] in queued(client)


def test_document_reads_say_whether_it_needs_checking(client, job):
    photo = upload(client, job, "PHOTO")
    aadhaar = upload(client, job, "AADHAAR")
    assert (photo["needs_verification"], aadhaar["needs_verification"]) == (
        False,
        True,
    )
    listed = ok(client.get(f"{API}/customers/{job['customer']['id']}/documents"))
    assert {d["id"]: d["needs_verification"] for d in listed} == {
        photo["id"]: False,
        aadhaar["id"]: True,
    }


# ---------- reuse and relink follow the target item's frozen value ----------


@pytest.mark.usefixtures("by_hand")
def test_reuse_onto_an_old_job_vs_a_new_job(client, job, catalogue):
    photo = upload(client, job, "PHOTO")  # unchecked
    old = second_job(client, job, catalogue, title="old")  # no check
    set_needs_verification(client, catalogue["photo"], True)
    new = second_job(client, job, catalogue, title="new")  # needs checking

    ok(reuse(client, old, "PHOTO", photo["id"]), 201)
    assert item(client, old, "PHOTO")["state"] == "received"
    refused = reuse(client, new, "PHOTO", photo["id"])
    assert refused.status_code == 422
    assert refused.json()["detail"] == REUSE_NEEDS_VERIFIED
    assert item(client, new, "PHOTO")["state"] == "missing"


def test_relink_upload_depends_on_the_items_frozen_value(client, job, catalogue):
    photo = upload(client, job, "PHOTO")
    # No-check item that already has a photo: a new file is a new version.
    body = ok(post_upload(client, job, "PHOTO"), 201)
    assert (body["id"], body["current_version"]) == (photo["id"], 2)

    set_needs_verification(client, catalogue["photo"], True)
    new = second_job(client, job, catalogue, title="new")
    upload(client, new, "PHOTO")
    # Checked item that already has a photo: refused, as for any checked type.
    response = post_upload(client, new, "PHOTO")
    assert response.status_code == 409
    assert response.json()["detail"].startswith(
        "This checklist item already has a document."
    )
    # The old job still takes a new file after the type changed.
    again = ok(post_upload(client, job, "PHOTO"), 201)
    assert (again["id"], again["current_version"]) == (photo["id"], 3)


# ---------- review fixes (per-job review, 7 Dec 2026) ----------


def test_unchecked_document_another_job_needs_checked_is_not_reused(
    client, job, catalogue
):
    """Review S-1: sharing it with a no-check job could leave the checked
    job unable to fix it. Once verified, it can be reused."""
    set_needs_verification(client, catalogue["photo"], True)
    checked = second_job(client, job, catalogue, title="checked")
    photo = upload(client, checked, "PHOTO")

    refused = reuse(client, job, "PHOTO", photo["id"])
    assert refused.status_code == 422
    assert refused.json()["detail"] == STILL_NEEDS_CHECKING
    assert item(client, job, "PHOTO")["state"] == "missing"

    ok(client.post(f"{API}/documents/{photo['id']}/verify"))
    ok(reuse(client, job, "PHOTO", photo["id"]), 201)
    assert item(client, job, "PHOTO")["state"] == "received"


def test_review_queue_job_filter_follows_that_jobs_item(client, job, catalogue):
    checked, photo = mixed_photo(client, job, catalogue)

    def for_job(j):
        body = ok(client.get(f"{API}/review-queue", params={"job_id": j["id"]}))
        return [i["document_id"] for i in body["items"]], body["total"]

    assert for_job(checked) == ([photo["id"]], 1)
    # The old job counts it as received, so its queue is empty too.
    assert for_job(job) == ([], 0)
    assert progress(client, job)["to_review"] == 0


def test_employee_queue_and_review_follow_their_jobs(
    client, make_client, make_user, job, catalogue
):
    checked, photo = mixed_photo(client, job, catalogue)
    old_desk = assigned_employee(client, make_client, make_user, job, "Old Desk")
    new_desk = assigned_employee(client, make_client, make_user, checked, "New Desk")

    assert ok(old_desk.get(f"{API}/review-queue"))["items"] == []
    assert ok(old_desk.get(f"{API}/work-queue"))["documents_to_review"] == 0
    new_items = ok(new_desk.get(f"{API}/review-queue"))["items"]
    assert [i["document_id"] for i in new_items] == [photo["id"]]
    assert ok(new_desk.get(f"{API}/work-queue"))["documents_to_review"] == 1

    # Their job never needed it checked: they may not verify or reject it.
    for path, body in (("verify", None), ("reject", {"reason": "Blurry"})):
        response = old_desk.post(f"{API}/documents/{photo['id']}/{path}", json=body)
        assert response.status_code == 403, response.text
        assert response.json()["detail"] == NOT_YOUR_CHECK
    review = old_desk.post(
        f"{API}/documents/{photo['id']}/ocr/review",
        json={"fields": {}, "decision": "verify"},
    )
    assert (review.status_code, review.json()["detail"]) == (403, NOT_YOUR_CHECK)
    assert ok(new_desk.post(f"{API}/documents/{photo['id']}/verify"))["status"] == (
        "verified"
    )


def test_staff_of_a_no_check_job_can_still_replace_their_photo(
    client, make_client, make_user, job
):
    desk = assigned_employee(client, make_client, make_user, job)
    photo = upload(desk, job, "PHOTO")
    body = ok(
        desk.post(
            f"{API}/documents/{photo['id']}/versions",
            files={"file": ("photo2.png", image(), "image/png")},
            data={"change_reason": "A clearer photo"},
        ),
        201,
    )
    assert body["current_version"] == 2


def ocr_task_id(db_session, document_id):
    return db_session.scalar(
        select(BackgroundTask.id).where(
            BackgroundTask.idempotency_key.like(f"document_ocr:{document_id}:%")
        )
    )


def ocr_notices(db_session, document_id):
    return db_session.scalars(
        select(Notification).where(
            Notification.kind == "ocr_failed",
            Notification.document_id == document_id,
        )
    ).all()


def test_old_no_check_item_is_not_read_after_its_type_gains_ocr(
    client, admin_user, job, catalogue, make_job, db_session
):
    """Review S-3: the job froze "no check", then the type was switched to
    "needs checking" and given OCR fields. The old job's upload is not read,
    and nobody is asked to check it by hand; a new job's upload is read."""
    ok(
        client.patch(
            f"{API}/document-types/{catalogue['photo'].id}",
            json={"needs_verification": True, "ocr_fields": OCR_FIELDS},
        )
    )
    old_doc = upload(client, job, "PHOTO")
    assert old_doc["status"] == "uploaded"
    assert ocr_task_id(db_session, old_doc["id"]) is None
    assert item(client, job, "PHOTO")["state"] == "received"
    notification_service.ocr_failed(
        db_session, db_session.get(Document, old_doc["id"]), 1, admin_user.id
    )
    db_session.flush()
    assert ocr_notices(db_session, old_doc["id"]) == []

    new = make_job("new")
    new_doc = upload(client, new, "PHOTO")
    assert new_doc["status"] == "processing"
    assert ocr_task_id(db_session, new_doc["id"]) is not None
    notification_service.ocr_failed(
        db_session, db_session.get(Document, new_doc["id"]), 1, admin_user.id
    )
    db_session.flush()
    assert len(ocr_notices(db_session, new_doc["id"])) == 1


def test_frozen_needs_checking_item_whose_type_is_now_no_check(
    client, catalogue, make_job, db_session
):
    """Review N-7: the job froze "needs checking"; the type is now "no
    check". The job's upload stays uploaded, is queued and is verified by
    hand."""
    set_needs_verification(client, catalogue["photo"], True)
    old = make_job("old")
    set_needs_verification(client, catalogue["photo"], False)
    photo = upload(client, old, "PHOTO")
    assert (photo["status"], photo["needs_verification"]) == ("uploaded", True)
    assert ocr_task_id(db_session, photo["id"]) is None
    assert photo["id"] in queued(client)
    assert item(client, old, "PHOTO")["state"] == "pending"
    ok(client.post(f"{API}/documents/{photo['id']}/verify"))
    assert item(client, old, "PHOTO")["state"] == "verified"


def test_extra_file_links_do_not_count_as_a_job_using_the_document(
    client, admin_user, catalogue, make_job, db_session
):
    """Review N-2, pinned: a link without a checklist item (a job's extra
    file) carries no frozen value, so it is ignored by the document-level
    rule. Here the only item using the photo belongs to a cancelled job that
    needs it checked, so that item decides, even though an open job also
    holds the file as an extra and the type is now "no check". Counting the
    extra-file link would mean falling back to the live type value, which
    the owner's per-job rule avoids."""
    set_needs_verification(client, catalogue["photo"], True)
    cancelled = make_job("cancelled")
    photo = upload(client, cancelled, "PHOTO")
    set_needs_verification(client, catalogue["photo"], False)
    open_job = make_job("open")
    db_session.add(
        JobDocument(
            job_id=open_job["id"],
            document_id=photo["id"],
            checklist_item_id=None,
            linked_by=admin_user.id,
        )
    )
    db_session.flush()
    ok(client.post(f"{API}/jobs/{cancelled['id']}/cancel", json={"reason": "Withdrew"}))
    assert doc_view(client, photo["id"])["needs_verification"] is True
