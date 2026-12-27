"""Record-level access with two employees and an admin (review 6.7 7.2)."""

import itertools
import json
from datetime import timedelta

import pytest
from flow_helpers import API, Counter, ok, photo, run_worker, setup_catalogue

from app.repositories.readiness_repository import business_today


@pytest.fixture
def catalogue(client):
    return setup_catalogue(client)


@pytest.fixture
def anil(make_user):
    return make_user("employee", name="Anil One")


@pytest.fixture
def bina(make_user):
    return make_user("employee", name="Bina Two")


@pytest.fixture
def e1(make_client, anil, catalogue):
    return Counter(make_client(anil), catalogue["service"])


@pytest.fixture
def e2(make_client, bina, catalogue):
    return Counter(make_client(bina), catalogue["service"])


@pytest.fixture
def world(client, e1, e2):
    """E1: customer C1, job J1, photo D1, a payment, vehicle V1.
    E2: customer C2, job J2."""
    c1 = e1.new_customer("Ravi Probe", "9811111111")["customer"]
    j1 = e1.open_job(c1["id"], "J1 secret title")
    d1 = e1.upload(j1, "PHOTO", photo())
    pay = ok(e1.take_payment(j1, "50.00"), 201)
    v1 = ok(
        e1.c.post(
            f"{API}/vehicles",
            json={
                "customer_id": c1["id"],
                "registration_number": "GA 07 PR 1001",
                "category": "private_four_wheeler",
                "chassis_number": "MA1CHASSIS0001234",
                "engine_number": "ENG000005678",
                "contact_phone": "9822222222",
            },
        ),
        201,
    )
    c2 = e2.new_customer("Sita Probe", "9833333333")["customer"]
    j2 = e2.open_job(c2["id"], "J2 title")
    return {"c1": c1, "j1": j1, "d1": d1, "pay": pay, "v1": v1, "c2": c2, "j2": j2}


# (rule holds; review 7.2)
def test_other_employees_job_is_404_everywhere(e2, world):
    j1 = world["j1"]["id"]
    c = e2.c
    for method, path, body in [
        ("get", f"/jobs/{j1}", None),
        ("patch", f"/jobs/{j1}", {"title": "x"}),
        ("get", f"/jobs/{j1}/assignments", None),
        ("post", f"/jobs/{j1}/status", {"status": "completed"}),
        ("get", f"/jobs/{j1}/status-history", None),
        ("get", f"/jobs/{j1}/checklist", None),
        ("get", f"/jobs/{j1}/fees", None),
        (
            "post",
            f"/jobs/{j1}/fees",
            {"fee_type": "expense", "description": "x", "amount": "1.00"},
        ),
        ("get", f"/jobs/{j1}/payments", None),
    ]:
        r = getattr(c, method)(f"{API}{path}", **({"json": body} if body else {}))
        assert r.status_code == 404, (method, path, r.status_code, r.text)
    r = c.post(
        f"{API}/jobs/{j1}/payments",
        json={"amount": "1.00", "method": "cash"},
        headers={"Idempotency-Key": "record-access-0001"},
    )
    assert r.status_code == 404
    assert c.get(f"{API}/jobs/999999").json() == c.get(f"{API}/jobs/{j1}").json()


# (rule holds; review 7.2)
def test_job_list_filters_never_widen_employee_scope(e2, anil, world):
    for params in (
        {"customer_id": world["c1"]["id"]},
        {"assigned_to": str(anil.id)},
        {"search": world["j1"]["job_number"]},
        {"search": "J1 secret"},
        {"unassigned": "true"},
        {"payment": "due"},
    ):
        body = ok(e2.c.get(f"{API}/jobs", params=params))
        assert world["j1"]["id"] not in {j["id"] for j in body["items"]}, params
        assert body["total"] == (1 if params == {"payment": "due"} else 0), params


# (rule holds; review 7.2)
def test_job_patch_rejects_mass_assignment(e1, world):
    for extra in (
        {"status": "completed"},
        {"customer_id": world["c2"]["id"]},
        {"assigned_to": 1},
        {"created_by": 1},
        {"job_number": "CSC-1"},
        {"service_id": 1},
    ):
        r = e1.c.patch(f"{API}/jobs/{world['j1']['id']}", json=extra)
        assert r.status_code == 422, (extra, r.text)


# (rule holds; review 7.2)
def test_fee_id_of_job_a_under_job_b_is_404(client, world):
    fee = ok(
        client.post(
            f"{API}/jobs/{world['j1']['id']}/fees",
            json={"fee_type": "department", "description": "x", "amount": "5.00"},
        ),
        201,
    )
    j2 = world["j2"]["id"]
    assert (
        client.patch(
            f"{API}/jobs/{j2}/fees/{fee['id']}", json={"amount": "1.00"}
        ).status_code
        == 404
    )
    assert client.delete(f"{API}/jobs/{j2}/fees/{fee['id']}").status_code == 404


# (rule holds; review 7.2)
def test_checklist_item_of_another_job_is_404(e1, e2, world):
    j1, j2 = world["j1"], world["j2"]
    item_j1 = e1.item(j1, "PHOTO")["id"]
    assert (
        e2.c.post(
            f"{API}/jobs/{j2['id']}/checklist/{item_j1}/documents",
            json={"document_id": world["d1"]["id"]},
        ).status_code
        == 404
    )
    assert (
        e2.c.post(
            f"{API}/customers/{world['c2']['id']}/documents",
            files={"file": ("p.png", photo(), "image/png")},
            data={"job_id": str(j2["id"]), "checklist_item_id": str(item_j1)},
        ).status_code
        == 404
    )
    assert (
        e2.c.post(
            f"{API}/customers/{world['c1']['id']}/documents",
            files={"file": ("p.png", photo(), "image/png")},
            data={"job_id": str(j1["id"])},
        ).status_code
        == 404
    )


# (rule holds; review 7.2)
def test_other_employees_document_is_404_everywhere(e2, world):
    d1 = world["d1"]["id"]
    c = e2.c
    for method, path, kw in [
        ("get", f"/documents/{d1}", {}),
        ("get", f"/documents/{d1}/download", {}),
        ("get", f"/documents/{d1}/preview", {}),
        ("get", f"/documents/{d1}/download?version=1", {}),
        ("get", f"/documents/{d1}/ocr", {}),
        ("get", f"/documents/{d1}/ocr?reveal=true", {}),
        ("post", f"/documents/{d1}/ocr/retry", {}),
        ("post", f"/documents/{d1}/verify", {"json": {}}),
        ("post", f"/documents/{d1}/reject", {"json": {"reason": "bad"}}),
        ("get", f"/documents/{d1}/vehicle-intake", {}),
        (
            "post",
            f"/documents/{d1}/versions",
            {
                "files": {"file": ("p.png", photo(), "image/png")},
                "data": {"change_reason": "x"},
            },
        ),
        (
            "post",
            f"/documents/{d1}/pages",
            {"files": {"file": ("p.png", photo(), "image/png")}},
        ),
    ]:
        r = getattr(c, method)(f"{API}{path}", **kw)
        assert r.status_code == 404, (method, path, r.status_code, r.text)
    url = f"{API}/customers/{world['c1']['id']}/documents"
    assert ok(c.get(url)) == []
    assert ok(c.get(url, params={"include_archived": "true"})) == []
    assert (
        c.get(f"{API}/review-queue", params={"job_id": world["j1"]["id"]}).status_code
        == 404
    )
    assert (
        ok(c.get(f"{API}/review-queue", params={"customer_id": world["c1"]["id"]}))[
            "total"
        ]
        == 0
    )


# (rule holds; review 7.2)
def test_cancelled_job_is_read_only_for_its_employee(client, e1, anil, world):
    j1 = world["j1"]["id"]
    ok(client.post(f"{API}/jobs/{j1}/cancel", json={"reason": "test"}))
    c = e1.c
    assert c.get(f"{API}/jobs/{j1}").status_code == 200
    assert c.patch(f"{API}/jobs/{j1}", json={"title": "x"}).status_code == 422
    assert (
        c.post(
            f"{API}/jobs/{j1}/fees",
            json={"fee_type": "expense", "description": "x", "amount": "1.00"},
        ).status_code
        == 422
    )
    assert (
        c.post(
            f"{API}/customers/{world['c1']['id']}/documents",
            files={"file": ("p.png", photo(), "image/png")},
            data={"job_id": str(j1)},
        ).status_code
        == 422
    )
    assert (
        c.post(
            f"{API}/documents/{world['d1']['id']}/versions",
            files={"file": ("p.png", photo(), "image/png")},
            data={"change_reason": "x"},
        ).status_code
        == 422
    )
    assert (
        c.post(f"{API}/documents/{world['d1']['id']}/verify", json={}).status_code
        == 422
    )
    assert e1.take_payment(world["j1"], "1.00").status_code == 422
    assert client.delete(f"{API}/jobs/{j1}/assignments/{anil.id}").status_code == 422
    assert (
        client.post(
            f"{API}/jobs/{j1}/assignments", json={"user_id": anil.id}
        ).status_code
        == 422
    )
    assert (
        c.post(
            f"{API}/customers/{world['c1']['id']}/documents",
            files={"file": ("p.png", photo(), "image/png")},
        ).status_code
        == 403
    )


# (rule holds; review 7.2)
def test_receipts_and_payments_of_other_jobs(e2, world):
    pay = world["pay"]
    rid = pay["receipt"]["id"]
    c = e2.c
    assert c.get(f"{API}/receipts/{rid}").status_code == 404
    assert c.post(f"{API}/receipts/{rid}/print").status_code == 404
    assert (
        c.post(f"{API}/payments/{pay['id']}/void", json={"reason": "x"}).status_code
        == 403
    )
    for params in (
        {"customer_id": world["c1"]["id"]},
        {"job_id": world["j1"]["id"]},
        {"search": pay["receipt"]["receipt_number"]},
        {"search": "Ravi Probe"},
    ):
        assert ok(c.get(f"{API}/receipts", params=params))["total"] == 0, params


# (rule holds; review 7.2)
def test_other_employees_vehicle_is_404_everywhere(e2, world):
    v1 = world["v1"]["id"]
    c = e2.c
    assert c.get(f"{API}/vehicles/{v1}").status_code == 404
    assert c.get(f"{API}/vehicles/{v1}?reveal=true").status_code == 404
    assert c.patch(f"{API}/vehicles/{v1}", json={"owner_name": "x"}).status_code == 404
    assert (
        c.put(
            f"{API}/vehicles/{v1}/expiries/insurance",
            json={"valid_until": "2027-01-01"},
        ).status_code
        == 404
    )
    assert c.get(f"{API}/vehicles/{v1}/expiries/insurance/history").status_code == 404
    for params in (
        {"customer_id": world["c1"]["id"]},
        {"search": "GA07PR1001"},
        {"is_active": "false"},
    ):
        assert ok(c.get(f"{API}/vehicles", params=params))["total"] == 0, params
    assert ok(c.get(f"{API}/customers", params={"search": "GA07PR1001"}))["total"] == 0


# (rule holds; review 7.2)
def test_coworker_on_the_customer_sees_numbers_but_cannot_change_them(e2, bina, world):
    """Owner decision (12 Dec 2026): nothing is masked, so a co-worker who
    may see the vehicle sees its full numbers (``reveal`` changes nothing);
    changing them, reassigning or moving it is still refused."""
    e2.open_job(world["c1"]["id"], "E2 on C1")
    v1 = world["v1"]["id"]
    got = ok(e2.c.get(f"{API}/vehicles/{v1}"))
    assert got["identifiers_masked"] is False
    assert ok(e2.c.get(f"{API}/vehicles/{v1}?reveal=true")) == got
    for body in (
        {"chassis_number": "X" * 17},
        {"engine_number": None},
        {"assigned_to": bina.id},
        {"customer_id": world["c2"]["id"]},
        {"is_active": False},
    ):
        assert e2.c.patch(f"{API}/vehicles/{v1}", json=body).status_code == 403, body


# (rule holds; review 7.2)
def test_reminders_of_hidden_vehicles(e1, e2, db_session, world):
    v1 = world["v1"]["id"]
    when = (business_today(db_session) + timedelta(days=10)).isoformat()
    ok(e1.c.put(f"{API}/vehicles/{v1}/expiries/insurance", json={"valid_until": when}))
    [reminder] = ok(e1.c.get(f"{API}/reminders"))["items"]
    assert ok(e2.c.get(f"{API}/reminders"))["total"] == 0
    assert (
        e2.c.post(f"{API}/reminders/{reminder['id']}/done", json={}).status_code == 404
    )
    assert (
        e2.c.post(
            f"{API}/reminders/{reminder['id']}/dismiss", json={"reason": "x"}
        ).status_code
        == 404
    )
    expiries = ok(e2.c.get(f"{API}/vehicle-expiries"))
    assert expiries["total"] == 0 and sum(expiries["counts"].values()) == 0


# (rule holds; review 7.2)
def test_dashboard_counts_only_own_jobs(e2, world):
    dash = ok(e2.c.get(f"{API}/dashboard"))
    assert dash["scope"] == "mine"
    assert dash["workload"] is None and dash["unassigned_open_jobs"] is None
    assert {j["id"] for j in dash["recent_jobs"]} == {world["j2"]["id"]}
    assert dash["jobs"]["created_today"] == 1


# (review 7.2 F1)
@pytest.mark.usefixtures("by_hand")
def test_coworker_cannot_unverify_a_shared_document_by_replacing_it(e1, e2, world):
    d1 = world["d1"]["id"]
    ok(e1.c.post(f"{API}/documents/{d1}/verify", json={}))
    j3 = e2.open_job(world["c1"]["id"], "E2 on C1")
    item = e2.item(j3, "PHOTO")["id"]
    ok(
        e2.c.post(
            f"{API}/jobs/{j3['id']}/checklist/{item}/documents",
            json={"document_id": d1},
        ),
        201,
    )
    r = e2.c.post(
        f"{API}/documents/{d1}/versions",
        files={"file": ("p.png", photo(), "image/png")},
        data={"change_reason": "x"},
    )
    assert r.status_code == 409
    assert e1.item(world["j1"], "PHOTO")["state"] == "verified"


# (review 7.2 F3)
def test_document_job_ids_show_only_the_viewers_jobs(e2, world):
    j3 = e2.open_job(world["c1"]["id"], "E2 on C1")
    detail = ok(e2.c.get(f"{API}/documents/{world['d1']['id']}"))
    assert world["j1"]["id"] not in detail["job_ids"]
    assert set(detail["job_ids"]) <= {j3["id"]}


# ---------- vehicle intake (F2) ----------

_n = itertools.count(1)


def _rc(reg):
    script = {
        "fields": {
            "registration_number": list(reg),
            "owner_name": ["RAVI", 0.95],
            "chassis_number": ["MA3FJEB1S00123456", 0.96],
            "engine_number": ["K12MN1234567", 0.94],
            "vehicle_class": ["MOTOR CAR (LMV)", 0.9],
        },
        "raw_text": "CERTIFICATE OF REGISTRATION",
        "n": next(_n),
    }
    return b"\x89PNG\r\n\x1a\n" + b"FAKEOCR:" + json.dumps(script).encode()


@pytest.fixture
def rc_type(client):
    return ok(
        client.post(
            f"{API}/document-types",
            json={
                "code": "RC",
                "name": "Registration certificate",
                "sensitivity": "sensitive",
                "vehicle_role": "registration_certificate",
                "ocr_fields": [
                    {"key": "registration_number", "label": "Reg"},
                    {"key": "owner_name", "label": "Owner"},
                    {"key": "chassis_number", "label": "Chassis", "sensitive": True},
                    {"key": "engine_number", "label": "Engine", "sensitive": True},
                    {"key": "vehicle_class", "label": "Class"},
                ],
            },
        ),
        201,
    )


# (review 7.2 F2)
def test_coworker_without_review_rights_cannot_resolve_a_reading(
    e1, e2, rc_type, db_session, world
):
    doc = ok(
        e1.c.post(
            f"{API}/customers/{world['c1']['id']}/documents",
            files={"file": ("rc.png", _rc(("GA07RC50?5", 0.3)), "image/png")},
            data={"document_type_id": str(rc_type["id"])},
        ),
        201,
    )
    run_worker(db_session, expect=1)
    e2.open_job(world["c1"]["id"], "E2 on C1")
    r = e2.c.post(
        f"{API}/documents/{doc['id']}/vehicle-intake/resolve",
        json={"values": {"registration_number": "GA 07 RC 5005"}},
    )
    assert r.status_code == 403


# (review 7.2 F2)
def test_reading_on_a_cancelled_job_cannot_change_vehicles(
    client, e1, rc_type, db_session, world
):
    j1 = world["j1"]
    doc = ok(
        e1.c.post(
            f"{API}/customers/{world['c1']['id']}/documents",
            files={"file": ("rc.png", _rc(("GA07RC60?6", 0.3)), "image/png")},
            data={"document_type_id": str(rc_type["id"]), "job_id": str(j1["id"])},
        ),
        201,
    )
    run_worker(db_session, expect=1)
    ok(client.post(f"{API}/jobs/{j1['id']}/cancel", json={"reason": "test"}))
    r = e1.c.post(
        f"{API}/documents/{doc['id']}/vehicle-intake/resolve",
        json={"values": {"registration_number": "GA 07 RC 6006"}},
    )
    assert r.status_code == 422
