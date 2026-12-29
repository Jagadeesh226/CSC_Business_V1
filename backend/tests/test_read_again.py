"""Round 32: papers that still wait for their check are read again when the
reader improves. Never what a person confirmed, never a vehicle.

The fake reader gets a new version and other answers, as a better set of
rules would give for the same file. Every value is FAKE.
"""

import json

import pytest
from flow_helpers import run_worker
from sqlalchemy import func, select

from app.core.storage import unseal
from app.models import (
    AuditLog,
    BackgroundTask,
    Document,
    DocumentType,
    OcrResult,
    Vehicle,
    VehicleIntake,
)
from app.services.integration import ocr as ocr_provider
from app.workers import ocr_handler

API = "/api/v1"
PNG = b"\x89PNG\r\n\x1a\n"
CHASSIS = "MA3FJEB1S00123456"
ENGINE = "K12MN1234567"
REG = "GA07AB1234"


def scan(raw_text="", **fields) -> bytes:
    script = {"fields": {k: list(v) for k, v in fields.items()}, "raw_text": raw_text}
    return PNG + b"FAKEOCR:" + json.dumps(script).encode()


@pytest.fixture
def better(monkeypatch):
    """``better(answers)``: from now on the reader is version 2 and gives
    ``answers`` (bytes as from ``scan``) for every file."""
    real = ocr_provider.FakeOcrProvider.extract

    def switch(answers: bytes):
        def extract(self, data, *args, **kwargs):
            return real(self, answers, *args, **kwargs)

        monkeypatch.setattr(ocr_provider.FakeOcrProvider, "version", "2")
        monkeypatch.setattr(ocr_provider.FakeOcrProvider, "extract", extract)

    return switch


@pytest.fixture
def customer(make_customer):
    return make_customer(name="Ravi Testcase", phone="9000000001")


def make_type(db_session, code, *keys, role=None):
    found = DocumentType(
        code=code,
        name=code.title(),
        vehicle_role=role,
        ocr_fields=[{"key": k, "label": k.replace("_", " ")} for k in keys],
    )
    db_session.add(found)
    db_session.flush()
    return found


@pytest.fixture
def licence(db_session):
    return make_type(db_session, "DRIVING_LICENCE", "name", "valid_until")


def upload(client, customer, doc_type, data):
    response = client.post(
        f"{API}/customers/{customer.id}/documents",
        files={"file": ("a.png", data, "image/png")},
        data={"document_type_id": str(doc_type.id)},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def ocr(client, document_id):
    body = client.get(f"{API}/documents/{document_id}/ocr").json()
    return body, {f["key"]: f["value"] for f in body["fields"]}


def result_of(db_session, document_id) -> OcrResult:
    return db_session.scalar(
        select(OcrResult)
        .where(OcrResult.document_id == document_id)
        .execution_options(populate_existing=True)
    )


def renewals(db_session) -> list[BackgroundTask]:
    return db_session.scalars(
        select(BackgroundTask)
        .where(BackgroundTask.idempotency_key.like("%:again:%"))
        .order_by(BackgroundTask.id)
        .execution_options(populate_existing=True)
    ).all()


OLD = scan(name=("ISSUED BY", 0.79), valid_until=("2019-03-05", 0.98))
NEW = scan(name=("RAVI TESTCASE", 0.79), valid_until=("2039-03-04", 0.95))


@pytest.fixture
def waiting(client, db_session, customer, licence):
    """A licence read by the old rules, waiting for its check."""
    document_id = upload(client, customer, licence, OLD)
    run_worker(db_session, expect=1)
    return document_id


def test_a_waiting_document_is_read_again(client, db_session, waiting, better):
    better(NEW)
    run_worker(db_session, expect=1)  # the worker finds it by itself
    body, values = ocr(client, waiting)
    assert values == {"name": "RAVI TESTCASE", "valid_until": "2039-03-04"}
    assert body["document_status"] == "needs_review"
    assert body["reviewed_at"] is None
    assert result_of(db_session, waiting).provider_version == "2"
    # On record like every reading: the names of the fields, no values.
    log = db_session.scalars(
        select(AuditLog.details)
        .where(AuditLog.action == "document_ocr_completed")
        .order_by(AuditLog.id)
    ).all()
    assert [json.loads(entry).get("again") for entry in log] == [None, True]
    assert "RAVI" not in log[-1]
    # Once is enough.
    run_worker(db_session, expect=0)
    assert len(renewals(db_session)) == 1


def test_the_document_never_leaves_its_place_in_the_check(
    client, db_session, waiting, better
):
    better(NEW)
    assert ocr_handler.renew_old_readings(db_session) == 1
    # Queued, not read yet: the old values are there and can be checked.
    body, values = ocr(client, waiting)
    assert (body["document_status"], body["ocr_status"]) == (
        "needs_review",
        "completed",
    )
    assert values["valid_until"] == "2019-03-05"


def test_the_same_reader_reads_nothing_again(db_session, waiting):
    assert ocr_handler.renew_old_readings(db_session) == 0
    run_worker(db_session, expect=0)


def check(client, document_id, decision, **fields):
    extra = {} if decision == "verify" else {"reason": "Not readable"}
    response = client.post(
        f"{API}/documents/{document_id}/ocr/review",
        json={"fields": fields, "decision": decision, **extra},
    )
    assert response.status_code == 200, response.text


@pytest.mark.parametrize("decision", ["verify", "reject"])
def test_what_a_person_checked_is_never_read_again(
    client, db_session, waiting, better, decision
):
    check(client, waiting, decision, name="R TESTCASE", valid_until="2038-01-01")
    before = result_of(db_session, waiting)
    kept = (before.provider_version, before.extraction_sealed, before.review_sealed)
    better(NEW)
    assert ocr_handler.renew_old_readings(db_session) == 0
    run_worker(db_session, expect=0)
    after = result_of(db_session, waiting)
    assert (after.provider_version, after.extraction_sealed, after.review_sealed) == (
        kept
    )


def test_checked_while_the_new_reading_waited(client, db_session, waiting, better):
    better(NEW)
    assert ocr_handler.renew_old_readings(db_session) == 1
    check(client, waiting, "verify", name="R TESTCASE", valid_until="2038-01-01")
    run_worker(db_session, expect=1)
    assert renewals(db_session)[0].result == {"skipped": "stale"}
    body, _ = ocr(client, waiting)
    assert {f["key"]: f["reviewed_value"] for f in body["fields"]} == {
        "name": "R TESTCASE",
        "valid_until": "2038-01-01",
    }
    assert result_of(db_session, waiting).provider_version == "1"


def test_archived_and_replaced_documents_are_left(
    client, db_session, customer, licence, waiting, better
):
    db_session.get(Document, waiting).archived_at = func.now()
    db_session.commit()
    better(NEW)
    assert ocr_handler.renew_old_readings(db_session) == 0


@pytest.mark.parametrize("problem", ["unsupported", "temporary"])
def test_when_it_cannot_be_read_again_the_old_reading_stays(
    client, db_session, waiting, better, problem
):
    better(PNG + b"FAKEOCR:" + json.dumps({"error": problem}).encode())
    # A busy reader is tried again, three times in all.
    for _ in range(3 if problem == "temporary" else 1):
        run_worker(db_session, expect=1)
    body, values = ocr(client, waiting)
    assert (body["document_status"], body["ocr_status"]) == (
        "needs_review",
        "completed",
    )
    assert values["name"] == "ISSUED BY"
    [task] = renewals(db_session)
    assert task.status == ("failed" if problem == "temporary" else "succeeded")
    run_worker(db_session, expect=0)  # and not for ever


def test_one_at_a_time_and_only_when_nothing_else_waits(
    client, db_session, customer, licence, better
):
    old = [upload(client, customer, licence, OLD + bytes([i])) for i in range(3)]
    run_worker(db_session, expect=3)
    better(NEW)
    fresh = upload(client, customer, licence, OLD + b"fresh")
    assert ocr_handler.renew_old_readings(db_session) == 0  # the new one first
    db_session.execute(BackgroundTask.__table__.update().values(status="succeeded"))
    assert ocr_handler.renew_old_readings(db_session) == 1
    assert ocr_handler.renew_old_readings(db_session) == 0
    [task] = renewals(db_session)
    assert task.payload == {"document_id": old[0], "version": 1, "again": True}
    assert fresh not in old


def test_the_fields_of_the_type_today_and_the_customer_forms_own(
    client, db_session, customer, licence, better
):
    """The double box goes from waiting checks too; what the new-customer
    form read besides the type's fields stays."""
    document_id = upload(
        client,
        customer,
        licence,
        scan(name=("A", 0.7), valid_until=("2030-01-01", 0.9)),
    )
    run_worker(db_session, expect=1)
    result = result_of(db_session, document_id)
    context = ocr_handler.sealed_context(document_id, 1, "extraction")
    from app.core.storage import seal

    result.field_specs = [
        *result.field_specs,
        {"key": "mobile", "label": "Mobile number", "sensitive": False},
        {"key": "second_date", "label": "Second date", "sensitive": False},
    ]
    result.confidences = {**result.confidences, "mobile": 0.9, "second_date": None}
    result.extraction_sealed = seal(
        json.dumps({"fields": {"mobile": "9876543210"}, "raw_text": ""}).encode(),
        context,
    )
    db_session.commit()
    better(NEW)
    run_worker(db_session, expect=1)
    _, values = ocr(client, document_id)
    assert values == {
        "name": "RAVI TESTCASE",
        "valid_until": "2039-03-04",
        "mobile": "9876543210",
    }


# ---------- the vehicle's papers ----------


def intake_of(db_session, document_id) -> VehicleIntake:
    return db_session.scalar(
        select(VehicleIntake)
        .where(VehicleIntake.document_id == document_id)
        .execution_options(populate_existing=True)
    )


@pytest.fixture
def car(client, customer):
    response = client.post(
        f"{API}/vehicles",
        json={
            "customer_id": customer.id,
            "registration_number": REG,
            "category": "private_four_wheeler",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.fixture
def policy(db_session):
    return make_type(
        db_session,
        "INSURANCE_POLICY",
        "registration_number",
        "insurance_valid_until",
        role="insurance",
    )


def policy_scan(day):
    return scan(
        registration_number=(REG, 0.96),
        valid_until=(day, 0.95),
        insurance_valid_until=(day, 0.95),
    )


def offered(client, document_id):
    return client.get(f"{API}/documents/{document_id}/vehicle-intake").json()


def test_a_waiting_policy_offers_the_right_date(
    client, db_session, customer, car, policy, better
):
    document_id = upload(client, customer, policy, policy_scan("2026-01-02"))
    run_worker(db_session, expect=1)
    better(policy_scan("2027-01-01"))
    run_worker(db_session, expect=1)
    reading = offered(client, document_id)
    assert (reading["status"], reading["pending_changes"]) == (
        "needs_check",
        [{"key": "insurance_valid_until", "current": None, "proposed": "2027-01-01"}],
    )
    assert reading["vehicle"]["id"] == car["id"]


def test_a_date_somebody_accepted_stays(
    client, db_session, customer, car, policy, better
):
    document_id = upload(client, customer, policy, policy_scan("2026-01-02"))
    run_worker(db_session, expect=1)
    response = client.post(
        f"{API}/documents/{document_id}/vehicle-intake/resolve",
        json={"accept_changes": True},
    )
    assert response.status_code == 200, response.text
    better(policy_scan("2027-01-01"))
    run_worker(db_session, expect=1)  # the document itself still waits
    assert offered(client, document_id)["status"] == "resolved"
    vehicle = client.get(f"{API}/vehicles/{car['id']}").json()
    assert "2026-01-02" in json.dumps(vehicle)
    assert "2027-01-01" not in json.dumps(vehicle)


@pytest.fixture
def rc(db_session):
    return make_type(
        db_session,
        "RC",
        "registration_number",
        "owner_name",
        "chassis_number",
        "engine_number",
        role="registration_certificate",
    )


def test_a_waiting_rc_shows_the_right_numbers_and_makes_no_vehicle(
    client, db_session, customer, rc, better
):
    document_id = upload(
        client,
        customer,
        rc,
        scan(
            registration_number=(REG, 0.6),
            chassis_number=("OWNER SERIAL", 0.79),
            engine_number=("NUMBER", 0.79),
        ),
    )
    run_worker(db_session, expect=1)
    better(
        scan(
            registration_number=(REG, 0.97),
            chassis_number=(CHASSIS, 0.96),
            engine_number=(ENGINE, 0.79),
        )
    )
    run_worker(db_session, expect=1)
    _, values = ocr(client, document_id)
    assert (values["chassis_number"], values["engine_number"]) == (CHASSIS, ENGINE)
    # Read well enough to add the vehicle by itself, but this paper came
    # days ago: a person confirms its number first.
    assert db_session.scalar(select(func.count()).select_from(Vehicle)) == 0
    reading = offered(client, document_id)
    assert (reading["status"], reading["vehicle"]) == ("needs_check", None)
    assert {c["key"]: c["read_value"] for c in reading["check_fields"]} == {
        "registration_number": REG,
        "engine_number": ENGINE,
    }
    response = client.post(
        f"{API}/documents/{document_id}/vehicle-intake/resolve",
        json={"values": {"registration_number": REG, "engine_number": ENGINE}},
    )
    assert response.status_code == 200, response.text
    [vehicle] = db_session.scalars(select(Vehicle)).all()
    assert vehicle.registration_number == REG
    intake = intake_of(db_session, document_id)
    assert intake.status == "resolved"


def test_an_rc_that_filled_a_vehicle_leaves_it_alone(
    client, db_session, customer, rc, better
):
    document_id = upload(
        client,
        customer,
        rc,
        scan(registration_number=(REG, 0.97), owner_name=("RAVI TESTCASE", 0.7)),
    )
    run_worker(db_session, expect=1)
    before = intake_of(db_session, document_id)
    kept = (before.id, before.status, before.vehicle_id, before.proposal_sealed)
    assert before.vehicle_id is not None
    better(
        scan(registration_number=("GA07ZZ9999", 0.97), chassis_number=(CHASSIS, 0.96))
    )
    run_worker(db_session, expect=1)
    after = intake_of(db_session, document_id)
    assert (after.id, after.status, after.vehicle_id, after.proposal_sealed) == kept
    [vehicle] = db_session.scalars(
        select(Vehicle).execution_options(populate_existing=True)
    ).all()
    assert vehicle.registration_number == REG
    assert offered(client, document_id)["vehicle"]["registration_number"] == REG
    # The document's own check does show the new reading.
    assert ocr(client, document_id)[1]["chassis_number"] == CHASSIS


def test_the_new_reading_is_stored_sealed(client, db_session, waiting, better):
    better(NEW)
    run_worker(db_session, expect=1)
    result = result_of(db_session, waiting)
    assert b"RAVI" not in bytes(result.extraction_sealed)
    context = ocr_handler.sealed_context(waiting, 1, "extraction")
    opened = json.loads(unseal(result.extraction_sealed, context))
    assert opened["fields"]["name"] == "RAVI TESTCASE"


def test_the_worker_looks_for_old_readings():
    import inspect

    source = inspect.getsource(ocr_handler)
    assert "registry.register_maintenance(renew_old_readings)" in source
