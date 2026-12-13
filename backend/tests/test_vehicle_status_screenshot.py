"""Client Phase 5: vehicle details from documents.

A vehicle status screenshot (a phone screenshot of a vehicle-search app)
proposes registration details and validity dates for one existing
vehicle; a person accepts them, field by field. Its number must be the
vehicle's number; its (starred) owner name is never used. The RC also
offers class, fuel and registration date.

Every vehicle, number and name here is FAKE. Screenshots are synthetic
(tests/ocr_samples.py) or fake OCR scripts.
"""

import importlib.util
import itertools
import json
from datetime import timedelta

import ocr_samples as s
import pytest
from flow_helpers import (
    SCREENSHOT_FIELDS,
    run_worker,
    screenshot_type,
)
from sqlalchemy import select

from app.models import AuditLog, Document, VehicleExpiry, VehicleIntake
from app.repositories.readiness_repository import business_today
from app.services import vehicle_intake
from app.services.integration import ocr_local
from app.services.integration.ocr import FieldSpec
from app.services.integration.ocr_fields import NOT_FOUND, Line, read_fields
from app.services.integration.vehicle_status_reader import (
    label_values,
    read_vehicle_status,
)

API = "/api/v1"
PNG = b"\x89PNG\r\n\x1a\n"
CAR = "KA01AB1234"
STARRED = "V****L C*****N"
_unique = itertools.count(1)
SPECS = [(key, label) for key, label in SCREENSHOT_FIELDS]


# ---------- the reader, on synthetic OCR boxes ----------


def row(label, value, y, conf=0.97, label_conf=0.99, x_value=440):
    """A label box on the left and its value box on the right."""
    boxes = [Line(label, label_conf, 30, y, 30 + 14 * len(label), y + 30)]
    if value is not None:
        boxes.append(Line(value, conf, x_value, y, x_value + 14 * len(value), y + 30))
    return boxes


def rows(*pairs, gap=70):
    out = []
    for i, (label, value) in enumerate(pairs):
        out += row(label, value, 120 + i * gap)
    return out


def test_label_value_rows_are_read():
    lines = rows(
        ("Vehicle Number", "KA01AB1234"),
        ("Owner Name", STARRED),
        ("Registering Authority", "SAMPLE RTO, KARNATAKA"),
        ("Vehicle Class", "Motor Car(LMV)"),
        ("Fuel Type", "PETROL"),
        ("Emission Norm", "BHARAT STAGE VI"),
        ("Vehicle Age", "5 Years 2 Months"),
        ("Hypothecated", "Yes"),
        ("Vehicle Status", "ACTIVE"),
        ("Registration Date", "10-Jan-2020"),
        ("Fitness Valid UpTo", "09-Jan-2035"),
        ("Tax Valid UpTo", "09-Jan-2035"),
        ("Insurance Valid UpTo", "29-Jul-2028"),
        ("PUCC Valid Upto", "15-Mar-2027"),  # "Upto": case does not matter
        ("Permit Valid UpTo", "30-Jun-2029"),
        ("National Permit Valid UpTo", "30-Jun-2027"),
    )
    found = read_vehicle_status(lines, [*SPECS, ("owner_name", "Owner")])
    assert found == {
        # Checked formats keep the engine's confidence...
        "registration_number": ("KA01AB1234", 0.97),
        "hypothecated": ("yes", 0.97),
        "registration_date": ("2020-01-10", 0.97),
        "fitness_valid_until": ("2035-01-09", 0.97),
        "tax_valid_until": ("2035-01-09", 0.97),
        "insurance_valid_until": ("2028-07-29", 0.97),
        "pucc_valid_until": ("2027-03-15", 0.97),
        "permit_valid_until": ("2029-06-30", 0.97),
        "national_permit_valid_until": ("2027-06-30", 0.97),
        # ... free text is always for a person to confirm ...
        "registering_authority": ("SAMPLE RTO, KARNATAKA", 0.79),
        "vehicle_class": ("Motor Car(LMV)", 0.79),
        "fuel_type": ("PETROL", 0.79),
        "emission_norm": ("BHARAT STAGE VI", 0.79),
        "vehicle_status": ("ACTIVE", 0.79),
        # ... and the starred owner name is never used.
        "owner_name": NOT_FOUND,
    }


def test_the_document_type_code_picks_this_reader():
    lines = rows(("Vehicle Number", "KA01AB1234"), ("Tax Valid UpTo", "09-Jan-2035"))
    found = read_fields("VEHICLE_STATUS_SCREENSHOT", lines, SPECS)
    assert found["tax_valid_until"] == ("2035-01-09", 0.97)


def test_a_wrapped_label_with_its_value_beside_the_first_line():
    lines = [
        *row("Permit Valid UpTo", "30-Jun-2029", 100),
        *row("National Permit Valid", "30-Jun-2027", 170),
        Line("UpTo", 0.99, 30, 205, 90, 235),
        *row("Fitness Valid UpTo", "31-Aug-2027", 270),
    ]
    found = read_vehicle_status(lines, SPECS)
    assert found["permit_valid_until"] == ("2029-06-30", 0.97)
    assert found["national_permit_valid_until"] == ("2027-06-30", 0.97)
    assert found["fitness_valid_until"] == ("2027-08-31", 0.97)


def test_a_wrapped_label_with_its_value_between_the_lines():
    lines = [
        Line("National Permit", 0.99, 30, 100, 240, 130),
        Line("Valid UpTo", 0.99, 30, 136, 170, 166),
        Line("30-Jun-2027", 0.95, 440, 118, 600, 148),
        *row("Fuel Type", "DIESEL", 200),
    ]
    found = read_vehicle_status(lines, SPECS)
    assert found["national_permit_valid_until"] == ("2027-06-30", 0.95)
    assert found["fuel_type"] == ("DIESEL", 0.79)


def test_ocr_noise_in_a_label_is_tolerated_but_flagged():
    lines = rows(
        ("lnsurance VaIid UpTo", "29-Jul-2028"),  # l for I, I for l
        ("FITNESS VALID UPTO", "09-Jan-2035"),  # case only: still exact
    )
    found = read_vehicle_status(lines, SPECS)
    assert found["insurance_valid_until"] == ("2028-07-29", 0.79)
    assert found["fitness_valid_until"] == ("2035-01-09", 0.97)


def test_a_label_and_its_value_in_one_box():
    lines = [
        Line("Fuel Type: PETROL", 0.96, 30, 100, 400, 130),
        Line("Tax Valid UpTo 09-Jan-2035", 0.96, 30, 170, 500, 200),
    ]
    found = read_vehicle_status(lines, SPECS)
    assert found["fuel_type"] == ("PETROL", 0.79)
    assert found["tax_valid_until"] == ("2035-01-09", 0.96)


@pytest.mark.parametrize("value", ["31-Feb-2027", "29-Jux-2028", "LTT", "NA", "-"])
def test_impossible_or_missing_dates_are_never_guessed(value):
    found = read_vehicle_status(rows(("Insurance Valid UpTo", value)), SPECS)
    assert found["insurance_valid_until"] == NOT_FOUND


def test_a_row_without_a_value_takes_nothing_from_its_neighbours():
    lines = [
        *row("Permit Valid UpTo", None, 100),
        *row("National Permit Valid UpTo", "30-Jun-2027", 150),
        *row("Owner Name", STARRED, 200),
        *row("Hypothecated", "Maybe", 250),
    ]
    found = read_vehicle_status(lines, SPECS)
    assert found["permit_valid_until"] == NOT_FOUND
    assert found["national_permit_valid_until"] == ("2027-06-30", 0.97)
    assert found["hypothecated"] == NOT_FOUND  # only Yes or No
    values = json.dumps(found)
    assert "V****L" not in values


def test_plain_lines_without_positions_are_read_in_order():
    lines = [
        Line(text, 0.95)
        for text in (
            "Vehicle Number",
            "KA01AB1234",
            "Insurance Valid UpTo",
            "29-Jul-2028",
        )
    ]
    found = read_vehicle_status(lines, SPECS)
    assert found["registration_number"] == ("KA01AB1234", 0.95)
    assert found["insurance_valid_until"] == ("2028-07-29", 0.95)


def test_an_odd_vehicle_number_is_offered_for_checking():
    found = read_vehicle_status(rows(("Vehicle Number", "ZZ99 TEST")), SPECS)
    assert found["registration_number"] == ("ZZ99TEST", 0.79)
    # A title is not a label.
    assert label_values(rows(("Vehicle Details", "KA01AB1234"))) == {}


# ---------- the real local engine, on synthetic screenshots ----------


@pytest.fixture(scope="module")
def engine():
    return ocr_local.LocalOcrProvider()


def read_shot(engine, image):
    out = engine.extract(
        s.png(image),
        "image/png",
        [FieldSpec(k, label) for k, label in SPECS],
        60,
        document_type_code="VEHICLE_STATUS_SCREENSHOT",
    )
    return {k: (f.value, f.confidence) for k, f in out.fields.items()}


def test_local_engine_reads_a_car_screenshot(engine):
    found = read_shot(engine, s.status_screenshot(s.SHOT_CAR))
    values = {k: v for k, (v, _) in found.items() if v is not None}
    assert values == {
        "registration_number": "KA01AB1234",
        "registering_authority": "SAMPLE RTO, KARNATAKA",
        "vehicle_class": "Motor Car(LMV)",
        "fuel_type": "PETROL",
        "emission_norm": "BHARAT STAGE VI",
        "hypothecated": "yes",
        "vehicle_status": "ACTIVE",
        "registration_date": "2020-01-10",
        "fitness_valid_until": "2035-01-09",
        "tax_valid_until": "2035-01-09",
        "insurance_valid_until": "2027-07-29",
        "pucc_valid_until": "2027-03-15",
    }
    assert found["insurance_valid_until"][1] >= 0.8  # offered to accept
    assert found["fuel_type"][1] <= 0.79  # free text: confirmed by a person


def test_local_engine_reads_a_wrapped_label(engine):
    found = read_shot(engine, s.status_screenshot(s.SHOT_TRUCK))
    assert found["registration_number"][0] == "KA02CD5678"
    assert found["permit_valid_until"][0] == "2029-06-30"
    assert found["national_permit_valid_until"][0] == "2027-06-30"
    assert found["hypothecated"][0] == "no"


def test_local_engine_finds_nothing_usable_on_a_blurry_screenshot(engine):
    found = read_shot(engine, s.status_screenshot(s.SHOT_CAR, blur=7))
    number, confidence = found["registration_number"]
    assert number is None or confidence < 0.8
    assert all(
        value is None or confidence < 0.8
        for key, (value, confidence) in found.items()
        if key.endswith("_valid_until")
    )


# ---------- the API ----------


def fake_shot(registration=CAR, confidence=0.97, **fields) -> bytes:
    """A fake screenshot for the fake OCR provider: each field is (value,
    confidence); the starred owner name is always on it."""
    script_fields = {
        "registration_number": [registration, confidence],
        "owner_name": [STARRED, 0.95],
    }
    script_fields.update({k: list(v) for k, v in fields.items()})
    script = {
        "fields": script_fields,
        "raw_text": "Vehicle Details",
        "n": next(_unique),
    }
    return PNG + b"FAKEOCR:" + json.dumps(script).encode()


def day(today, days):
    return (today + timedelta(days=days)).strftime("%d-%b-%Y")


@pytest.fixture
def today(db_session):
    return business_today(db_session)


@pytest.fixture
def shot_type(client):
    return screenshot_type(client)


@pytest.fixture
def priya(make_user):
    return make_user("employee", name="Priya Counter")


@pytest.fixture
def customer(make_customer):
    return make_customer(name="Ravi Kumar", phone="9876543210")


@pytest.fixture
def desk(make_client, priya):
    return make_client(priya)


@pytest.fixture
def car(desk, client, customer):
    response = desk.post(
        f"{API}/vehicles",
        json={
            "customer_id": customer.id,
            "registration_number": "KA 01 AB 1234",
            "category": "private_four_wheeler",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.fixture
def job(desk, customer, make_service):
    response = desk.post(
        f"{API}/jobs",
        json={
            "customer_id": customer.id,
            "service_id": make_service().id,
            "title": "Insurance renewal",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def upload(client, customer_id, doc_type, data, job=None, name="shot.png"):
    form = {"document_type_id": str(doc_type["id"])}
    if job is not None:
        form["job_id"] = str(job["id"])
    content_type = "application/pdf" if name.endswith(".pdf") else "image/png"
    return client.post(
        f"{API}/customers/{customer_id}/documents",
        files={"file": (name, data, content_type)},
        data=form,
    )


def uploaded(client, customer_id, doc_type, data, job=None):
    response = upload(client, customer_id, doc_type, data, job)
    assert response.status_code == 201, response.text
    return response.json()


def reading(client, document):
    response = client.get(f"{API}/documents/{document['id']}/vehicle-intake")
    assert response.status_code == 200, response.text
    return response.json()


def resolve(client, document, **body):
    return client.post(
        f"{API}/documents/{document['id']}/vehicle-intake/resolve", json=body
    )


def expiries(client, vehicle_id):
    body = client.get(f"{API}/vehicles/{vehicle_id}").json()
    return {e["expiry_type"]: e for e in body["expiries"]}


def test_the_screenshot_type_needs_no_check_but_is_read(client, shot_type):
    assert shot_type["vehicle_role"] == "vehicle_status_screenshot"
    assert shot_type["needs_verification"] is False
    assert "owner_name" not in {f["key"] for f in shot_type["ocr_fields"]}
    # Only this role may skip checking while being read (owner rule S-1).
    rc = client.post(
        f"{API}/document-types",
        json={
            "code": "RC_NO_CHECK",
            "name": "RC",
            "vehicle_role": "registration_certificate",
            "needs_verification": False,
            "ocr_fields": [{"key": "registration_number", "label": "Regn"}],
        },
    )
    assert rc.status_code == 422
    # It needs the vehicle number, like the RC.
    no_number = client.post(
        f"{API}/document-types",
        json={
            "code": "SHOT2",
            "name": "Screenshot",
            "vehicle_role": "vehicle_status_screenshot",
            "needs_verification": False,
            "ocr_fields": [{"key": "tax_valid_until", "label": "Tax"}],
        },
    )
    assert no_number.status_code == 422


def test_the_migration_defines_the_same_type():
    spec = importlib.util.spec_from_file_location(
        "phase5_migration",
        s.__file__.replace(
            "tests/ocr_samples.py",
            "migrations/versions/f4a5b6c7d8e9_vehicle_details_from_documents.py",
        ),
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.SCREENSHOT_CODE == "VEHICLE_STATUS_SCREENSHOT"
    assert [(f["key"], f["label"]) for f in module.SCREENSHOT_FIELDS] == (
        SCREENSHOT_FIELDS
    )
    assert tuple(f["key"] for f in module.SCREENSHOT_FIELDS) == (
        vehicle_intake.SCREENSHOT_FIELDS
    )


def test_only_png_or_jpeg_screenshots(desk, customer, job, shot_type, client):
    pdf = s.pdf([s.status_screenshot(s.SHOT_CAR)])
    refused = upload(desk, customer.id, shot_type, pdf, job, name="shot.pdf")
    assert refused.status_code == 422
    assert refused.json()["detail"] == (
        "A vehicle status screenshot must be a PNG or JPEG image."
    )
    document = uploaded(desk, customer.id, shot_type, fake_shot(), job)
    again = client.post(
        f"{API}/documents/{document['id']}/versions",
        files={"file": ("shot.pdf", pdf, "application/pdf")},
        data={"change_reason": "Clearer copy"},
    )
    assert again.status_code == 422


def test_dates_are_offered_and_applied_only_when_accepted(
    desk, customer, job, car, shot_type, today, db_session
):
    document = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot(
            insurance_valid_until=(day(today, 12), 0.95),
            pucc_valid_until=(day(today, 200), 0.95),
            national_permit_valid_until=(day(today, 20), 0.95),
            fuel_type=("PETROL", 0.79),
            hypothecated=("Yes", 0.95),
            vehicle_status=("ACTIVE", 0.79),
        ),
        job,
    )
    run_worker(db_session, expect=1)

    # Nothing is applied on its own.
    offered = reading(desk, document)
    assert (offered["kind"], offered["status"], offered["message"]) == (
        "vehicle_status_screenshot",
        "needs_check",
        None,
    )
    assert offered["vehicle"]["id"] == car["id"]
    assert [
        (c["key"], c["current"], c["proposed"]) for c in offered["pending_changes"]
    ] == [
        ("hypothecated", None, "yes"),
        ("insurance_valid_until", None, (today + timedelta(days=12)).isoformat()),
        ("pucc_valid_until", None, (today + timedelta(days=200)).isoformat()),
        (
            "national_permit_valid_until",
            None,
            (today + timedelta(days=20)).isoformat(),
        ),
    ]
    assert [(c["key"], c["read_value"]) for c in offered["check_fields"]] == [
        ("fuel_type", "PETROL"),
        ("vehicle_status", "ACTIVE"),
    ]
    assert expiries(desk, car["id"]) == {}
    assert desk.get(f"{API}/work-queue").json()["vehicle_readings_to_check"] == 1
    # The document itself needs no check: never in the review queue.
    assert db_session.get(Document, document["id"]).status == "uploaded"
    assert desk.get(f"{API}/review-queue").json()["total"] == 0

    # The employee takes insurance and the national permit, confirms the
    # fuel, and leaves the rest.
    done = resolve(
        desk,
        document,
        values={"fuel_type": "PETROL"},
        accept_fields=["insurance_valid_until", "national_permit_valid_until"],
    )
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "resolved"
    vehicle = desk.get(f"{API}/vehicles/{car['id']}").json()
    assert (
        vehicle["fuel_type"],
        vehicle["hypothecated"],
        vehicle["vehicle_status"],
    ) == (
        "PETROL",
        None,
        None,
    )
    dates = expiries(desk, car["id"])
    assert set(dates) == {"insurance", "national_permit"}
    assert (
        dates["national_permit"]["valid_until"]
        == (today + timedelta(days=20)).isoformat()
    )
    assert (dates["insurance"]["source"], dates["insurance"]["source_document_id"]) == (
        "document",
        document["id"],
    )
    # Reminders follow at once, national permits too.
    reminders = desk.get(f"{API}/reminders").json()["items"]
    assert sorted((r["expiry_type"], r["days_left"]) for r in reminders) == [
        ("insurance", 12),
        ("national_permit", 20),
    ]
    assert desk.get(f"{API}/work-queue").json()["vehicle_readings_to_check"] == 0
    # Audited like a date typed by hand, with field names only.
    set_dates = db_session.scalars(
        select(AuditLog).where(AuditLog.action == "vehicle_expiry_set")
    ).all()
    assert sorted(json.loads(a.details)["expiry_type"] for a in set_dates) == [
        "insurance",
        "national_permit",
    ]
    assert {json.loads(a.details)["source"] for a in set_dates} == {"document"}
    resolved = db_session.scalar(
        select(AuditLog).where(AuditLog.action == "vehicle_intake_resolved")
    )
    assert json.loads(resolved.details)["fields"] == [
        "fuel_type",
        "insurance_valid_until",
        "national_permit_valid_until",
    ]
    # The starred owner name went nowhere.
    trail = json.dumps(db_session.scalars(select(AuditLog.details)).all())
    assert STARRED not in trail and STARRED not in json.dumps(offered)
    assert desk.get(f"{API}/vehicles/{car['id']}").json()["owner_name"] is None
    # Finished: nothing more to do.
    assert resolve(desk, document, accept_changes=True).status_code == 422


def test_existing_values_change_only_when_accepted(
    desk, customer, job, car, shot_type, today, db_session
):
    renewed = (today + timedelta(days=360)).isoformat()
    desk.put(
        f"{API}/vehicles/{car['id']}/expiries/insurance", json={"valid_until": renewed}
    )
    desk.patch(f"{API}/vehicles/{car['id']}", json={"vehicle_status": "ACTIVE"})
    document = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot(
            insurance_valid_until=(day(today, 5), 0.95),  # an old policy
            vehicle_status=("SUSPENDED", 0.79),
        ),
        job,
    )
    run_worker(db_session, expect=1)
    offered = reading(desk, document)
    assert [(c["key"], c["current"]) for c in offered["pending_changes"]] == [
        ("insurance_valid_until", renewed)
    ]
    # A confirmed value over an existing one needs accepting too.
    refused = resolve(desk, document, values={"vehicle_status": "SUSPENDED"})
    assert refused.status_code == 422
    assert "accept" in refused.json()["detail"]
    # Keeping everything is a choice.
    kept = resolve(desk, document, accept_changes=False)
    assert kept.status_code == 200, kept.text
    assert expiries(desk, car["id"])["insurance"]["valid_until"] == renewed
    assert desk.get(f"{API}/vehicles/{car['id']}").json()["vehicle_status"] == "ACTIVE"


def test_accepting_everything_replaces_and_keeps_the_history(
    desk, customer, job, car, shot_type, today, db_session
):
    old = (today + timedelta(days=40)).isoformat()
    desk.put(f"{API}/vehicles/{car['id']}/expiries/tax", json={"valid_until": old})
    document = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot(
            tax_valid_until=(day(today, 400), 0.93),
            registration_date=("10-Jan-2020", 0.93),
        ),
        job,
    )
    run_worker(db_session, expect=1)
    assert resolve(desk, document, accept_changes=True).status_code == 200
    history = desk.get(f"{API}/vehicles/{car['id']}/expiries/tax/history").json()
    assert [h["valid_until"] for h in history["items"]] == [
        (today + timedelta(days=400)).isoformat(),
        old,
    ]
    assert desk.get(f"{API}/vehicles/{car['id']}").json()["registration_date"] == (
        "2020-01-10"
    )


def test_another_vehicles_screenshot_is_refused(
    client, desk, customer, job, car, shot_type, today, db_session
):
    document = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot("KA03EF9012", insurance_valid_until=(day(today, 10), 0.95)),
        job,
    )
    run_worker(db_session, expect=1)
    seen = reading(desk, document)
    assert (seen["status"], seen["vehicle"]) == ("mismatch", None)
    assert "KA03EF9012" in seen["message"]
    assert desk.get(f"{API}/work-queue").json()["vehicle_readings_to_check"] == 0
    for body in ({"accept_changes": True}, {"values": {"registration_number": CAR}}):
        refused = resolve(desk, document, **body)
        assert refused.status_code == 422
        assert refused.json()["detail"] == seen["message"]
    assert expiries(client, car["id"]) == {}
    assert db_session.scalars(select(VehicleExpiry)).all() == []


def test_the_jobs_vehicle_decides(
    desk, customer, car, shot_type, make_service, today, db_session
):
    other = desk.post(
        f"{API}/vehicles",
        json={
            "customer_id": customer.id,
            "registration_number": "KA02CD5678",
            "category": "commercial",
        },
    ).json()
    job = desk.post(
        f"{API}/jobs",
        json={
            "customer_id": customer.id,
            "service_id": make_service().id,
            "title": "Permit renewal",
            "vehicle_id": other["id"],
        },
    ).json()
    # The customer's car, but this job is for the truck.
    wrong = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot(CAR, tax_valid_until=(day(today, 90), 0.95)),
        job,
    )
    run_worker(db_session, expect=1)
    assert reading(desk, wrong)["status"] == "mismatch"
    right = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot("KA 02 CD 5678", tax_valid_until=(day(today, 90), 0.95)),
        job,
    )
    run_worker(db_session, expect=1)
    assert reading(desk, right)["vehicle"]["id"] == other["id"]
    assert resolve(desk, right, accept_changes=True).status_code == 200
    assert set(expiries(desk, other["id"])) == {"tax"}
    assert expiries(desk, car["id"]) == {}


def test_a_renumbered_vehicle_no_longer_matches(
    client, desk, customer, job, car, shot_type, today, db_session
):
    document = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot(insurance_valid_until=(day(today, 10), 0.95)),
        job,
    )
    run_worker(db_session, expect=1)
    client.patch(
        f"{API}/vehicles/{car['id']}", json={"registration_number": "KA01AB9999"}
    )
    refused = resolve(desk, document, accept_changes=True)
    assert refused.status_code == 422
    assert "KA01AB1234" in refused.json()["detail"]
    assert expiries(client, car["id"]) == {}


def test_an_unsure_vehicle_number_waits_for_the_person(
    desk, customer, job, car, shot_type, today, db_session
):
    document = uploaded(
        desk,
        customer.id,
        shot_type,
        # The engine was unsure of the number.
        fake_shot("KA01AB12B4", 0.5, insurance_valid_until=(day(today, 10), 0.95)),
        job,
    )
    run_worker(db_session, expect=1)
    seen = reading(desk, document)
    assert seen["status"] == "needs_check"
    assert seen["vehicle"] is None
    assert [c["key"] for c in seen["check_fields"]] == ["registration_number"]
    # What was read confidently is already offered.
    assert [(c["key"], c["current"]) for c in seen["pending_changes"]] == [
        ("insurance_valid_until", None)
    ]
    # Typing some other number does not make it this vehicle's screenshot.
    typo = resolve(desk, document, values={"registration_number": "KA05XY1111"})
    assert typo.status_code == 422
    assert expiries(desk, car["id"]) == {}
    done = resolve(
        desk,
        document,
        values={"registration_number": "KA 01 AB 1234"},
        accept_changes=True,
    )
    assert done.status_code == 200, done.text
    assert set(expiries(desk, car["id"])) == {"insurance"}


def test_unusable_requests_are_refused(
    desk, customer, job, car, shot_type, today, db_session
):
    document = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot(
            insurance_valid_until=(day(today, 10), 0.95),
            fitness_valid_until=(day(today, 300), 0.6),  # unsure: typed
        ),
        job,
    )
    run_worker(db_session, expect=1)
    for body in (
        {"accept_fields": ["tax_valid_until"]},  # nothing offered for it
        {"accept_fields": ["owner_name"]},
        {"values": {"insurance_valid_until": "2027-01-01"}},  # not waiting
        {"values": {"fitness_valid_until": "31-02-2027"}},  # no such day
        {"values": {"fitness_valid_until": "soon"}},
    ):
        assert resolve(desk, document, **body).status_code == 422, body
    good = resolve(desk, document, values={"fitness_valid_until": "30-09-2027"})
    assert good.status_code == 200, good.text
    assert expiries(desk, car["id"])["fitness"]["valid_until"] == "2027-09-30"
    assert "insurance" not in expiries(desk, car["id"])  # not accepted


def test_strangers_see_nothing(
    desk, customer, job, car, shot_type, today, make_user, make_client, db_session
):
    document = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot(insurance_valid_until=(day(today, 10), 0.95)),
        job,
    )
    run_worker(db_session, expect=1)
    stranger = make_client(make_user("employee"))
    assert (
        stranger.get(f"{API}/documents/{document['id']}/vehicle-intake").status_code
        == 404
    )
    assert resolve(stranger, document, accept_changes=True).status_code == 404
    assert expiries(desk, car["id"]) == {}


def test_nothing_is_read_for_a_cancelled_job(
    client, desk, customer, job, car, shot_type, today, db_session
):
    document = uploaded(
        desk,
        customer.id,
        shot_type,
        fake_shot(insurance_valid_until=(day(today, 10), 0.95)),
        job,
    )
    client.post(f"{API}/jobs/{job['id']}/cancel", json={"reason": "Withdrew"})
    run_worker(db_session, expect=1)
    assert (
        db_session.scalars(
            select(VehicleIntake).where(VehicleIntake.document_id == document["id"])
        ).all()
        == []
    )


# ---------- end to end with the real local engine ----------


def test_local_engine_screenshot_end_to_end(
    desk, customer, job, car, shot_type, db_session, monkeypatch, caplog
):
    """OCR_PROVIDER=local: a synthetic screenshot of the (fake) car goes
    through upload, the worker and the reading; the person accepts it."""
    monkeypatch.setenv("OCR_PROVIDER", "local")
    document = uploaded(
        desk, customer.id, shot_type, s.png(s.status_screenshot(s.SHOT_CAR)), job
    )
    run_worker(db_session, expect=1)
    seen = reading(desk, document)
    assert (seen["status"], seen["vehicle"]["id"]) == ("needs_check", car["id"])
    assert [c["key"] for c in seen["pending_changes"]] == [
        "hypothecated",
        "registration_date",
        "fitness_valid_until",
        "tax_valid_until",
        "insurance_valid_until",
        "pucc_valid_until",
    ]
    assert {c["key"] for c in seen["check_fields"]} == {
        "registering_authority",
        "vehicle_class",
        "fuel_type",
        "emission_norm",
        "vehicle_status",
    }
    done = resolve(
        desk,
        document,
        accept_changes=True,
        values={c["key"]: c["read_value"] for c in seen["check_fields"]},
    )
    assert done.status_code == 200, done.text
    vehicle = desk.get(f"{API}/vehicles/{car['id']}").json()
    assert vehicle["vehicle_class"] == "Motor Car(LMV)"
    assert vehicle["registering_authority"] == "SAMPLE RTO, KARNATAKA"
    assert vehicle["hypothecated"] is True
    assert vehicle["registration_date"] == "2020-01-10"
    assert {e["expiry_type"]: e["valid_until"] for e in vehicle["expiries"]} == {
        "fitness": "2035-01-09",
        "tax": "2035-01-09",
        "insurance": "2027-07-29",
        "pucc": "2027-03-15",
    }
    assert "A***A" not in caplog.text and "A***A" not in json.dumps(seen)


def test_local_engine_other_vehicles_screenshot_is_a_mismatch(
    desk, customer, job, car, shot_type, db_session, monkeypatch
):
    monkeypatch.setenv("OCR_PROVIDER", "local")
    document = uploaded(
        desk, customer.id, shot_type, s.png(s.status_screenshot(s.SHOT_OTHER)), job
    )
    run_worker(db_session, expect=1)
    seen = reading(desk, document)
    assert seen["status"] == "mismatch"
    assert resolve(desk, document, accept_changes=True).status_code == 422
    assert expiries(desk, car["id"]) == {}


# ---------- the RC's new details ----------


def test_rc_reader_finds_fuel_and_registration_date():
    lines = [
        Line("Regn. No: KA01AB1234", 0.97),
        Line("Fuel Used: PETROL/CNG", 0.96),
        Line("Date of Registration: 10-01-2020", 0.96),
    ]
    found = read_fields(
        "RC",
        lines,
        [
            ("registration_number", "Regn"),
            ("fuel_type", "Fuel"),
            ("registration_date", "Regn date"),
        ],
    )
    assert found["fuel_type"] == ("PETROL/CNG", 0.79)
    assert found["registration_date"] == ("2020-01-10", 0.96)


def test_local_engine_reads_the_rcs_registration_date(engine):
    out = engine.extract(
        s.png(s.rc_card()),
        "image/png",
        [FieldSpec("registration_date", "Registration date")],
        60,
        document_type_code="RC",
    )
    assert out.fields["registration_date"].value == "2020-01-10"


def test_rc_offers_class_fuel_and_registration_date(
    client, desk, customer, job, db_session
):
    rc_type = client.post(
        f"{API}/document-types",
        json={
            "code": "RC",
            "name": "Registration certificate",
            "vehicle_role": "registration_certificate",
            "ocr_fields": [
                {"key": "registration_number", "label": "Registration no."},
                {"key": "vehicle_class", "label": "Vehicle class"},
                {"key": "fuel_type", "label": "Fuel"},
                {"key": "registration_date", "label": "Registration date"},
            ],
        },
    ).json()
    script = {
        "fields": {
            "registration_number": ["KA 01 AB 1234", 0.98],
            "vehicle_class": ["M-CYCLE/SCOOTER", 0.9],
            "fuel_type": ["PETROL", 0.79],  # free text: always confirmed
            "registration_date": ["10-01-2020", 0.95],
        },
        "n": next(_unique),
    }
    document = uploaded(
        desk, customer.id, rc_type, PNG + b"FAKEOCR:" + json.dumps(script).encode(), job
    )
    run_worker(db_session, expect=1)
    seen = reading(desk, document)
    assert seen["kind"] == "registration_certificate"
    assert [(c["key"], c["read_value"]) for c in seen["check_fields"]] == [
        ("fuel_type", "PETROL")
    ]
    vehicle_id = seen["vehicle"]["id"]
    vehicle = desk.get(f"{API}/vehicles/{vehicle_id}").json()
    assert (vehicle["vehicle_class"], vehicle["category"]) == (
        "M-CYCLE/SCOOTER",
        "two_wheeler",
    )
    assert (vehicle["registration_date"], vehicle["fuel_type"]) == ("2020-01-10", None)
    assert resolve(desk, document, values={"fuel_type": "PETROL"}).status_code == 200
    assert desk.get(f"{API}/vehicles/{vehicle_id}").json()["fuel_type"] == "PETROL"


def test_staff_can_correct_the_details_by_hand(desk, car):
    response = desk.patch(
        f"{API}/vehicles/{car['id']}",
        json={
            "fuel_type": "DIESEL",
            "hypothecated": False,
            "registration_date": "2019-05-04",
            "emission_norm": "BHARAT STAGE IV",
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["fuel_type"], body["hypothecated"], body["registration_date"]) == (
        "DIESEL",
        False,
        "2019-05-04",
    )
    cleared = desk.patch(f"{API}/vehicles/{car['id']}", json={"fuel_type": None})
    assert cleared.json()["fuel_type"] is None
