"""e-Challan checks through the API, with the fake provider.

The runner (normally a thread in the background worker) is driven here one
step at a time on the test's own database session.
"""

import json
from contextlib import contextmanager

import pytest
from sqlalchemy import select, text, update

from app.models import (
    AuditLog,
    ChallanCheck,
    ChallanPayment,
    ChallanPicture,
    Vehicle,
)
from app.services import cleanup_service
from app.services.integration.challan import ChallanSiteError, FakeChallanProvider
from app.workers.challan_runner import ChallanRunner

API = "/api/v1"
PNG = b"\x89PNG\r\n\x1a\n"
JPEG = b"\xff\xd8\xff"


@pytest.fixture
def provider():
    return FakeChallanProvider()


@pytest.fixture
def runner(db_session, provider):
    @contextmanager
    def scope():
        yield db_session

    return ChallanRunner(scope, provider, runner_id="test-runner", max_open=3)


@pytest.fixture
def customer(make_customer):
    return make_customer(name="Test Owner", phone="9000000001")


@pytest.fixture
def make_vehicle(client, customer):
    def _make(registration="GA 07 AB 1234", **extra):
        response = client.post(
            f"{API}/vehicles",
            json={
                "customer_id": customer.id,
                "registration_number": registration,
                "category": "private_four_wheeler",
                **extra,
            },
        )
        assert response.status_code == 201, response.text
        return response.json()

    return _make


def start(client, vehicle_id):
    return client.post(f"{API}/vehicles/{vehicle_id}/challan-checks")


def get(client, check_id):
    response = client.get(f"{API}/challan-checks/{check_id}")
    assert response.status_code == 200, response.text
    return response.json()


def answer(client, check_id, captcha="Ab12c"):
    return client.post(
        f"{API}/challan-checks/{check_id}/answer", json={"captcha": captcha}
    )


def started(client, runner, vehicle_id):
    response = start(client, vehicle_id)
    assert response.status_code == 202, response.text
    check = response.json()
    runner.step()
    return get(client, check["id"])


# ---------- the happy path ----------


def test_found_challans_with_pictures(client, runner, make_vehicle, db_session):
    vehicle = make_vehicle("ga-07 ab 1234")
    response = start(client, vehicle["id"])
    assert response.status_code == 202
    check = response.json()
    assert check["status"] == "starting"
    assert check["registration_number"] == "GA07AB1234"
    assert check["captcha_waiting"] is False

    runner.step()
    check = get(client, check["id"])
    assert check["status"] == "waiting_captcha"
    assert check["captcha_waiting"] is True
    assert check["captcha_version"] == 1
    assert check["captcha_expires_at"] is not None

    image = client.get(f"{API}/challan-checks/{check['id']}/captcha")
    assert image.status_code == 200
    assert image.headers["content-type"] == "image/png"
    assert image.headers["cache-control"] == "no-store"
    assert image.content.startswith(PNG)

    sent = answer(client, check["id"])
    assert sent.status_code == 202, sent.text
    assert sent.json()["status"] == "checking"
    assert sent.json()["tries"] == 1
    assert client.get(f"{API}/challan-checks/{check['id']}/captcha").status_code == 404

    runner.step()
    check = get(client, check["id"])
    assert check["status"] == "done"
    assert check["total_count"] == 2
    assert check["total_amount"] == "2500.00"
    assert check["checked_at"] is not None
    assert check["captcha_waiting"] is False
    first, second = check["items"]
    assert first["challan_no"] == "GA0000000000000000001"
    assert first["amount"] == "2000.00"
    assert first["department"] == "Traffic Police"
    assert first["status"] == "Pending"
    assert first["picture_count"] == 2 and first["pictures_available"] is True
    assert second["picture_count"] == 0 and second["pictures_available"] is False
    # Pay Challan: what the site shows under Payment.
    assert first["payment_kind"] == "status"
    assert first["payment_text"].startswith("The challan has been sent to court")
    assert (second["payment_kind"], second["payment_text"]) == ("payable", None)

    url = f"{API}/challan-checks/{check['id']}/items/{first['id']}/pictures"
    picture = client.get(f"{url}/2")
    assert picture.status_code == 200
    assert picture.headers["content-type"] == "image/jpeg"
    assert picture.headers["cache-control"] == "no-store"
    assert picture.content.startswith(JPEG)
    assert client.get(f"{url}/3").status_code == 404
    assert runner.pages == {}  # page closed once the result is saved

    # The CAPTCHA picture is not kept once answered.
    row = db_session.get(ChallanCheck, check["id"])
    assert row.captcha_png is None and row.captcha_answer is None


def test_start_and_picture_views_are_audited(
    client, runner, make_vehicle, db_session, admin_user
):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    answer(client, check["id"])
    runner.step()
    item = get(client, check["id"])["items"][0]
    client.get(f"{API}/challan-checks/{check['id']}/items/{item['id']}/pictures/1")

    entries = db_session.scalars(
        select(AuditLog).where(
            AuditLog.action.in_(["challan_check_started", "challan_picture_viewed"])
        )
    ).all()
    by_action = {e.action: e for e in entries}
    started_entry = by_action["challan_check_started"]
    assert started_entry.entity_type == "vehicle"
    assert started_entry.entity_id == vehicle["id"]
    assert started_entry.user_id == admin_user.id
    assert json.loads(started_entry.details) == {"challan_check_id": check["id"]}
    viewed = by_action["challan_picture_viewed"]
    assert viewed.entity_type == "challan_check" and viewed.entity_id == check["id"]
    assert json.loads(viewed.details) == {
        "vehicle_id": vehicle["id"],
        "item_id": item["id"],
        "picture": 1,
    }


def test_no_records(client, runner, make_vehicle):
    vehicle = make_vehicle("GA07AB1230")
    check = started(client, runner, vehicle["id"])
    answer(client, check["id"])
    runner.step()
    check = get(client, check["id"])
    assert check["status"] == "no_records"
    assert check["total_count"] == 0
    assert check["total_amount"] == "0.00"
    assert check["items"] == []
    assert check["checked_at"] is not None


def test_site_failure_shows_the_site_message(client, runner, make_vehicle):
    vehicle = make_vehicle("GA07AB1239")
    check = started(client, runner, vehicle["id"])
    answer(client, check["id"])
    runner.step()
    check = get(client, check["id"])
    assert check["status"] == "failed"
    assert check["message"] == "Service temporarily unavailable"
    assert check["checked_at"] is None


def test_site_not_reachable(client, runner, make_vehicle, provider, monkeypatch):
    def broken(registration):
        raise ChallanSiteError("The e-Challan website did not respond.")

    monkeypatch.setattr(provider, "open", broken)
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    assert check["status"] == "failed"
    assert check["message"] == "The e-Challan website did not respond."


# ---------- CAPTCHA rounds ----------


def test_wrong_captcha_then_right(client, runner, make_vehicle):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    assert answer(client, check["id"], "wrong").status_code == 202
    runner.step()
    check = get(client, check["id"])
    assert check["status"] == "waiting_captcha"
    assert check["tries"] == 1
    assert check["captcha_version"] == 2
    assert "wrong" in check["message"].lower()
    assert answer(client, check["id"], "Ok123").status_code == 202
    runner.step()
    check = get(client, check["id"])
    assert check["status"] == "done"
    assert check["tries"] == 2
    assert check["message"] is None


def test_three_wrong_answers_fail(client, runner, make_vehicle, provider):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    for _ in range(3):
        assert answer(client, check["id"], "WRONG").status_code == 202
        runner.step()
    check = get(client, check["id"])
    assert check["status"] == "failed"
    assert check["tries"] == 3
    assert "3 times" in check["message"]
    assert provider.opened[0].closed is True
    assert answer(client, check["id"]).status_code == 409


def test_new_captcha(client, runner, make_vehicle):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    first = client.get(f"{API}/challan-checks/{check['id']}/captcha").content
    response = client.post(f"{API}/challan-checks/{check['id']}/new-captcha")
    assert response.status_code == 202
    runner.step()
    check = get(client, check["id"])
    assert check["captcha_version"] == 2
    assert check["status"] == "waiting_captcha"
    second = client.get(f"{API}/challan-checks/{check['id']}/captcha").content
    assert second != first


@pytest.mark.parametrize("bad", ["", "1234567", "ab-12", "ab 12"])
def test_answer_validation(client, runner, make_vehicle, bad):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    assert answer(client, check["id"], bad).status_code == 422


def test_answer_or_new_captcha_without_a_captcha_is_409(client, make_vehicle):
    vehicle = make_vehicle()
    check = start(client, vehicle["id"]).json()  # still starting
    assert answer(client, check["id"]).status_code == 409
    assert (
        client.post(f"{API}/challan-checks/{check['id']}/new-captcha").status_code
        == 409
    )
    assert client.get(f"{API}/challan-checks/{check['id']}/captcha").status_code == 404


# ---------- time limits and recovery ----------


def _backdate(db_session, check_id, **columns):
    db_session.execute(
        update(ChallanCheck)
        .where(ChallanCheck.id == check_id)
        .values(
            **{
                name: text(f"clock_timestamp() - interval '{value}'")
                for name, value in columns.items()
            }
        )
    )
    db_session.flush()


def test_unanswered_captcha_expires_and_page_closes(
    client, runner, make_vehicle, db_session, provider
):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    _backdate(db_session, check["id"], captcha_at="6 minutes")
    assert client.get(f"{API}/challan-checks/{check['id']}/captcha").status_code == 404
    check = get(client, check["id"])
    assert check["status"] == "expired"
    assert "5 minutes" in check["message"]
    runner.step()
    assert provider.opened[0].closed is True
    assert runner.pages == {}
    assert answer(client, check["id"]).status_code == 409
    assert db_session.get(ChallanCheck, check["id"]).captcha_png is None


def test_interrupted_check_fails(client, runner, make_vehicle, db_session):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    _backdate(db_session, check["id"], lease_expires_at="1 second")
    check = get(client, check["id"])
    assert check["status"] == "failed"
    assert "interrupted" in check["message"]


def test_check_never_picked_up_fails(client, make_vehicle, db_session):
    vehicle = make_vehicle()
    check = start(client, vehicle["id"]).json()
    _backdate(db_session, check["id"], created_at="4 minutes")
    check = get(client, check["id"])
    assert check["status"] == "failed"
    assert "background worker" in check["message"]


def test_runner_ignores_checks_it_does_not_own(
    client, runner, make_vehicle, db_session, provider
):
    vehicle = make_vehicle()
    check = start(client, vehicle["id"]).json()
    db_session.execute(
        update(ChallanCheck)
        .where(ChallanCheck.id == check["id"])
        .values(
            runner_id="other", lease_expires_at=text("clock_timestamp() + '1 minute'")
        )
    )
    runner.step()
    assert provider.opened == []
    assert get(client, check["id"])["status"] == "starting"


# ---------- limits ----------


def test_start_is_idempotent_per_vehicle(
    client, make_client, runner, make_vehicle, db_session, make_user
):
    vehicle = make_vehicle()
    first = start(client, vehicle["id"]).json()
    again = start(client, vehicle["id"])
    assert again.status_code == 202
    assert again.json()["id"] == first["id"]
    # Another person who can see the vehicle gets the same check.
    other_admin = make_client(make_user("admin"))
    assert start(other_admin, vehicle["id"]).json()["id"] == first["id"]
    # Once it has ended, a new check starts.
    runner.step()
    answer(client, first["id"])
    runner.step()
    assert start(client, vehicle["id"]).json()["id"] != first["id"]


def test_at_most_three_open_checks(client, make_vehicle, runner):
    ids = [make_vehicle(f"GA07AB{n}111")["id"] for n in range(1, 5)]
    for vehicle_id in ids[:3]:
        assert start(client, vehicle_id).status_code == 202
    refused = start(client, ids[3])
    assert refused.status_code == 429
    assert refused.headers["retry-after"] == "30"
    assert "already open" in refused.json()["detail"]
    runner.step()
    assert len(runner.pages) == 3


def test_vehicle_without_registration_number(client, make_vehicle, db_session):
    vehicle = make_vehicle()
    db_session.execute(
        update(Vehicle).where(Vehicle.id == vehicle["id"]).values(registration_key="")
    )
    response = start(client, vehicle["id"])
    assert response.status_code == 422
    assert "registration number" in response.json()["detail"]


# ---------- access ----------


def test_access_follows_the_vehicle(
    client, employee_client, anon_client, runner, make_vehicle
):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    answer(client, check["id"])
    runner.step()
    item = get(client, check["id"])["items"][0]
    base = f"{API}/challan-checks/{check['id']}"
    for path in (
        base,
        f"{base}/captcha",
        f"{base}/items/{item['id']}/pictures/1",
        f"{API}/vehicles/{vehicle['id']}/challan-checks",
    ):
        assert employee_client.get(path).status_code == 404, path
        assert anon_client.get(path).status_code == 401, path
    assert start(employee_client, vehicle["id"]).status_code == 404
    assert answer(employee_client, check["id"]).status_code == 404
    assert employee_client.post(f"{base}/new-captcha").status_code == 404


def test_assigned_employee_may_check(
    client, make_client, make_user, runner, make_vehicle
):
    employee = make_user("employee")
    vehicle = make_vehicle(assigned_to=employee.id)
    staff = make_client(employee)
    check = started(staff, runner, vehicle["id"])
    assert check["status"] == "waiting_captcha"
    assert check["requested_by"]["id"] == employee.id


def test_post_needs_csrf(make_client, admin_user, make_vehicle):
    vehicle = make_vehicle()
    no_csrf = make_client(admin_user)
    del no_csrf.headers["X-CSRF-Token"]
    assert start(no_csrf, vehicle["id"]).status_code == 403


def test_unknown_ids_are_404(client):
    assert client.get(f"{API}/challan-checks/999999").status_code == 404
    assert start(client, 999999).status_code == 404


# ---------- history and clean-up ----------


def test_recent_checks_latest_first(client, runner, make_vehicle):
    vehicle = make_vehicle()
    first = started(client, runner, vehicle["id"])
    answer(client, first["id"])
    runner.step()
    second = start(client, vehicle["id"]).json()
    listed = client.get(f"{API}/vehicles/{vehicle['id']}/challan-checks?limit=5")
    assert listed.status_code == 200
    assert [c["id"] for c in listed.json()] == [second["id"], first["id"]]
    assert listed.json()[1]["total_amount"] == "2500.00"
    one = client.get(f"{API}/vehicles/{vehicle['id']}/challan-checks?limit=1")
    assert len(one.json()) == 1
    assert (
        client.get(f"{API}/vehicles/{vehicle['id']}/challan-checks?limit=0").status_code
        == 422
    )


def test_cleanup_removes_old_pictures_keeps_summary(
    client, runner, make_vehicle, db_session
):
    db_session.execute(text("DELETE FROM daily_runs WHERE name = 'data_cleanup'"))
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    answer(client, check["id"])
    runner.step()
    db_session.execute(
        update(ChallanPicture).values(created_at=text("now() - interval '8 days'"))
    )
    db_session.execute(
        update(ChallanCheck)
        .where(ChallanCheck.id == check["id"])
        .values(
            captcha_png=b"left over",
            updated_at=text("now() - interval '8 days'"),
        )
    )
    cleanup_service.run_daily(db_session)
    assert db_session.scalars(select(ChallanPicture)).all() == []
    db_session.expire_all()
    assert db_session.get(ChallanCheck, check["id"]).captcha_png is None
    check = get(client, check["id"])
    assert check["status"] == "done"
    assert check["total_amount"] == "2500.00"
    item = check["items"][0]
    assert item["picture_count"] == 2 and item["pictures_available"] is False
    gone = client.get(
        f"{API}/challan-checks/{check['id']}/items/{item['id']}/pictures/1"
    )
    assert gone.status_code == 404
    assert "7 days" in gone.json()["detail"]


def test_run_forever_works_then_stops(client, runner, make_vehicle, provider):
    vehicle = make_vehicle()
    check = start(client, vehicle["id"]).json()
    runner.run_forever(lambda: bool(provider.opened), interval=0)
    # One pass opened the page; stopping closed it and ended the check.
    check = get(client, check["id"])
    assert check["status"] == "failed"
    assert "interrupted" in check["message"]
    assert runner.pages == {}
    assert provider.opened[0].closed is True


# ---------- a stuck worker cannot hold checks (review B-1, S-1, S-6, N-10) ----------


def test_hung_answer_frees_its_place_under_the_limit(
    client, runner, make_vehicle, db_session
):
    ids = [make_vehicle(f"GA07AB{n}111")["id"] for n in range(1, 5)]
    checks = [started(client, runner, vehicle_id) for vehicle_id in ids[:3]]
    # The answer is sent, but the worker's page call hangs: the runner
    # never comes back to it (no further steps), while its lease is kept.
    answer(client, checks[0]["id"])
    assert start(client, ids[3]).status_code == 429
    _backdate(db_session, checks[0]["id"], updated_at="7 minutes")
    response = start(client, ids[3])
    assert response.status_code == 202, response.text
    hung = get(client, checks[0]["id"])
    assert hung["status"] == "failed"
    assert hung["message"] == "The e-Challan site did not respond. Try again."


def test_claimed_start_and_total_deadlines(client, runner, make_vehicle, db_session):
    first = make_vehicle("GA07AB1111")
    check = start(client, first["id"]).json()
    db_session.execute(
        update(ChallanCheck)
        .where(ChallanCheck.id == check["id"])
        .values(
            runner_id="other",
            lease_expires_at=text("clock_timestamp() + interval '1 minute'"),
            updated_at=text("clock_timestamp() - interval '4 minutes'"),
        )
    )
    assert get(client, check["id"])["status"] == "failed"

    second = started(client, runner, make_vehicle("GA07AB2222")["id"])
    _backdate(db_session, second["id"], created_at="21 minutes")
    assert get(client, second["id"])["status"] == "failed"


def test_leases_are_not_renewed_while_the_runner_is_stuck(runner, db_session):
    stopped = []
    runner._on_stuck = lambda: stopped.append(True)
    runner._last_progress -= 300  # 5 minutes without progress
    assert runner.renew() is False
    assert stopped == []
    runner._last_progress -= 400  # over 10 minutes: the worker is stopped
    assert runner.renew() is False
    assert runner.renew() is False
    assert stopped == [True]
    runner.progress()
    assert runner.renew() is True


def test_lease_not_renewed_by_a_stuck_runner_expires_the_check(
    client, runner, make_vehicle, db_session
):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    runner._last_progress -= 300
    _backdate(db_session, check["id"], lease_expires_at="1 second")
    assert runner.renew() is False
    assert get(client, check["id"])["status"] == "failed"


def test_other_checks_are_served_while_pictures_are_read(
    client, runner, make_vehicle, db_session
):
    a = started(client, runner, make_vehicle("GA07AB1111")["id"])
    b = started(client, runner, make_vehicle("GA07AB2222")["id"])
    answer(client, a["id"])
    answer(client, b["id"])
    runner.step()
    a_row = db_session.get(ChallanCheck, a["id"])
    b_row = db_session.get(ChallanCheck, b["id"])
    assert a_row.status == b_row.status == "done"
    # B was finished between A's rows, before A itself.
    assert b_row.finished_at < a_row.finished_at


def test_answer_while_a_new_captcha_is_loading_is_refused(client, runner, make_vehicle):
    vehicle = make_vehicle()
    check = started(client, runner, vehicle["id"])
    client.post(f"{API}/challan-checks/{check['id']}/new-captcha")
    refused = answer(client, check["id"])
    assert refused.status_code == 409
    assert refused.json()["detail"] == "A new picture is loading; type the new letters."
    runner.step()
    assert answer(client, check["id"]).status_code == 202


def test_polling_one_check_ends_only_that_check(
    client, runner, make_vehicle, db_session
):
    a = started(client, runner, make_vehicle("GA07AB1111")["id"])
    b = started(client, runner, make_vehicle("GA07AB2222")["id"])
    _backdate(db_session, a["id"], captcha_at="6 minutes")
    _backdate(db_session, b["id"], captcha_at="6 minutes")
    assert get(client, a["id"])["status"] == "expired"
    db_session.expire_all()
    assert db_session.get(ChallanCheck, b["id"]).status == "waiting_captcha"


# ---------- going to the payment page ----------


def found(client, runner, vehicle_id):
    check = started(client, runner, vehicle_id)
    assert answer(client, check["id"]).status_code == 202
    runner.step()
    return get(client, check["id"])


def payment_path(check, item):
    return f"{API}/challan-checks/{check['id']}/items/{item['id']}/payment"


def test_payment_page_is_prepared_once(
    client, runner, provider, make_vehicle, db_session
):
    vehicle = make_vehicle()
    check = found(client, runner, vehicle["id"])
    status_item, item = check["items"]
    assert (status_item["can_prepare_payment"], item["can_prepare_payment"]) == (
        False,
        True,
    )
    site = provider.opened[0]
    assert not site.closed  # kept for the payment
    path = payment_path(check, item)
    assert client.get(path).status_code == 404

    first = client.post(path)
    assert first.status_code == 202, first.text
    assert first.json()["status"] == "starting"
    assert client.post(path).json()["id"] == first.json()["id"]
    runner.step()
    ready = client.get(path).json()
    assert ready["status"] == "ready"
    assert ready["echallan_no"] == "000000000002"
    assert ready["amount"] == "500.00"
    assert ready["challan_no"] == item["challan_no"]
    assert ready["payment_url"].startswith("https://echallanpg.goa.gov.in/")
    assert site.closed and not runner.held

    # Again, also from a new check of the same challan: the same payment.
    assert client.post(path).json()["id"] == ready["id"]
    again = found(client, runner, vehicle["id"])
    second = client.post(payment_path(again, again["items"][1])).json()
    assert (second["id"], second["status"]) == (ready["id"], "ready")
    assert len(db_session.scalars(select(ChallanPayment)).all()) == 1
    audits = db_session.scalars(
        select(AuditLog)
        .where(AuditLog.action.like("challan_payment_%"))
        .order_by(AuditLog.id)
    ).all()
    assert [a.action for a in audits] == [
        "challan_payment_started",
        "challan_payment_ready",
    ]
    assert json.loads(audits[0].details)["item_id"] == item["id"]


def test_payment_is_not_offered_for_other_challans(client, runner, make_vehicle):
    check = found(client, runner, make_vehicle()["id"])
    response = client.post(payment_path(check, check["items"][0]))
    assert response.status_code == 409
    assert client.post(payment_path(check, {"id": 999999})).status_code == 404


def test_other_states_are_not_offered(client, runner, make_vehicle, db_session):
    check = found(client, runner, make_vehicle()["id"])
    db_session.execute(text("UPDATE challan_check_items SET state = 'MH'"))
    db_session.commit()
    assert not get(client, check["id"])["items"][1]["can_prepare_payment"]
    assert client.post(payment_path(check, check["items"][1])).status_code == 409


def test_payment_needs_a_fresh_list(client, runner, provider, make_vehicle, db_session):
    check = found(client, runner, make_vehicle()["id"])
    db_session.execute(
        update(ChallanCheck).values(finished_at=text("now() - interval '6 minutes'"))
    )
    db_session.commit()
    response = client.post(payment_path(check, check["items"][1]))
    assert response.status_code == 409
    assert "check the challans again" in response.json()["detail"]
    # The runner lets go of the page too.
    page, _ = runner.held[check["id"]]
    runner.held[check["id"]] = (page, 0.0)
    runner.step()
    assert provider.opened[0].closed and not runner.held


def test_payment_after_the_page_was_closed(client, runner, make_vehicle):
    check = found(client, runner, make_vehicle()["id"])
    runner._drop_held(keep=0)
    path = payment_path(check, check["items"][1])
    client.post(path)
    runner.step()
    failed = client.get(path).json()
    assert failed["status"] == "failed"
    assert "not started" in failed["message"]
    # A failed one is never tried again from the same list.
    assert client.post(path).json()["status"] == "failed"


@pytest.mark.parametrize("error", [ChallanSiteError("The site says no."), ValueError()])
def test_payment_failure_is_explained(
    client, runner, provider, make_vehicle, monkeypatch, error
):
    check = found(client, runner, make_vehicle()["id"])
    calls = []

    def fail(*args):
        calls.append(args)
        raise error

    monkeypatch.setattr(provider.opened[0], "prepare_payment", fail)
    path = payment_path(check, check["items"][1])
    client.post(path)
    runner.step()
    runner.step()
    failed = client.get(path).json()
    assert failed["status"] == "failed" and failed["message"]
    assert failed["payment_url"] is None
    assert len(calls) == 1
    assert provider.opened[0].closed


@pytest.mark.parametrize(
    ("taken", "says"),
    [(None, "was not started"), ("now() - interval '5 minutes'", "may have recorded")],
)
def test_overdue_payment_says_what_is_known(
    client, runner, make_vehicle, db_session, taken, says
):
    check = found(client, runner, make_vehicle()["id"])
    path = payment_path(check, check["items"][1])
    client.post(path)
    values = {"created_at": text("now() - interval '9 minutes'")}
    if taken:
        values["taken_at"] = text(taken)
    db_session.execute(update(ChallanPayment).values(**values))
    db_session.commit()
    failed = client.get(path).json()
    assert failed["status"] == "failed"
    assert says in failed["message"]


def test_result_survives_a_failed_save(
    client, runner, make_vehicle, provider, monkeypatch
):
    """The page got ready but saving failed once: it is saved later, never
    reported as not started and never pressed again."""
    check = found(client, runner, make_vehicle()["id"])
    path = payment_path(check, check["items"][1])
    client.post(path)
    save, calls = runner._save_payment, []

    def fail_once(*args, **kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            raise RuntimeError("database gone")
        return save(*args, **kwargs)

    monkeypatch.setattr(runner, "_save_payment", fail_once)
    with pytest.raises(RuntimeError):
        runner.step()
    assert client.get(path).json()["status"] == "starting"
    runner.step()
    assert client.get(path).json()["status"] == "ready"
    assert not runner._unsaved


def test_a_late_success_is_kept(client, runner, make_vehicle, provider, monkeypatch):
    check = found(client, runner, make_vehicle()["id"])
    path = payment_path(check, check["items"][1])
    client.post(path)
    site = provider.opened[0]
    prepare = site.prepare_payment

    def slow(*args):
        with runner._scope() as db:
            db.execute(update(ChallanPayment).values(status="failed", message="Late."))
            db.commit()
        return prepare(*args)

    monkeypatch.setattr(site, "prepare_payment", slow)
    runner.step()
    ready = client.get(path).json()
    assert (ready["status"], ready["message"]) == ("ready", None)


def test_an_ended_payment_is_never_taken_to_the_site(
    client, runner, make_vehicle, provider, monkeypatch, db_session
):
    check = found(client, runner, make_vehicle()["id"])
    client.post(payment_path(check, check["items"][1]))
    db_session.execute(update(ChallanPayment).values(status="failed"))
    db_session.commit()
    pressed = []
    monkeypatch.setattr(
        provider.opened[0], "prepare_payment", lambda *a: pressed.append(a)
    )
    runner.step()
    assert not pressed


def test_an_older_list_cannot_start_it_again(
    client, runner, make_vehicle, provider, monkeypatch
):
    vehicle = make_vehicle()
    first = found(client, runner, vehicle["id"])
    second = found(client, runner, vehicle["id"])
    pressed = []

    def fail(*args):
        pressed.append(args)
        raise ChallanSiteError("Too slow.")

    for site in provider.opened:
        monkeypatch.setattr(site, "prepare_payment", fail)
    client.post(payment_path(first, first["items"][1]))
    runner.step()
    response = client.post(payment_path(second, second["items"][1]))
    assert response.status_code == 409
    runner.step()
    assert len(pressed) == 1


def test_a_changed_amount_does_not_reuse_the_payment(
    client, runner, make_vehicle, db_session
):
    vehicle = make_vehicle()
    first = found(client, runner, vehicle["id"])
    client.post(payment_path(first, first["items"][1]))
    runner.step()
    second = found(client, runner, vehicle["id"])
    item = second["items"][1]
    db_session.execute(
        text("UPDATE challan_check_items SET amount = 900 WHERE id = :id"),
        {"id": item["id"]},
    )
    db_session.commit()
    assert client.post(payment_path(second, item)).status_code == 409


def test_one_payment_per_step_and_waiting_pages_stay(
    client, runner, provider, make_vehicle
):
    checks = [
        found(client, runner, make_vehicle(f"GA 07 AB 123{n}")["id"]) for n in (1, 2)
    ]
    paths = [payment_path(c, c["items"][1]) for c in checks]
    for path in paths:
        client.post(path)
    runner.step()
    assert [client.get(p).json()["status"] for p in paths] == ["ready", "starting"]
    runner._drop_held(keep=0)
    assert not provider.opened[1].closed
    runner.step()
    assert client.get(paths[1]).json()["status"] == "ready"


def test_stopping_ends_waiting_payments(client, runner, make_vehicle):
    check = found(client, runner, make_vehicle()["id"])
    path = payment_path(check, check["items"][1])
    client.post(path)
    runner.shutdown()
    failed = client.get(path).json()
    assert failed["status"] == "failed" and "was not started" in failed["message"]


def test_kept_pages_give_way_to_new_checks(client, runner, provider, make_vehicle):
    for n in range(1, 5):
        found(client, runner, make_vehicle(f"GA 07 AB 123{n}")["id"])
    assert len(runner.held) <= 3
    assert provider.opened[0].closed and not provider.opened[3].closed
    runner.shutdown()
    assert all(s.closed for s in provider.opened)


def test_payment_access_follows_the_vehicle(
    client, make_client, make_user, runner, make_vehicle
):
    check = found(client, runner, make_vehicle()["id"])
    path = payment_path(check, check["items"][1])
    client.post(path)
    other = make_client(make_user(role="employee"))
    assert other.post(path).status_code == 404
    assert other.get(path).status_code == 404
