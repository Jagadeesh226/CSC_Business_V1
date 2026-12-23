"""Owner request (23 Dec 2026): a customer's saved documents go on new jobs
by themselves, still waiting for their check. All data is fake."""

import json

import pytest
from sqlalchemy import select
from test_any_document_fill import (
    CUSTOMERS,
    PASSBOOK_TEXT,
    READS,
    VOTER_TEXT,
    fake_scan,
    read_done,
    upload_read,
)
from test_document_needs_checking import (
    API,
    catalogue,  # noqa: F401
    checklist,
    image,
    item,
    ok,
    set_needs_verification,
    upload,
)

from app.models import (
    AuditLog,
    Document,
    DocumentType,
    ServiceDocumentRequirement,
    Vehicle,
    VehicleIntake,
)


def new_job(client, customer_id, catalogue, **extra):  # noqa: F811
    return ok(
        client.post(
            f"{API}/jobs",
            json={
                "customer_id": customer_id,
                "service_id": catalogue["service"].id,
                "title": "UAN activation",
                **extra,
            },
        ),
        201,
    )


def save(client, customer_id, doc_type):
    """Upload to the customer, for no job."""
    return ok(
        client.post(
            f"{API}/customers/{customer_id}/documents",
            files={"file": ("card.png", image(), "image/png")},
            data={"document_type_id": str(doc_type.id)},
        ),
        201,
    )


def need(db_session, catalogue, doc_type, multiple=False):  # noqa: F811
    db_session.add(
        ServiceDocumentRequirement(
            service_id=catalogue["service"].id,
            document_type_id=doc_type.id,
            is_required=True,
            allow_multiple=multiple,
            sort_order=50,
        )
    )
    db_session.flush()


def remove(client, job, code, document_id):
    return client.delete(
        f"{API}/jobs/{job['id']}/checklist/{item(client, job, code)['id']}"
        f"/documents/{document_id}"
    )


@pytest.fixture
def customer(make_customer):
    return make_customer(name="Jagu Fakename")


# ---------- from the new-customer form to a job ----------


def test_the_card_that_made_the_customer_is_on_their_first_job(
    client,
    db_session,
    catalogue,  # noqa: F811
):
    aadhaar = catalogue["aadhaar"]
    read_id = read_done(client, db_session, fake_scan(VOTER_TEXT))
    read = client.get(f"{READS}/{read_id}").json()
    assert read["document_type"] == "other"
    assert db_session.get(DocumentType, read["document_type_id"]).code == (
        "OTHER_DOCUMENT"
    )
    made = client.post(
        CUSTOMERS,
        json={
            "name": "Jagu Fakename",
            "document_read_id": read_id,
            "document_type_id": aadhaar.id,  # the person says what it is
        },
    )
    customer_id = ok(made, 201)["customer"]["id"]
    saved = ok(client.get(f"{CUSTOMERS}/{customer_id}/documents"))
    assert [d["document_type"]["id"] for d in saved] == [aadhaar.id]

    job = new_job(client, customer_id, catalogue)
    row = item(client, job, "AADHAAR")
    assert row["state"] == "pending"  # on the job, review still needed
    assert [(d["id"], d["from_customer"]) for d in row["documents"]] == [
        (saved[0]["id"], True)
    ]
    assert item(client, job, "PHOTO")["state"] == "missing"


def test_a_card_that_could_not_be_read_is_still_saved(client, db_session, catalogue):  # noqa: F811
    created = upload_read(client, fake_scan(PASSBOOK_TEXT))  # not read yet
    made = client.post(
        CUSTOMERS,
        json={
            "name": "Jagu Fakename",
            "document_read_id": created.json()["id"],
            "document_type_id": catalogue["aadhaar"].id,
        },
    )
    job = new_job(client, ok(made, 201)["customer"]["id"], catalogue)
    assert item(client, job, "AADHAAR")["state"] == "pending"


def test_the_chosen_type_is_checked(client, db_session, catalogue):  # noqa: F811
    read_id = read_done(client, db_session, fake_scan(VOTER_TEXT))
    old = DocumentType(code="OLD", name="Old", is_active=False)
    db_session.add(old)
    db_session.flush()

    def make(**body):
        return client.post(CUSTOMERS, json={"name": "Jagu Fakename", **body})

    assert make(document_type_id=old.id).status_code == 422  # needs a read
    assert make(document_read_id=read_id, document_type_id=old.id).status_code == 422
    assert make(document_read_id=read_id, document_type_id=999999).status_code == 404
    # Nothing was made, and the read can still be used.
    assert make(document_read_id=read_id).status_code == 201


# ---------- which document goes on ----------


def test_a_verified_document_is_preferred_then_the_newest(
    client,
    customer,
    catalogue,  # noqa: F811
):
    aadhaar = catalogue["aadhaar"]
    save(client, customer.id, aadhaar)
    newer = save(client, customer.id, aadhaar)
    job = new_job(client, customer.id, catalogue)
    assert [d["id"] for d in item(client, job, "AADHAAR")["documents"]] == [newer["id"]]
    ok(client.post(f"{API}/documents/{newer['id']}/verify"))
    save(client, customer.id, aadhaar)
    second = new_job(client, customer.id, catalogue)
    row = item(client, second, "AADHAAR")
    assert row["state"] == "verified"
    assert [d["id"] for d in row["documents"]] == [newer["id"]]


def test_unusable_documents_are_left_out(
    client,
    customer,
    make_customer,
    catalogue,  # noqa: F811
):
    aadhaar = catalogue["aadhaar"]
    archived = save(client, customer.id, aadhaar)
    ok(client.post(f"{API}/documents/{archived['id']}/archive", json={"reason": "x"}))
    rejected = save(client, customer.id, aadhaar)
    ok(client.post(f"{API}/documents/{rejected['id']}/reject", json={"reason": "x"}))
    save(client, make_customer(name="Someone Else").id, aadhaar)
    job = new_job(client, customer.id, catalogue)
    assert item(client, job, "AADHAAR")["documents"] == []


def test_one_time_papers_are_not_put_on(client, db_session, customer, catalogue):  # noqa: F811
    bill = DocumentType(code="BILL", name="Bill to pay")
    db_session.add(bill)
    db_session.flush()
    need(db_session, catalogue, bill)
    save(client, customer.id, bill)
    job = new_job(client, customer.id, catalogue)
    assert item(client, job, "BILL")["state"] == "missing"


def test_vehicle_papers_only_for_the_jobs_own_vehicle(
    client,
    db_session,
    customer,
    catalogue,  # noqa: F811
):
    rc = DocumentType(code="RC_X", name="RC", vehicle_role="registration_certificate")
    vehicles = [
        Vehicle(
            customer_id=customer.id,
            registration_number=f"GA01AB000{n}",
            registration_key=f"GA01AB000{n}",
            category="two_wheeler",
        )
        for n in (1, 2)
    ]
    db_session.add_all([rc, *vehicles])
    db_session.flush()
    need(db_session, catalogue, rc)
    doc = save(client, customer.id, rc)
    db_session.add(
        VehicleIntake(
            document_id=doc["id"],
            document_version=1,
            vehicle_id=vehicles[0].id,
            status="applied",
            check_fields=[],
            pending_changes=[],
            proposal_sealed=b"x",
        )
    )
    db_session.flush()

    def state(**extra):
        return item(client, new_job(client, customer.id, catalogue, **extra), "RC_X")[
            "state"
        ]

    assert state(vehicle_id=vehicles[0].id) == "pending"
    assert state(vehicle_id=vehicles[1].id) == "missing"
    assert state() == "missing"


def test_it_is_audited_as_automatic(client, db_session, customer, catalogue):  # noqa: F811
    doc = save(client, customer.id, catalogue["aadhaar"])
    job = new_job(client, customer.id, catalogue)
    details = db_session.scalar(
        select(AuditLog.details).where(
            AuditLog.action == "document_linked", AuditLog.entity_id == doc["id"]
        )
    )
    details = json.loads(details)
    assert details["automatic"] is True and details["job_id"] == job["id"]


# ---------- checking a document that several jobs wait for ----------


def test_one_check_counts_for_every_job_and_a_closed_job_does_not_block_it(
    employee_client,
    client,
    customer,
    catalogue,  # noqa: F811
):
    save(client, customer.id, catalogue["aadhaar"])
    first = new_job(employee_client, customer.id, catalogue)
    second = new_job(employee_client, customer.id, catalogue)
    ok(
        employee_client.post(
            f"{API}/jobs/{first['id']}/status", json={"status": "completed"}
        )
    )
    doc = item(employee_client, second, "AADHAAR")["documents"][0]
    ok(employee_client.post(f"{API}/documents/{doc['id']}/verify"))
    assert item(employee_client, second, "AADHAAR")["state"] == "verified"
    assert item(employee_client, first, "AADHAAR")["state"] == "verified"


def test_rejecting_an_unchecked_one_asks_every_job_for_a_new_one(
    employee_client,
    client,
    customer,
    catalogue,  # noqa: F811
):
    save(client, customer.id, catalogue["aadhaar"])
    jobs = [new_job(employee_client, customer.id, catalogue) for _ in range(2)]
    doc = item(employee_client, jobs[0], "AADHAAR")["documents"][0]
    ok(
        employee_client.post(
            f"{API}/documents/{doc['id']}/reject", json={"reason": "Blurred"}
        )
    )
    for job in jobs:
        assert item(employee_client, job, "AADHAAR")["state"] == "rejected"
    upload(employee_client, jobs[0], "AADHAAR")
    assert item(employee_client, jobs[0], "AADHAAR")["state"] == "pending"


# ---------- taking it off a job ----------


def test_taking_it_off_keeps_it_with_the_customer(
    employee_client,
    client,
    db_session,
    customer,
    catalogue,  # noqa: F811
):
    doc = save(client, customer.id, catalogue["aadhaar"])
    job = new_job(employee_client, customer.id, catalogue)
    other = new_job(employee_client, customer.id, catalogue)
    ok(remove(employee_client, job, "AADHAAR", doc["id"]))
    assert item(employee_client, job, "AADHAAR")["state"] == "missing"
    assert item(employee_client, other, "AADHAAR")["state"] == "pending"
    kept = db_session.get(Document, doc["id"])
    assert kept.archived_at is None and kept.status == "uploaded"
    # Its place is free for another file, and it cannot be taken off twice.
    new = upload(employee_client, job, "AADHAAR")
    assert remove(employee_client, job, "AADHAAR", doc["id"]).status_code == 404
    # A file uploaded for this job stays with it.
    assert remove(employee_client, job, "AADHAAR", new["id"]).status_code == 422
    row = checklist(employee_client, job)["items"][0]
    assert [d["from_customer"] for d in row["documents"]] == [False]


def test_taking_it_off_needs_the_job(
    make_client,
    make_user,
    client,
    customer,
    catalogue,  # noqa: F811
):
    doc = save(client, customer.id, catalogue["aadhaar"])
    job = new_job(client, customer.id, catalogue)
    stranger = make_client(make_user(role="employee"))
    url = (
        f"{API}/jobs/{job['id']}/checklist/{item(client, job, 'AADHAAR')['id']}"
        f"/documents/{doc['id']}"
    )
    assert stranger.delete(url).status_code == 404
    ok(client.post(f"{API}/jobs/{job['id']}/cancel", json={"reason": "x"}))
    assert client.delete(url).status_code == 422


def test_an_unchecked_photo_is_not_shared_between_the_two_kinds_of_job(
    client,
    customer,
    catalogue,  # noqa: F811
):
    """Received without a check on one job, it is not put on a job that needs
    it checked; checking it there could take it away from the first."""
    save(client, customer.id, catalogue["photo"])
    first = new_job(client, customer.id, catalogue)
    assert item(client, first, "PHOTO")["state"] == "received"
    set_needs_verification(client, catalogue["photo"], True)
    second = new_job(client, customer.id, catalogue)
    assert item(client, second, "PHOTO")["state"] == "missing"
