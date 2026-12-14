"""Client request (14 Dec 2026): fill the customer form from ANY document,
and the add-vehicle form from a vehicle document read before the vehicle
exists; insurance, PUC, permit, fitness and tax documents propose their
validity date for an existing vehicle like the status screenshot.

Every name, number, address and date here is FAKE. Images are synthetic
(tests/ocr_samples.py, Pillow); other tests use the fake OCR provider with
fake text, which runs the real recognition and readers.
"""

import importlib.util
import json
from datetime import timedelta
from pathlib import Path

import ocr_samples as s
import pytest
from alembic.operations import Operations
from alembic.runtime.migration import MigrationContext
from flow_helpers import run_worker, screenshot_type
from sqlalchemy import func, select, text, update

from app.models import (
    AuditLog,
    BackgroundTask,
    Document,
    DocumentRead,
    DocumentType,
    OcrResult,
    Vehicle,
    VehicleExpiry,
    VehicleIntake,
)
from app.services import document_read_service
from app.services.integration import document_kind as kinds
from app.services.integration import ocr_fields as f
from app.services.integration.ocr_fields import NOT_FOUND, Line
from app.services.integration.ocr_validators import verhoeff_digit
from app.workers import document_read_handler
from app.workers.registry import TaskInfo

API = "/api/v1"
READS = f"{API}/document-reads"
CUSTOMERS = f"{API}/customers"
VEHICLES = f"{API}/vehicles"
PNG = b"\x89PNG\r\n\x1a\n"
FAKE_AADHAAR = "2345 6789 012" + verhoeff_digit("23456789012")
STARRED = "V****L C*****N"
MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "b8c9d0e1f2a3_fill_forms_from_any_document.py"
)


def lines(*texts, conf=0.95):
    return kinds.lines_from_text("\n".join(texts), conf)


# ---------- synthetic documents (fake text) ----------

AADHAAR_TEXT = (
    "GOVERNMENT OF INDIA",
    "Asha Testcase",
    "DOB: 14/08/1991",
    "FEMALE",
    FAKE_AADHAAR,
)
PAN_TEXT = (
    "INCOME TAX DEPARTMENT GOVT. OF INDIA",
    "Permanent Account Number Card",
    "ABCPV1234K",
    "Name",
    "ASHA TESTCASE",
    "Father's Name",
    "RAMESH TESTCASE",
    "Date of Birth",
    "14/08/1991",
)
DL_TEXT = (
    "Indian Union Driving Licence",
    "Issued by Karnataka",
    "DL No: KA01 20190001234",
    "Name: Asha Testcase",
    "Date of Birth: 14-08-1991",
    "Address: 12 2nd Cross, Test Layout",
    "Testpur 560001",
    "Valid Till: 04-03-2039",
)
VOTER_TEXT = (
    "ELECTION COMMISSION OF INDIA",
    "IDENTITY CARD",
    "EPIC No TST1234567",
    "Name: Ravi Testcase",
    "Gender: Male",
    "Date of Birth: 01-01-1990",
)
PASSBOOK_TEXT = (
    "TEST CO-OPERATIVE BANK",
    "Account No: 912010012345678",
    "IFSC: TEST0001234",
    "Name: Ravi Testcase",
    "Address: 5 Main Road",
    "Testpur 560002",
    "Mobile: +91 98765-43210",
    "Email: ravi.test@example.com",
)
BILL_TEXT = (
    "TEST ELECTRICITY SUPPLY COMPANY",
    "Consumer No: 1234567890",
    "Name: Ravi Testcase",
    "Address: 5 Main Road",
    "Testpur 560002",
    "Amount Payable: 1,234.50",
)
LETTER_TEXT = (
    "To whom it may concern",
    "This is a test letter about Aadhaar seeding.",
    "Phone 98450 12345",
)
RC_TEXT = (
    "Certificate of Registration",
    "Regn. No: KA01AB1234",
    "Owner Name: Asha Testcase",
    "Chassis No: MA3FJEB1S00123456",
    "Engine No: K12MN1234567",
    "Vehicle Class: MOTOR CAR (LMV)",
    "Fuel: PETROL",
    "Regn. Date: 10-01-2020",
    "Emission Norms: BHARAT STAGE VI",
)
INSURANCE_TEXT = (
    "TEST GENERAL INSURANCE CO",
    "Certificate of Insurance cum Policy Schedule",
    "Policy No: TST1234567890",
    "Registration No: KA01AB1234",
    "Chassis No: MA3FJEB1S00123456",
    "Period of Insurance: 01-02-2026 to 31-01-2027",
)
PUC_TEXT = (
    "POLLUTION UNDER CONTROL CERTIFICATE",
    "Registration No: KA01AB1234",
    "CO %: 0.2 HC ppm: 120",
    "Valid Upto: 15-06-2027",
)
PERMIT_TEXT = (
    "TEST STATE TRANSPORT DEPARTMENT",
    "Permit No: TS2026/123",
    "Registration No: KA01AB1234",
    "Valid Upto: 30-09-2030",
)
FITNESS_TEXT = (
    "CERTIFICATE OF FITNESS",
    "Form 38",
    "Registration No: KA01AB1234",
    "Fitness Valid Upto: 09-01-2035",
)
TAX_TEXT = (
    "ROAD TAX RECEIPT",
    "Registration No: KA01AB1234",
    "Tax Paid Upto: 31-03-2027",
    "Amount: 1200",
)
SCREENSHOT_TEXT = (
    "VEHICLE SEARCH (TEST APP)",
    "Vehicle Number: KA01AB1234",
    f"Owner Name: {STARRED}",
    "Fuel Type: PETROL",
    "Fitness Valid UpTo: 09-Jan-2035",
    "Insurance Valid UpTo: 29-Jul-2028",
    "PUCC Valid UpTo: 15-Jun-2027",
    "Tax Valid UpTo: 31-Mar-2030",
)


# ---------- recognising the document ----------


@pytest.mark.parametrize(
    "texts, expected",
    [
        (AADHAAR_TEXT, "AADHAAR"),
        (PAN_TEXT, "PAN"),
        (DL_TEXT, "DRIVING_LICENCE"),
        (VOTER_TEXT, None),
        (PASSBOOK_TEXT, None),
        (BILL_TEXT, None),
        # One mention of a word is not enough evidence.
        (LETTER_TEXT, None),
        ((), None),
    ],
)
def test_person_documents_are_recognised(texts, expected):
    assert kinds.classify(lines(*texts), kinds.PERSON) == expected


@pytest.mark.parametrize(
    "texts, expected",
    [
        (RC_TEXT, "RC"),
        (INSURANCE_TEXT, "INSURANCE_POLICY"),
        (PUC_TEXT, "PUC"),
        (PERMIT_TEXT, "PERMIT"),
        (FITNESS_TEXT, "FITNESS"),
        (TAX_TEXT, "TAX"),
        (SCREENSHOT_TEXT, "VEHICLE_STATUS_SCREENSHOT"),
        (BILL_TEXT, None),
        (DL_TEXT, None),
    ],
)
def test_vehicle_documents_are_recognised(texts, expected):
    assert kinds.classify(lines(*texts), kinds.VEHICLE) == expected


def test_each_form_only_recognises_its_own_documents():
    assert kinds.classify(lines(*RC_TEXT), kinds.PERSON) is None
    assert kinds.classify(lines(*PAN_TEXT), kinds.VEHICLE) is None


def test_a_decoded_secure_qr_means_aadhaar():
    from types import SimpleNamespace

    qr = SimpleNamespace(aadhaar_last4=None)
    assert kinds.classify(lines("Asha Testcase"), kinds.PERSON, qr) == "AADHAAR"


@pytest.mark.parametrize(
    "code, parsed",
    [
        ("FORM:person", ("person", None)),
        ("FORM:vehicle", ("vehicle", None)),
        ("FORM:person:DRIVING_LICENCE", ("person", "DRIVING_LICENCE")),
        ("FORM:vehicle:RC", ("vehicle", "RC")),
        ("FORM:person:OTHER", ("person", "OTHER")),
        ("FORM:robot", None),
        ("FORM:person:NOPE", None),
        ("AADHAAR", None),
        (None, None),
    ],
)
def test_form_codes(code, parsed):
    assert kinds.parse_form_code(code) == parsed


# ---------- the generic person reader ----------


@pytest.mark.parametrize(
    "text",
    [
        "Mobile: 9876543210",
        "Mobile No. +91 98765 43210",
        "Ph: +91-98765-43210",
        "Contact: 098765 43210",
        "Phone: 0091 9876543210",
        "Mob 987-654-3210",
    ],
)
def test_labelled_mobile_numbers_in_their_usual_forms(text):
    assert f.mobile_number(lines(text)) == ("9876543210", 0.95)


def test_an_unlabelled_mobile_number_is_flagged():
    assert f.mobile_number(lines("Ravi Testcase", "98765 43210")) == (
        "9876543210",
        0.79,
    )


@pytest.mark.parametrize(
    "text",
    [
        FAKE_AADHAAR,  # an Aadhaar number
        "9876 5432 1012",  # 12 digits that start like a mobile number
        "VID: 9123 4567 8901 2345",
        "Aadhaar No: 9876543210",  # labelled as something else
        "Account No: 9876543210",
        "A/c 9876543210",
        "Policy No 9876543210",
        "ABCPV1234K",  # a PAN
        "Testpur 560001",  # a PIN code
        "080 2345 6789",  # a landline with its STD code
        "080-23456789",
        "DOB: 14/08/1991",
        "Consumer No: 9876543210",
        "12345678901",  # 11 digits
        "5876543210",  # starts with 5
    ],
)
def test_no_false_mobile_numbers(text):
    assert f.mobile_number(lines(text)) == NOT_FOUND


def test_two_different_mobile_numbers_are_flagged():
    found = f.mobile_number(lines("Mobile: 9876543210", "Alt Mobile: 9123456780"))
    assert found[1] == 0.79


def test_email_addresses():
    assert f.email_address(lines("Email: Ravi.Test@Example.com")) == (
        "ravi.test@example.com",
        0.95,
    )
    assert f.email_address(lines("write to ravi.test@example.com")) == (
        "ravi.test@example.com",
        0.79,
    )
    # The issuer's help desk is not the person's address.
    assert f.email_address(lines("help@uidai.gov.in", "info@test.nic.in")) == (
        NOT_FOUND
    )
    assert f.email_address(lines("no address here @ all")) == NOT_FOUND


def test_generic_person_reader_on_an_unknown_document():
    found = kinds.read_form(
        None, kinds.PERSON, lines(*PASSBOOK_TEXT), list(kinds.PERSON_FIELDS)
    )
    assert found == {
        "name": ("Ravi Testcase", 0.79),
        "address": ("5 Main Road Testpur 560002", 0.79),
        "date_of_birth": NOT_FOUND,
        "gender": NOT_FOUND,
        "mobile": ("9876543210", 0.95),
        "email": ("ravi.test@example.com", 0.95),
    }


def test_generic_reader_gender_and_dates():
    voter = kinds.read_form(
        None, kinds.PERSON, lines(*VOTER_TEXT), list(kinds.PERSON_FIELDS)
    )
    assert voter["gender"] == ("male", 0.79)
    assert voter["date_of_birth"] == ("1990-01-01", 0.95)
    assert voter["name"] == ("Ravi Testcase", 0.79)
    sex = kinds.read_form(
        None,
        kinds.PERSON,
        lines("Name: Asha Testcase", "Sex: F", "Year of Birth: 1991"),
        list(kinds.PERSON_FIELDS),
    )
    assert sex["gender"] == ("female", 0.79)
    assert sex["date_of_birth"] == ("1991", 0.79)  # a year only: as read
    hindi = kinds.read_form(
        None, kinds.PERSON, lines("महिला / FEMALE"), [("gender", "Gender")]
    )
    assert hindi["gender"] == ("female", 0.79)


def test_nothing_is_invented():
    found = kinds.read_form(
        None,
        kinds.PERSON,
        lines("Asha Testcase", "12 2nd Cross", "14/08/1991"),
        list(kinds.PERSON_FIELDS),
    )
    # No labels: no name, address or date of birth is guessed.
    assert set(found.values()) == {NOT_FOUND}


@pytest.mark.parametrize(
    "texts, mode",
    [
        (DL_TEXT, kinds.PERSON),
        (PASSBOOK_TEXT, kinds.PERSON),
        (AADHAAR_TEXT, kinds.PERSON),
        (RC_TEXT, kinds.VEHICLE),
        (SCREENSHOT_TEXT, kinds.VEHICLE),
    ],
)
def test_free_text_is_never_confident(texts, mode):
    found = kinds.read_form(
        kinds.classify(lines(*texts), mode),
        mode,
        lines(*texts),
        list(kinds.FORM_FIELDS[mode]),
    )
    for key in (
        "name",
        "address",
        "gender",
        "owner_name",
        "vehicle_class",
        "fuel_type",
        "engine_number",
        "emission_norm",
    ):
        if found.get(key, NOT_FOUND) != NOT_FOUND:
            assert found[key][1] <= 0.79, key


def test_known_cards_use_their_own_readers_and_pan_has_no_address():
    dl = kinds.read_form(
        "DRIVING_LICENCE",
        kinds.PERSON,
        lines(*DL_TEXT),
        [*kinds.PERSON_FIELDS, ("licence_number", "Licence")],
    )
    assert dl["name"] == ("Asha Testcase", 0.79)
    assert dl["date_of_birth"] == ("1991-08-14", 0.95)
    assert dl["address"] == ("12 2nd Cross, Test Layout Testpur 560001", 0.79)
    assert dl["licence_number"] == ("KA01 20190001234", 0.95)
    pan = kinds.read_form(
        "PAN",
        kinds.PERSON,
        lines(*PAN_TEXT, "Address: 1 Nowhere Road"),
        list(kinds.PERSON_FIELDS),
    )
    assert pan["name"] == ("ASHA TESTCASE", 0.79)
    assert pan["address"] == NOT_FOUND


# ---------- vehicle documents ----------


def vehicle_read(texts):
    found = kinds.read_form(
        kinds.classify(lines(*texts), kinds.VEHICLE),
        kinds.VEHICLE,
        lines(*texts),
        list(kinds.VEHICLE_FIELDS),
    )
    return {k: v for k, v in found.items() if v != NOT_FOUND}


def test_vehicle_form_from_an_rc():
    assert vehicle_read(RC_TEXT) == {
        "registration_number": ("KA01AB1234", 0.95),
        "owner_name": ("Asha Testcase", 0.79),
        "chassis_number": ("MA3FJEB1S00123456", 0.95),
        "engine_number": ("K12MN1234567", 0.79),
        "vehicle_class": ("MOTOR CAR (LMV)", 0.79),
        "fuel_type": ("PETROL", 0.79),
        "registration_date": ("2020-01-10", 0.95),
        "emission_norm": ("BHARAT STAGE VI", 0.79),
    }


@pytest.mark.parametrize(
    "texts, expected",
    [
        (
            INSURANCE_TEXT,
            {
                "registration_number": ("KA01AB1234", 0.95),
                "chassis_number": ("MA3FJEB1S00123456", 0.95),
                # No "valid till" label: the latest date, flagged.
                "insurance_valid_until": ("2027-01-31", 0.79),
            },
        ),
        (
            PUC_TEXT,
            {
                "registration_number": ("KA01AB1234", 0.95),
                "pucc_valid_until": ("2027-06-15", 0.95),
            },
        ),
        (
            PERMIT_TEXT,
            {
                "registration_number": ("KA01AB1234", 0.95),
                "permit_valid_until": ("2030-09-30", 0.95),
            },
        ),
        (
            (*PERMIT_TEXT, "National Permit"),
            {
                "registration_number": ("KA01AB1234", 0.95),
                "national_permit_valid_until": ("2030-09-30", 0.95),
            },
        ),
        (
            FITNESS_TEXT,
            {
                "registration_number": ("KA01AB1234", 0.95),
                "fitness_valid_until": ("2035-01-09", 0.95),
            },
        ),
        (
            TAX_TEXT,
            {
                "registration_number": ("KA01AB1234", 0.95),
                "tax_valid_until": ("2027-03-31", 0.95),
            },
        ),
    ],
)
def test_vehicle_form_from_other_vehicle_documents(texts, expected):
    assert vehicle_read(texts) == expected


def test_vehicle_form_from_a_screenshot_never_gives_the_owner_name():
    found = vehicle_read(SCREENSHOT_TEXT)
    assert "owner_name" not in found
    assert found == {
        "registration_number": ("KA01AB1234", 0.95),
        "fuel_type": ("PETROL", 0.79),
        "fitness_valid_until": ("2035-01-09", 0.95),
        "insurance_valid_until": ("2028-07-29", 0.95),
        "pucc_valid_until": ("2027-06-15", 0.95),
        "tax_valid_until": ("2030-03-31", 0.95),
    }


def test_the_vehicle_form_has_no_phone():
    assert not any("phone" in k or "mobile" in k for k, _ in kinds.VEHICLE_FIELDS)


def test_new_readers_are_found_by_their_catalogue_codes():
    for code, canonical in (
        ("FITNESS_CERTIFICATE", "FITNESS"),
        ("vehicle permit", "PERMIT"),
        ("ROAD_TAX", "TAX"),
    ):
        assert f.canonical_type(code) == canonical
    found = f.read_fields(
        "FITNESS_CERTIFICATE", lines(*FITNESS_TEXT), [("valid_until", "Valid")]
    )
    assert found == {"valid_until": ("2035-01-09", 0.95)}


# ---------- the API: fixtures and helpers ----------


def fake_scan(texts=(), **script) -> bytes:
    script.setdefault("raw_text", "\n".join(texts))
    return PNG + b"FAKEOCR:" + json.dumps(script).encode()


def other_type(db_session) -> DocumentType:
    """The migration seeds it; tests that empty the catalogue remove it."""
    found = db_session.scalar(
        select(DocumentType).where(DocumentType.code == "OTHER_DOCUMENT")
    )
    if found is None:
        found = DocumentType(
            code="OTHER_DOCUMENT",
            name="Other document",
            ocr_fields=[],
            needs_verification=False,
        )
        db_session.add(found)
        db_session.flush()
    return found


@pytest.fixture
def types(db_session, client):
    dl = DocumentType(
        code="DL",  # an alias: the licence reader is still chosen
        name="Driving licence",
        sensitivity="sensitive",
        ocr_fields=[
            {"key": "licence_number", "label": "Licence number", "sensitive": True},
            {"key": "name", "label": "Name"},
            {"key": "valid_until", "label": "Valid until"},
        ],
    )
    aadhaar = DocumentType(
        code="AADHAAR",
        name="Aadhaar card",
        sensitivity="sensitive",
        ocr_fields=[
            {"key": "aadhaar_number", "label": "Aadhaar number", "sensitive": True},
            {"key": "name", "label": "Name"},
        ],
    )
    rc = DocumentType(
        code="RC_TEST",
        name="Registration certificate",
        sensitivity="sensitive",
        vehicle_role="registration_certificate",
        ocr_fields=[
            {"key": "registration_number", "label": "Registration no."},
            {"key": "owner_name", "label": "Owner"},
            {"key": "chassis_number", "label": "Chassis no.", "sensitive": True},
        ],
    )
    insurance = DocumentType(
        code="INSURANCE",
        name="Vehicle insurance",
        ocr_fields=[
            {"key": "policy_number", "label": "Policy number"},
            {"key": "valid_until", "label": "Valid until"},
        ],
    )
    db_session.add_all([dl, aadhaar, rc, insurance])
    db_session.flush()
    return {
        "dl": dl,
        "aadhaar": aadhaar,
        "rc": rc,
        "insurance": insurance,
        "other": other_type(db_session),
        "screenshot": screenshot_type(client),
    }


def upload_read(c, data, kind=None):
    return c.post(
        READS,
        files={"file": ("doc.png", data, "image/png")},
        data={} if kind is None else {"document_type": kind},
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


def read_done(c, db_session, data, kind=None):
    created = upload_read(c, data, kind)
    assert created.status_code == 202, created.text
    run_read(db_session, created.json()["id"])
    return created.json()["id"]


def values(body: dict) -> dict:
    return {k: v["value"] for k, v in body.items() if v is not None}


def actions(db_session, entity_type=None):
    stmt = select(AuditLog.action).order_by(AuditLog.id)
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)
    return db_session.scalars(stmt).all()


# ---------- customer form: any document ----------


def test_any_document_is_read_by_default_and_recognised(client, db_session, types):
    created = upload_read(client, fake_scan(DL_TEXT))  # no document_type: auto
    assert created.status_code == 202, created.text
    read_id = created.json()["id"]
    pending = client.get(f"{READS}/{read_id}").json()
    assert pending["document_type"] == "auto"
    assert "vehicle_fields" not in pending
    run_read(db_session, read_id)
    body = client.get(f"{READS}/{read_id}").json()
    assert body["document_type"] == "driving_licence"
    assert body["status"] == "done"
    assert "vehicle_fields" not in body
    assert values(body["fields"]) == {
        "name": "Asha Testcase",
        "address": "12 2nd Cross, Test Layout Testpur 560001",
        "date_of_birth": "1991-08-14",
    }
    # Not found: left out of the response (older clients see no change).
    assert "mobile" not in body["fields"] and "email" not in body["fields"]
    read = db_session.get(DocumentRead, read_id)
    assert read.detected_type == "driving_licence"
    assert read.document_type_id == types["dl"].id
    completed = db_session.scalars(
        select(AuditLog.details).where(AuditLog.action == "document_read_ocr_completed")
    ).all()
    assert "driving_licence" in json.dumps(completed)


def test_an_unknown_document_gives_contact_details(client, db_session, types):
    read_id = read_done(client, db_session, fake_scan(PASSBOOK_TEXT), "auto")
    body = client.get(f"{READS}/{read_id}").json()
    assert body["document_type"] == "other"
    assert body["fields"]["mobile"] == {"value": "9876543210", "confidence": 0.95}
    assert body["fields"]["email"] == {
        "value": "ravi.test@example.com",
        "confidence": 0.95,
    }
    assert body["fields"]["name"] == {"value": "Ravi Testcase", "confidence": 0.79}
    assert db_session.get(DocumentRead, read_id).document_type_id == types["other"].id
    # Nothing read goes into the audit log.
    trail = json.dumps(db_session.scalars(select(AuditLog.details)).all())
    assert "9876543210" not in trail and "Testcase" not in trail


def test_an_auto_read_of_an_aadhaar_says_so(client, db_session, types):
    read_id = read_done(client, db_session, fake_scan(AADHAAR_TEXT))
    body = client.get(f"{READS}/{read_id}").json()
    assert body["document_type"] == "aadhaar"
    assert values(body["fields"]) == {
        "name": "Asha Testcase",
        "date_of_birth": "1991-08-14",
        "gender": "female",
    }


def test_a_named_kind_is_not_recognised_again(client, db_session, types):
    read_id = read_done(client, db_session, fake_scan(AADHAAR_TEXT), "other")
    body = client.get(f"{READS}/{read_id}").json()
    assert body["document_type"] == "other"
    # The generic reader only: the unlabelled name is not taken.
    assert values(body["fields"]) == {"date_of_birth": "1991-08-14", "gender": "female"}


def test_creating_the_customer_files_it_under_the_recognised_type(
    client, db_session, types
):
    read_id = read_done(client, db_session, fake_scan(DL_TEXT))
    response = client.post(
        CUSTOMERS,
        json={"name": "Asha Testcase", "document_read_id": read_id},
    )
    assert response.status_code == 201, response.text
    customer_id = response.json()["customer"]["id"]
    [document] = db_session.scalars(
        select(Document).where(Document.customer_id == customer_id)
    ).all()
    assert document.document_type_id == types["dl"].id
    assert document.status == "needs_review"
    result = db_session.scalar(
        select(OcrResult).where(OcrResult.document_id == document.id)
    )
    # The type's own fields, plus the form's (not every type's).
    keys = [s["key"] for s in result.field_specs]
    assert keys[:3] == ["licence_number", "name", "valid_until"]
    assert "aadhaar_number" not in keys
    ocr = client.get(f"{API}/documents/{document.id}/ocr").json()
    read_values = {x["key"]: x["value"] for x in ocr["fields"]}
    assert read_values["licence_number"] == "KA01 20190001234"
    assert read_values["valid_until"] == "2039-03-04"


def test_an_unknown_document_is_kept_as_other_document(client, db_session, types):
    read_id = read_done(client, db_session, fake_scan(BILL_TEXT))
    customer = client.post(
        CUSTOMERS, json={"name": "Ravi Testcase", "document_read_id": read_id}
    ).json()["customer"]
    document = db_session.scalar(
        select(Document).where(Document.customer_id == customer["id"])
    )
    assert document.document_type_id == types["other"].id
    assert document.status == "uploaded"  # no check, no OCR to wait for
    assert (
        db_session.scalar(select(OcrResult).where(OcrResult.document_id == document.id))
        is None
    )


def test_a_pdf_can_be_read(client, db_session, types):
    data = s.pdf([s.dl_card()])
    created = client.post(
        READS, files={"file": ("doc.pdf", data, "application/pdf")}, data={}
    )
    assert created.status_code == 202, created.text


def test_a_vehicle_read_cannot_make_a_customer(client, db_session, types):
    read_id = read_done(client, db_session, fake_scan(RC_TEXT), "vehicle")
    response = client.post(
        CUSTOMERS, json={"name": "Wrong Form", "document_read_id": read_id}
    )
    assert response.status_code == 422
    assert "vehicle" in response.json()["detail"]
    assert db_session.get(DocumentRead, read_id).consumed_at is None


def test_without_the_other_type_an_auto_read_is_refused(client, db_session, types):
    types["other"].is_active = False
    db_session.flush()
    response = upload_read(client, fake_scan(DL_TEXT))
    assert response.status_code == 422
    assert "Other document" in response.json()["detail"]


def test_unused_auto_reads_go_after_a_day(client, db_session, types):
    from app.core.storage import get_storage

    read_id = read_done(client, db_session, fake_scan(PASSBOOK_TEXT))
    vehicle_read_id = read_done(client, db_session, fake_scan(RC_TEXT), "vehicle")
    keys = [
        db_session.get(DocumentRead, i).storage_key for i in (read_id, vehicle_read_id)
    ]
    db_session.execute(
        update(DocumentRead)
        .where(DocumentRead.id.in_([read_id, vehicle_read_id]))
        .values(created_at=func.now() - timedelta(hours=25))
    )
    db_session.flush()
    assert document_read_service.delete_expired(db_session) == 2
    assert not any(get_storage().exists(k) for k in keys)


def test_real_engine_reads_a_synthetic_licence_end_to_end(
    client, db_session, types, monkeypatch
):
    """The local OCR engine on a Pillow-drawn licence with FAKE values:
    recognised and read, then filed under the licence type."""
    monkeypatch.setenv("OCR_PROVIDER", "local")
    read_id = read_done(client, db_session, s.png(s.dl_card()))
    body = client.get(f"{READS}/{read_id}").json()
    assert body["document_type"] == "driving_licence"
    assert body["fields"]["name"] == {"value": "Asha Verma", "confidence": 0.79}
    assert body["fields"]["date_of_birth"]["value"] == "1991-08-14"
    customer = client.post(
        CUSTOMERS, json={"name": "Asha Verma", "document_read_id": read_id}
    ).json()["customer"]
    document = db_session.scalar(
        select(Document).where(Document.customer_id == customer["id"])
    )
    assert document.document_type_id == types["dl"].id


def test_real_engine_recognises_a_synthetic_rc(types):
    from app.services.integration import ocr_local
    from app.services.integration.ocr import FieldSpec

    out = ocr_local.LocalOcrProvider().extract(
        s.png(s.rc_card()),
        "image/png",
        [FieldSpec(k, label) for k, label in kinds.VEHICLE_FIELDS],
        60,
        document_type_code=kinds.form_code(kinds.VEHICLE),
    )
    assert out.detected_type == "RC"
    assert out.fields["registration_number"].value == s.FAKE_REG
    assert out.fields["chassis_number"].value == s.FAKE_CHASSIS


# ---------- vehicle form ----------


@pytest.fixture
def customer(make_customer):
    return make_customer(name="Ravi Testcase", phone="9876500011")


def new_vehicle(c, customer_id, read_id=None, **extra):
    body = {
        "customer_id": customer_id,
        "registration_number": "KA 01 AB 1234",
        "category": "private_four_wheeler",
        **extra,
    }
    if read_id is not None:
        body["document_read_id"] = read_id
    return c.post(VEHICLES, json=body)


def test_a_vehicle_read_gives_the_vehicle_fields(client, db_session, types):
    read_id = read_done(client, db_session, fake_scan(RC_TEXT), "vehicle")
    body = client.get(f"{READS}/{read_id}").json()
    assert body["document_type"] == "rc"
    assert body["fields"] == {
        "name": None,
        "address": None,
        "date_of_birth": None,
        "gender": None,
    }
    assert values(body["vehicle_fields"]) == {
        "registration_number": "KA01AB1234",
        "owner_name": "Asha Testcase",
        "chassis_number": "MA3FJEB1S00123456",
        "engine_number": "K12MN1234567",
        "vehicle_class": "MOTOR CAR (LMV)",
        "fuel_type": "PETROL",
        "registration_date": "2020-01-10",
        "emission_norm": "BHARAT STAGE VI",
    }
    assert db_session.get(DocumentRead, read_id).document_type_id == types["rc"].id


def test_a_pending_vehicle_read_shows_empty_vehicle_fields(client, types):
    created = upload_read(client, fake_scan(PUC_TEXT), "vehicle").json()
    body = client.get(f"{READS}/{created['id']}").json()
    assert body["document_type"] == "vehicle"
    assert set(body["vehicle_fields"].values()) == {None}


def test_a_screenshot_read_never_keeps_the_owner_name(client, db_session, types):
    data = fake_scan(
        SCREENSHOT_TEXT,
        # Even if a reader returned it, it is dropped.
        fields={
            "registration_number": ["KA01AB1234", 0.97],
            "owner_name": [STARRED, 0.9],
            "insurance_valid_until": ["29-Jul-2028", 0.97],
        },
        document_type="VEHICLE_STATUS_SCREENSHOT",
    )
    read_id = read_done(client, db_session, data, "vehicle")
    body = client.get(f"{READS}/{read_id}").json()
    assert body["document_type"] == "vehicle_status_screenshot"
    assert body["vehicle_fields"]["owner_name"] is None
    assert body["vehicle_fields"]["insurance_valid_until"]["value"] == "2028-07-29"
    stored = document_read_service.extracted_values(
        db_session.get(DocumentRead, read_id)
    )
    assert "owner_name" not in stored["fields"]
    assert STARRED not in stored["raw_text"]


def test_creating_a_vehicle_from_its_rc(
    client, employee_client, employee_user, db_session, types, customer
):
    read_id = read_done(employee_client, db_session, fake_scan(RC_TEXT), "vehicle")
    response = new_vehicle(
        employee_client,
        customer.id,
        read_id,
        owner_name="Asha Testcase",
        chassis_number="MA3FJEB1S00123456",
        expiries={"insurance": "2027-01-31"},
    )
    assert response.status_code == 201, response.text
    vehicle = response.json()
    assert vehicle["assigned_to"]["id"] == employee_user.id
    # Only what the person sent: nothing copied from the reading.
    assert vehicle["engine_number"] is None and vehicle["vehicle_class"] is None
    [document] = db_session.scalars(
        select(Document).where(Document.customer_id == customer.id)
    ).all()
    assert document.document_type_id == types["rc"].id
    read = db_session.get(DocumentRead, read_id)
    assert (read.vehicle_id, read.document_id, read.customer_id) == (
        vehicle["id"],
        document.id,
        customer.id,
    )
    intake = db_session.scalar(
        select(VehicleIntake).where(VehicleIntake.document_id == document.id)
    )
    assert (intake.kind, intake.status, intake.vehicle_id) == (
        "registration_certificate",
        "resolved",
        vehicle["id"],
    )
    # Not in the readings queue: the person filled the form from it.
    shown = client.get(f"{API}/documents/{document.id}/vehicle-intake")
    assert shown.json()["status"] == "resolved"
    [expiry] = db_session.scalars(
        select(VehicleExpiry).where(VehicleExpiry.vehicle_id == vehicle["id"])
    ).all()
    # The RC has no insurance date: typed by the person.
    assert (expiry.expiry_type, expiry.source, expiry.source_document_id) == (
        "insurance",
        "manual",
        None,
    )
    assert "document_read_attached" in actions(db_session, "document_read")
    assert "vehicle_expiry_set" in actions(db_session, "vehicle")


def test_expiries_kept_from_the_document_are_marked_as_read(
    client, db_session, types, customer
):
    read_id = read_done(client, db_session, fake_scan(SCREENSHOT_TEXT), "vehicle")
    response = new_vehicle(
        client,
        customer.id,
        read_id,
        expiries={
            "insurance": "2028-07-29",  # as read
            "pucc": "2027-06-15",  # as read
            "fitness": "2036-01-09",  # changed by the person
            "permit": "2030-01-01",  # not on the document
        },
    )
    assert response.status_code == 201, response.text
    vehicle = response.json()
    document = db_session.scalar(
        select(Document).where(Document.customer_id == customer.id)
    )
    assert document.document_type_id == types["screenshot"]["id"]
    assert document.status == "uploaded"  # the screenshot needs no check
    rows = {
        e.expiry_type: (e.source, e.source_document_id, e.valid_until.isoformat())
        for e in db_session.scalars(
            select(VehicleExpiry).where(VehicleExpiry.vehicle_id == vehicle["id"])
        )
    }
    assert rows == {
        "insurance": ("document", document.id, "2028-07-29"),
        "pucc": ("document", document.id, "2027-06-15"),
        "fitness": ("manual", None, "2036-01-09"),
        "permit": ("manual", None, "2030-01-01"),
    }
    assert {e["expiry_type"] for e in vehicle["expiries"]} == set(rows)


def test_sending_the_vehicle_twice_makes_one_vehicle(
    client, db_session, types, customer
):
    read_id = read_done(client, db_session, fake_scan(RC_TEXT), "vehicle")
    first = new_vehicle(client, customer.id, read_id)
    assert first.status_code == 201, first.text
    again = new_vehicle(client, customer.id, read_id)
    assert again.status_code == 201
    assert again.json()["id"] == first.json()["id"]
    assert (
        db_session.scalar(
            select(func.count())
            .select_from(Vehicle)
            .where(Vehicle.customer_id == customer.id)
        )
        == 1
    )
    assert (
        db_session.scalar(
            select(func.count())
            .select_from(Document)
            .where(Document.customer_id == customer.id)
        )
        == 1
    )
    # Used for this vehicle: not for another one.
    other = new_vehicle(
        client, customer.id, read_id, registration_number="KA 01 AB 9999"
    )
    assert other.status_code == 409


def test_another_persons_read_cannot_add_a_vehicle(
    client, employee_client, db_session, types, customer
):
    read_id = read_done(client, db_session, fake_scan(RC_TEXT), "vehicle")  # admin's
    response = new_vehicle(employee_client, customer.id, read_id)
    assert response.status_code == 404
    assert db_session.get(DocumentRead, read_id).consumed_at is None
    assert db_session.scalar(select(func.count()).select_from(Vehicle)) == 0
    assert "document_read_access_denied" in actions(db_session, "document_read")
    assert new_vehicle(employee_client, customer.id, 999999).status_code == 404


def test_a_customer_read_cannot_add_a_vehicle(client, db_session, types, customer):
    read_id = read_done(client, db_session, fake_scan(DL_TEXT))
    response = new_vehicle(client, customer.id, read_id)
    assert response.status_code == 422
    assert db_session.get(DocumentRead, read_id).consumed_at is None


def test_an_expired_read_cannot_add_a_vehicle(client, db_session, types, customer):
    read_id = read_done(client, db_session, fake_scan(RC_TEXT), "vehicle")
    db_session.execute(
        update(DocumentRead)
        .where(DocumentRead.id == read_id)
        .values(created_at=func.now() - timedelta(hours=25))
    )
    db_session.flush()
    db_session.expire_all()
    assert new_vehicle(client, customer.id, read_id).status_code == 404


def test_a_refused_vehicle_does_not_use_the_read(
    client, db_session, types, customer, make_customer
):
    taken = new_vehicle(client, make_customer(name="Someone Else").id)
    assert taken.status_code == 201
    read_id = read_done(client, db_session, fake_scan(RC_TEXT), "vehicle")
    refused = new_vehicle(client, customer.id, read_id)
    assert refused.status_code == 409
    assert db_session.get(DocumentRead, read_id).consumed_at is None


def test_a_vehicle_from_a_pending_read_is_read_by_the_document_ocr(
    client, db_session, types, customer
):
    """Not read yet: the document goes to the normal OCR, whose vehicle
    reading then finds this vehicle by its number."""
    data = fake_scan(
        RC_TEXT,
        fields={
            "registration_number": ["KA01AB1234", 0.97],
            "chassis_number": ["MA3FJEB1S00123456", 0.97],
        },
    )
    created = upload_read(client, data, "rc").json()
    response = new_vehicle(client, customer.id, created["id"])
    assert response.status_code == 201, response.text
    document = db_session.scalar(
        select(Document).where(Document.customer_id == customer.id)
    )
    assert document.document_type_id == types["rc"].id
    assert document.status == "processing"
    # The read's own task (now skipped) and the document's OCR.
    run_worker(db_session, expect=2)
    intake = db_session.scalar(
        select(VehicleIntake).where(VehicleIntake.document_id == document.id)
    )
    assert intake.vehicle_id == response.json()["id"]


def test_expiries_without_a_read(client, db_session, customer):
    response = new_vehicle(client, customer.id, expiries={"tax": "2030-03-31"})
    assert response.status_code == 201, response.text
    [expiry] = response.json()["expiries"]
    assert (expiry["expiry_type"], expiry["source"]) == ("tax", "manual")
    bad = new_vehicle(
        client,
        customer.id,
        registration_number="KA 02 AB 1234",
        expiries={"lunch": "2030-03-31"},
    )
    assert bad.status_code == 422


# ---------- an existing vehicle: insurance, PUC, ... propose their date ----------


def test_insurance_uploaded_for_the_vehicle_proposes_its_date(
    client, db_session, types, customer
):
    car = new_vehicle(client, customer.id).json()
    data = fake_scan(
        fields={
            "policy_number": ["TST1234567890", 0.79],
            "registration_number": ["KA01AB1234", 0.96],
            "valid_until": ["31/01/2027", 0.95],
        },
        raw_text="TEST INSURANCE",
    )
    document = client.post(
        f"{CUSTOMERS}/{customer.id}/documents",
        files={"file": ("policy.png", data, "image/png")},
        data={"document_type_id": str(types["insurance"].id)},
    )
    assert document.status_code == 201, document.text
    document = document.json()
    run_worker(db_session, expect=1)
    reading = client.get(f"{API}/documents/{document['id']}/vehicle-intake").json()
    assert reading["kind"] == "insurance"
    assert reading["status"] == "needs_check"
    assert reading["vehicle"]["id"] == car["id"]
    assert reading["pending_changes"] == [
        {"key": "insurance_valid_until", "current": None, "proposed": "2027-01-31"}
    ]
    # The document's own OCR result keeps only its type's fields.
    result = db_session.scalar(
        select(OcrResult).where(OcrResult.document_id == document["id"])
    )
    assert [s["key"] for s in result.field_specs] == ["policy_number", "valid_until"]
    resolved = client.post(
        f"{API}/documents/{document['id']}/vehicle-intake/resolve",
        json={"accept_changes": True},
    )
    assert resolved.status_code == 200, resolved.text
    expiry = db_session.scalar(
        select(VehicleExpiry).where(
            VehicleExpiry.vehicle_id == car["id"], VehicleExpiry.is_current
        )
    )
    assert (expiry.expiry_type, expiry.source, expiry.source_document_id) == (
        "insurance",
        "document",
        document["id"],
    )


def test_a_puc_for_no_known_vehicle_is_a_mismatch(client, db_session, customer):
    puc = DocumentType(
        code="PUCC",
        name="PUC certificate",
        needs_verification=False,  # still read: it proposes a date
        ocr_fields=[{"key": "valid_until", "label": "Valid until"}],
    )
    db_session.add(puc)
    db_session.flush()
    data = fake_scan(
        fields={
            "registration_number": ["KA01ZZ9999", 0.96],
            "valid_until": ["15/06/2027", 0.95],
        },
    )
    document = client.post(
        f"{CUSTOMERS}/{customer.id}/documents",
        files={"file": ("puc.png", data, "image/png")},
        data={"document_type_id": str(puc.id)},
    ).json()
    run_worker(db_session, expect=1)
    reading = client.get(f"{API}/documents/{document['id']}/vehicle-intake").json()
    assert (reading["kind"], reading["status"]) == ("puc", "mismatch")
    assert "this document" in reading["message"]


# ---------- migration ----------


def test_migration_downgrades_with_new_reads_and_upgrades_again(
    client, db_session, types, customer
):
    spec = importlib.util.spec_from_file_location("any_document_fill", MIGRATION)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    read_done(client, db_session, fake_scan(PASSBOOK_TEXT))
    used = read_done(client, db_session, fake_scan(RC_TEXT), "vehicle")
    assert new_vehicle(client, customer.id, used).status_code == 201
    db_session.flush()
    connection = db_session.connection()
    # Inside this test's transaction (rolled back afterwards).
    with Operations.context(MigrationContext.configure(connection)):
        migration.downgrade()
    assert connection.execute(text("SELECT count(*) FROM document_reads")).scalar() == 0
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()
    assert (
        connection.execute(
            text("SELECT count(*) FROM document_types WHERE code = 'OTHER_DOCUMENT'")
        ).scalar()
        == 1
    )


def test_lines_from_plain_text_are_rows():
    found = lines("a", "b")
    assert [ln.text for ln in found] == ["a", "b"]
    assert found[0].y1 < found[1].y0
    assert isinstance(found[0], Line)
