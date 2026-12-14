"""Phase 4 whole-flow tests: a vehicle's life at the counter.

Each test is one story driven through the HTTP API from the employee's
side, with the real background worker: an RC upload that OCR turns into a
vehicle, a vehicle status screenshot whose dates the employee accepts
(client Phase 5: it replaced the VAHAN lookup), the expiry reminder with
its WhatsApp link, and the Excel export.
"""

import io
import itertools
import json
import logging
from datetime import timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from flow_helpers import API, Counter, ok, run_worker, screenshot_type
from openpyxl import load_workbook
from sqlalchemy import select

from app.models import AuditLog, Job, VehicleReminder
from app.repositories.readiness_repository import business_today

PNG = b"\x89PNG\r\n\x1a\n"
CHASSIS = "ZZ9FAKEVIN0123456"  # not a real manufacturer code
ENGINE = "K12MN1234567"
_unique = itertools.count(1)


def rc_scan(registration="GA 07 AB 1234", **overrides) -> bytes:
    fields = {
        "registration_number": [registration, 0.98],
        "owner_name": ["RAVI KUMAR", 0.95],
        "chassis_number": [CHASSIS, 0.96],
        "engine_number": [ENGINE, 0.94],
        "vehicle_class": ["MOTOR CAR (LMV)", 0.9],
        **overrides,
    }
    script = {"fields": fields, "raw_text": "FORM 23", "n": next(_unique)}
    return PNG + b"FAKEOCR:" + json.dumps(script).encode()


STARRED_OWNER = "R**I K***R"  # as vehicle-search apps show it: never used
SHOT = "VEHICLE_STATUS_SCREENSHOT"


def shown(day) -> str:
    """A date as the screenshot shows it, e.g. 29-Jul-2028."""
    return day.strftime("%d-%b-%Y")


def status_shot(registration="GA 07 AB 1234", **dates) -> bytes:
    """A fake vehicle status screenshot: the vehicle number and the given
    validity dates (``insurance=date``...), read confidently."""
    fields = {
        "registration_number": [registration, 0.97],
        "owner_name": [STARRED_OWNER, 0.9],
        "fuel_type": ["PETROL", 0.79],
    }
    for kind, day in dates.items():
        fields[f"{kind}_valid_until"] = [shown(day), 0.93]
    script = {"fields": fields, "raw_text": "VEHICLE DETAILS", "n": next(_unique)}
    return PNG + b"FAKEOCR:" + json.dumps(script).encode()


def resolve(desk, document, **body):
    return ok(
        desk.c.post(
            f"{API}/documents/{document['id']}/vehicle-intake/resolve", json=body
        )
    )


@pytest.fixture
def rto(client):
    """The admin sets up an RTO service that needs the RC, read by OCR."""

    def post(path, body):
        return ok(client.post(f"{API}{path}", json=body), 201)

    category = post("/service-categories", {"name": "RTO", "code": "RTO"})
    rc = post(
        "/document-types",
        {
            "code": "RC",
            "name": "Registration certificate",
            "sensitivity": "sensitive",
            "vehicle_role": "registration_certificate",
            "ocr_fields": [
                {"key": "registration_number", "label": "Registration no."},
                {"key": "owner_name", "label": "Owner"},
                {"key": "chassis_number", "label": "Chassis no.", "sensitive": True},
                {"key": "engine_number", "label": "Engine no.", "sensitive": True},
                {"key": "vehicle_class", "label": "Vehicle class"},
            ],
        },
    )
    service = post(
        "/services",
        {
            "category_id": category["id"],
            "name": "Insurance renewal",
            "code": "INS-RENEW",
            "fee_type": "fixed",
            "default_service_fee": "150.00",
            "requires_vehicle": True,
        },
    )
    post(
        f"/services/{service['id']}/document-requirements",
        {"document_type_id": rc["id"]},
    )
    # The screenshot type comes with the system (client Phase 5).
    shot = screenshot_type(client)
    assert (shot["vehicle_role"], shot["needs_verification"]) == (
        "vehicle_status_screenshot",
        False,
    )
    post(
        f"/services/{service['id']}/document-requirements",
        {"document_type_id": shot["id"], "is_required": False},
    )
    return service


@pytest.fixture
def priya(make_user):
    return make_user("employee", name="Priya Counter")


@pytest.fixture
def desk(make_client, priya, rto):
    return Counter(make_client(priya), rto)


@pytest.fixture
def today(db_session):
    return business_today(db_session)


def vehicle_of(desk, customer_id):
    items = ok(desk.c.get(f"{API}/vehicles", params={"customer_id": customer_id}))[
        "items"
    ]
    assert len(items) == 1, items
    return items[0]


def text_of(link):
    return parse_qs(urlparse(link).query)["text"][0]


# ---------- the main story ----------


def test_rc_to_reminder_to_export(
    client, desk, priya, today, db_session, fake_redis, caplog
):
    caplog.set_level(logging.DEBUG)
    # Morning: a customer brings their RC for an insurance renewal.
    customer = desk.new_customer("Ravi Kumar", "+91 98765 43210")["customer"]
    job = desk.open_job(customer["id"], "Insurance renewal")
    rc = desk.upload(job, "RC", rc_scan())
    run_worker(db_session, expect=1)  # OCR reads the RC

    # The vehicle exists without anyone typing it in.
    vehicle = vehicle_of(desk, customer["id"])
    assert vehicle["registration_number"] == "GA 07 AB 1234"
    # In full (owner decision, 12 Dec 2026: nothing masked).
    assert (vehicle["chassis_number"], vehicle["engine_number"]) == (CHASSIS, ENGINE)
    assert vehicle["assigned_to"]["id"] == priya.id
    assert (
        ok(desk.c.get(f"{API}/documents/{rc['id']}/vehicle-intake"))["status"]
        == "applied"
    )
    ok(desk.c.patch(f"{API}/jobs/{job['id']}", json={"vehicle_id": vehicle["id"]}))
    assert desk.job(job["id"])["vehicle"]["registration_number"] == "GA 07 AB 1234"

    # The vehicle-search screenshot proposes dates; nothing changes until
    # the employee accepts them.
    shot = desk.upload(
        job,
        SHOT,
        status_shot(
            insurance=today + timedelta(days=12), pucc=today + timedelta(days=200)
        ),
    )
    run_worker(db_session, expect=1)
    reading = ok(desk.c.get(f"{API}/documents/{shot['id']}/vehicle-intake"))
    assert (reading["kind"], reading["status"]) == (
        "vehicle_status_screenshot",
        "needs_check",
    )
    assert reading["vehicle"]["id"] == vehicle["id"]
    assert [
        (c["key"], c["current"], c["proposed"]) for c in reading["pending_changes"]
    ] == [
        ("insurance_valid_until", None, (today + timedelta(days=12)).isoformat()),
        ("pucc_valid_until", None, (today + timedelta(days=200)).isoformat()),
    ]
    assert [c["key"] for c in reading["check_fields"]] == ["fuel_type"]
    assert desk.queue()["vehicle_readings_to_check"] == 1
    assert ok(desk.c.get(f"{API}/vehicles/{vehicle['id']}"))["expiries"] == []
    resolve(desk, shot, accept_changes=True, values={"fuel_type": "PETROL"})
    assert desk.queue()["vehicle_readings_to_check"] == 0
    updated = ok(desk.c.get(f"{API}/vehicles/{vehicle['id']}"))
    assert updated["fuel_type"] == "PETROL"
    assert {
        (e["expiry_type"], e["source"], e["source_document_id"])
        for e in updated["expiries"]
    } == {
        ("insurance", "document", shot["id"]),
        ("pucc", "document", shot["id"]),
    }

    # The insurance due in 12 days: a reminder and a notification.
    summary = desk.queue()
    assert (summary["reminders_to_send"], summary["unread_notifications"]) == (1, 1)
    [reminder] = ok(desk.c.get(f"{API}/reminders"))["items"]
    assert (reminder["expiry_type"], reminder["days_left"]) == ("insurance", 12)
    assert reminder["status"] == "ready_to_send"
    message = text_of(reminder["whatsapp_link"])
    assert urlparse(reminder["whatsapp_link"]).path == "/919876543210"
    assert "GA 07 AB 1234" in message and "(12 days left)" in message

    # The employee sends it on WhatsApp, then says so.
    ok(
        desk.c.post(
            f"{API}/reminders/{reminder['id']}/done", json={"note": "Sent on WhatsApp"}
        )
    )
    summary = desk.queue()
    assert (summary["reminders_to_send"], summary["unread_notifications"]) == (0, 0)

    # Evening: the export has the vehicle, in full (owner decision, 12 Dec
    # 2026: nothing masked, exports too), with its link.
    response = desk.c.get(
        f"{API}/reports/vehicles.xlsx", params={"due_within_days": 30}
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml"
    )
    ws = load_workbook(io.BytesIO(response.content))["Vehicles"]
    headers = [c.value for c in ws[1]]
    [row] = [dict(zip(headers, r, strict=True)) for r in ws.iter_rows(min_row=2)]
    assert row["Registration no."].value == "GA 07 AB 1234"
    assert row["Chassis no."].value == CHASSIS
    assert row["Engine no."].value == ENGINE
    # Starts with "+": kept inert as text (formula escaping stays).
    assert row["Mobile"].value == "'+91 98765 43210"
    assert row["Insurance days left"].value == 12
    assert "Insurance expires on" in text_of(row["WhatsApp"].hyperlink.target)

    # The trail: who did what, and nothing sensitive in it.
    trail = json.dumps(db_session.scalars(select(AuditLog.details)).all())
    for secret in (CHASSIS, ENGINE, "9876543210", STARRED_OWNER):
        assert secret not in trail
        assert secret not in caplog.text  # nor in the application's logs
    actions = set(db_session.scalars(select(AuditLog.action)).all())
    assert {
        "vehicle_created",
        "vehicle_intake",
        "vehicle_intake_resolved",
        "vehicle_expiry_set",
        "reminder_completed",
        "vehicles_exported",
    } <= actions


# ---------- renewal ----------


def test_renewal_retires_the_reminder_and_is_kept(desk, today, db_session):
    customer = desk.new_customer("Meena", "9000011111")["customer"]
    job = desk.open_job(customer["id"])
    desk.upload(job, "RC", rc_scan("KA 01 CD 5678"))
    run_worker(db_session, expect=1)
    vehicle = vehicle_of(desk, customer["id"])
    old_policy = today + timedelta(days=12)
    shot = desk.upload(job, SHOT, status_shot("KA 01 CD 5678", insurance=old_policy))
    run_worker(db_session, expect=1)
    resolve(desk, shot, accept_fields=["insurance_valid_until"])
    assert ok(desk.c.get(f"{API}/reminders", params={"status": "open"}))["total"] == 1

    # The customer renews here; the new policy runs for a year.
    renewed = today + timedelta(days=377)
    ok(
        desk.c.put(
            f"{API}/vehicles/{vehicle['id']}/expiries/insurance",
            json={"valid_until": renewed.isoformat()},
        )
    )
    assert ok(desk.c.get(f"{API}/reminders", params={"status": "open"}))["total"] == 0
    assert desk.queue()["unread_notifications"] == 0
    [old] = db_session.scalars(select(VehicleReminder)).all()
    assert old.status == "superseded"

    # A later screenshot still shows the old policy (the app is behind):
    # it is only offered, and the employee takes just the new PUCC date.
    pucc = today + timedelta(days=180)
    second = desk.upload(
        job, SHOT, status_shot("KA 01 CD 5678", insurance=old_policy, pucc=pucc)
    )
    run_worker(db_session, expect=1)
    offered = ok(desk.c.get(f"{API}/documents/{second['id']}/vehicle-intake"))
    assert [
        (c["key"], c["current"], c["proposed"]) for c in offered["pending_changes"]
    ] == [
        ("insurance_valid_until", renewed.isoformat(), old_policy.isoformat()),
        ("pucc_valid_until", None, pucc.isoformat()),
    ]
    resolve(desk, second, accept_fields=["pucc_valid_until"])
    expiries = {
        e["expiry_type"]: e
        for e in ok(desk.c.get(f"{API}/vehicles/{vehicle['id']}"))["expiries"]
    }
    assert (expiries["insurance"]["valid_until"], expiries["insurance"]["source"]) == (
        renewed.isoformat(),
        "manual",
    )
    assert expiries["pucc"]["valid_until"] == pucc.isoformat()


# ---------- doubtful RC, then a handover ----------


def test_doubtful_rc_and_handover(
    client, desk, priya, make_user, make_client, rto, db_session, today
):
    customer = desk.new_customer("Asha", "9000022222")["customer"]
    job = desk.open_job(customer["id"])
    rc = desk.upload(job, "RC", rc_scan("MH 12 XY 9999", engine_number=[ENGINE, 0.4]))
    run_worker(db_session, expect=1)

    # Only the unsure engine number waits for a person.
    reading = ok(desk.c.get(f"{API}/documents/{rc['id']}/vehicle-intake"))
    assert [c["key"] for c in reading["check_fields"]] == ["engine_number"]
    assert desk.queue()["vehicle_readings_to_check"] == 1
    # The vehicle already exists with everything OCR was sure about.
    early = vehicle_of(desk, customer["id"])
    assert early["registration_number"] == "MH 12 XY 9999"
    assert (early["chassis_number"], early["engine_number"]) == (CHASSIS, None)
    ok(
        desk.c.post(
            f"{API}/documents/{rc['id']}/vehicle-intake/resolve",
            json={"values": {"engine_number": ENGINE}},
        )
    )
    assert desk.queue()["vehicle_readings_to_check"] == 0
    vehicle = vehicle_of(desk, customer["id"])
    full = ok(desk.c.get(f"{API}/vehicles/{vehicle['id']}", params={"reveal": "true"}))
    assert full["engine_number"] == ENGINE

    # A date in 9 days, then Priya hands the vehicle to Sameer.
    ok(
        desk.c.put(
            f"{API}/vehicles/{vehicle['id']}/expiries/pucc",
            json={"valid_until": (today + timedelta(days=9)).isoformat()},
        )
    )
    sameer_user = make_user("employee", name="Sameer Desk")
    sameer = Counter(make_client(sameer_user), rto)
    ok(
        client.patch(
            f"{API}/vehicles/{vehicle['id']}", json={"assigned_to": sameer_user.id}
        )
    )
    assert sameer.queue()["unread_notifications"] == 1
    assert desk.queue()["unread_notifications"] == 0
    [reminder] = ok(sameer.c.get(f"{API}/reminders"))["items"]
    assert reminder["vehicle"]["assigned_to"]["name"] == "Sameer Desk"
    # Priya still sees the vehicle through her open job for the customer,
    # in full (owner decision, 12 Dec 2026: nothing masked).
    assert (
        ok(desk.c.get(f"{API}/vehicles/{vehicle['id']}", params={"reveal": "true"}))[
            "engine_number"
        ]
        == ENGINE
    )
    assert (
        sameer.c.get(
            f"{API}/vehicles/{vehicle['id']}", params={"reveal": "true"}
        ).json()["engine_number"]
        == ENGINE
    )


# ---------- limits ----------


def test_who_sees_what(desk, make_user, make_client, rto, db_session, today):
    # A customer with only a landline: the reminder waits, with no link.
    customer = desk.new_customer("Kiran", "080 2345 6789")["customer"]
    job = desk.open_job(customer["id"])
    desk.upload(job, "RC", rc_scan("TN 01 AB 1001"))
    run_worker(db_session, expect=1)
    vehicle = vehicle_of(desk, customer["id"])
    shot = desk.upload(
        job, SHOT, status_shot("TN 01 AB 1001", insurance=today + timedelta(days=12))
    )
    run_worker(db_session, expect=1)
    resolve(desk, shot, accept_changes=True)
    [reminder] = ok(desk.c.get(f"{API}/reminders"))["items"]
    assert reminder["status"] == "pending"
    assert reminder["whatsapp_link"] is None

    # A colleague with an open job for the customer sees the vehicle, in
    # full (owner decision, 12 Dec 2026: nothing masked; reveal changes
    # nothing); once that job is closed, they lose it.
    colleague = Counter(make_client(make_user("employee")), rto)
    their_job = colleague.open_job(customer["id"])
    seen = ok(colleague.c.get(f"{API}/vehicles/{vehicle['id']}"))
    assert seen["chassis_number"] == CHASSIS
    assert seen["identifiers_masked"] is False
    assert (
        ok(
            colleague.c.get(
                f"{API}/vehicles/{vehicle['id']}", params={"reveal": "true"}
            )
        )["chassis_number"]
        == CHASSIS
    )
    assert ok(colleague.c.get(f"{API}/reminders"))["total"] == 1
    db_session.get(Job, their_job["id"]).status = "completed"
    db_session.flush()
    assert colleague.c.get(f"{API}/vehicles/{vehicle['id']}").status_code == 404

    # A stranger sees nothing, even though a reminder exists.
    stranger = make_client(make_user("employee"))
    for url in (
        f"{API}/vehicles/{vehicle['id']}",
        f"{API}/documents/{shot['id']}/vehicle-intake",
    ):
        assert stranger.get(url).status_code == 404, url
    assert ok(stranger.get(f"{API}/vehicles"))["total"] == 0
    assert ok(stranger.get(f"{API}/reminders"))["total"] == 0
    assert (
        stranger.post(
            f"{API}/reminders/{reminder['id']}/done", json={"note": "x"}
        ).status_code
        == 404
    )
    export = stranger.get(f"{API}/reports/vehicles.xlsx")
    ws = load_workbook(io.BytesIO(export.content))["Vehicles"]
    assert ws.max_row == 1  # headers only
    # A stranger's search for the number finds no customer either.
    assert (
        ok(stranger.get(f"{API}/customers", params={"search": "TN01AB"}))["total"] == 0
    )
