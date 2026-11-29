"""Review 6.3 H2: an action made on a version that is no longer current is
refused, so values read from one file are never confirmed for another.
Also M3: a rejected RC is not a source of vehicle details."""

import pytest
from flow_helpers import (
    API,
    Counter,
    aadhaar_scan,
    ok,
    photo,
    run_worker,
    setup_catalogue,
)
from test_phase4_flows import ENGINE, rc_scan, rto  # noqa: F401 - fixture

FIELDS = {"name": "Ravi Kumar", "aadhaar_number": "1234 5678 9012", "address": None}


@pytest.fixture
def catalogue(client):
    return setup_catalogue(client)


@pytest.fixture
def desk(make_client, make_user, catalogue):
    return Counter(make_client(make_user("employee")), catalogue["service"])


def new_version(desk, document_id, data):
    return ok(
        desk.c.post(
            f"{API}/documents/{document_id}/versions",
            files={"file": ("again.png", data, "image/png")},
            data={"change_reason": "A clearer copy"},
        ),
        201,
    )


@pytest.fixture
def aadhaar_v2(desk, db_session):
    """An Aadhaar read by OCR as version 1, then replaced by version 2,
    also read: the page that showed version 1 is now out of date."""
    customer = desk.new_customer("Ravi Kumar", "9876543210")["customer"]
    job = desk.open_job(customer["id"])
    doc = desk.upload(job, "AADHAAR", aadhaar_scan())
    run_worker(db_session, expect=1)
    new_version(desk, doc["id"], aadhaar_scan(name="Ravi K"))
    run_worker(db_session, expect=1)
    return doc["id"]


def review(desk, document_id, **extra):
    return desk.c.post(
        f"{API}/documents/{document_id}/ocr/review",
        json={"fields": FIELDS, "decision": "verify", **extra},
    )


def test_reviewing_an_old_version_is_refused(desk, aadhaar_v2):
    stale = review(desk, aadhaar_v2, document_version=1)
    assert stale.status_code == 409
    assert "newer version" in stale.json()["detail"]
    assert "version 2" in stale.json()["detail"]
    # The document is still waiting: nothing was confirmed.
    doc = ok(desk.c.get(f"{API}/documents/{aadhaar_v2}"))
    assert doc["status"] == "needs_review"


def test_the_current_version_or_no_version_is_reviewed(desk, aadhaar_v2):
    assert review(desk, aadhaar_v2, document_version=2).status_code == 200


def test_older_clients_without_a_version_still_work(desk, aadhaar_v2):
    assert review(desk, aadhaar_v2).status_code == 200


def test_plain_verify_and_reject_check_the_version(desk, db_session):
    customer = desk.new_customer("Asha", "9000011111")["customer"]
    job = desk.open_job(customer["id"])
    picture = desk.upload(job, "PHOTO", photo())
    new_version(desk, picture["id"], photo())
    url = f"{API}/documents/{picture['id']}"
    assert desk.c.post(f"{url}/verify", json={"document_version": 1}).status_code == 409
    assert (
        desk.c.post(
            f"{url}/reject", json={"reason": "Blurred", "document_version": 1}
        ).status_code
        == 409
    )
    # Without a body, as before.
    assert desk.c.post(f"{url}/verify").status_code == 200


def test_verify_with_the_current_version(desk):
    customer = desk.new_customer("Asha", "9000011111")["customer"]
    job = desk.open_job(customer["id"])
    picture = desk.upload(job, "PHOTO", photo())
    verified = desk.c.post(
        f"{API}/documents/{picture['id']}/verify", json={"document_version": 1}
    )
    assert verified.status_code == 200, verified.text


def test_the_version_must_be_a_positive_number(desk):
    for bad in (0, -1, "two"):
        assert (
            desk.c.post(
                f"{API}/documents/1/verify", json={"document_version": bad}
            ).status_code
            == 422
        )


# ---------- vehicle details from an RC ----------


@pytest.fixture
def rc_desk(make_client, make_user, rto):  # noqa: F811
    return Counter(make_client(make_user("employee")), rto)


def doubtful_rc(rc_desk, db_session):
    customer = rc_desk.new_customer("Ravi Kumar", "9876543210")["customer"]
    job = rc_desk.open_job(customer["id"])
    rc = rc_desk.upload(
        job, "RC", rc_scan("MH 12 XY 9999", engine_number=[ENGINE, 0.4])
    )
    run_worker(db_session, expect=1)
    return rc["id"]


def test_vehicle_details_check_the_version(rc_desk, db_session):
    rc_id = doubtful_rc(rc_desk, db_session)
    url = f"{API}/documents/{rc_id}/vehicle-intake/resolve"
    stale = rc_desk.c.post(
        url, json={"values": {"engine_number": ENGINE}, "document_version": 2}
    )
    assert stale.status_code == 409
    current = rc_desk.c.post(
        url, json={"values": {"engine_number": ENGINE}, "document_version": 1}
    )
    assert current.status_code == 200, current.text


def test_a_rejected_rc_gives_no_vehicle_details(rc_desk, db_session):
    """Review 6.3 M3."""
    rc_id = doubtful_rc(rc_desk, db_session)
    ok(
        rc_desk.c.post(
            f"{API}/documents/{rc_id}/reject", json={"reason": "Not readable"}
        )
    )
    refused = rc_desk.c.post(
        f"{API}/documents/{rc_id}/vehicle-intake/resolve",
        json={"values": {"engine_number": ENGINE}},
    )
    assert refused.status_code == 422
    assert refused.json()["detail"] == "The document was rejected."
