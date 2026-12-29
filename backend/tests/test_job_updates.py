"""Client "Phase 4 — jobs and fees" (owner decisions, 12 Dec 2026):

- three job states (pending, completed, cancelled), with a data migration;
- remarks and follow-ups on jobs (POST/GET /jobs/{id}/updates), the
  follow_up_due flag, filter and counts, and follow-up reminders;
- two fee types (expense, department), with a data migration; new receipts
  print the new labels while old receipts reprint as first printed.

All data is fake.
"""

import importlib.util
import itertools
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from pypdf import PdfReader
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError

from app.models import AuditLog, Job, Notification, Receipt
from app.repositories.readiness_repository import business_today
from app.services import follow_up_service

API = "/api/v1"
JOBS = f"{API}/jobs"
IST = ZoneInfo("Asia/Kolkata")
_keys = itertools.count(1)


@pytest.fixture
def customer(make_customer):
    return make_customer(name="Kavya Rao")


@pytest.fixture
def service(make_service):
    return make_service(name="PAN card")  # fixed fee 100.00


@pytest.fixture
def new_job(client, customer, service):
    def _make(as_client=None, **extra):
        response = (as_client or client).post(
            JOBS,
            json={
                "customer_id": customer.id,
                "service_id": service.id,
                "title": "PAN card application",
                **extra,
            },
        )
        assert response.status_code == 201, response.text
        return response.json()

    return _make


@pytest.fixture
def job(new_job):
    return new_job()


def post_update(client, job_id, remark="Called the customer", outcome="follow_up", **x):
    return client.post(
        f"{JOBS}/{job_id}/updates", json={"remark": remark, "outcome": outcome, **x}
    )


def at(value: str) -> datetime:
    return datetime.fromisoformat(value)


def soon(**delta) -> str:
    return (datetime.now(UTC) + timedelta(**delta)).isoformat()


def set_follow_up(db_session, job_id, when):
    db_session.expire_all()
    db_session.get(Job, job_id).follow_up_at = when
    db_session.flush()


# ---------- the updates endpoint ----------


def test_follow_up_with_a_given_time(client, admin_user, job, db_session):
    when = soon(days=2)
    response = post_update(client, job["id"], "Asked for the photo", follow_up_at=when)
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["job_id"] == job["id"]
    assert (body["remark"], body["outcome"]) == ("Asked for the photo", "follow_up")
    assert at(body["follow_up_at"]) == at(when)
    assert body["created_by"] == {"id": admin_user.id, "name": admin_user.name}

    read = client.get(f"{JOBS}/{job['id']}").json()
    assert read["status"] == "pending"
    assert read["latest_remark"] == "Asked for the photo"
    assert at(read["follow_up_at"]) == at(when)
    assert read["follow_up_due"] is False


def test_follow_up_defaults_to_24_hours_without_a_due_date(client, job):
    before = datetime.now(UTC)
    body = post_update(client, job["id"]).json()
    after = datetime.now(UTC)
    follow_up = at(body["follow_up_at"])
    assert before + timedelta(hours=24) <= follow_up <= after + timedelta(hours=24)


def test_follow_up_defaults_to_the_due_date_when_ahead(client, new_job, db_session):
    due = business_today(db_session) + timedelta(days=3)
    job = new_job(due_date=due.isoformat())
    body = post_update(client, job["id"]).json()
    expected = datetime(due.year, due.month, due.day, 10, 0, tzinfo=IST)
    assert at(body["follow_up_at"]) == expected


@pytest.mark.parametrize("days_ago", [0, 2])
def test_a_due_date_already_past_falls_back_to_24_hours(
    client, new_job, db_session, days_ago
):
    """10:00 IST on the due date, if that is already past, is not used: the
    follow-up is 24 hours from now. (Today's 10:00 IST may still be ahead
    when the test runs early in the morning; then it is used.)"""
    due = business_today(db_session) - timedelta(days=days_ago)
    job = new_job(due_date=due.isoformat())
    on_due_date = datetime(due.year, due.month, due.day, 10, 0, tzinfo=IST)
    before = datetime.now(UTC)
    body = post_update(client, job["id"]).json()
    follow_up = at(body["follow_up_at"])
    if on_due_date > before:  # today, before 10:00 IST
        assert follow_up == on_due_date
    else:
        assert follow_up >= before + timedelta(hours=24)


@pytest.mark.parametrize(
    "body",
    [
        {"outcome": "follow_up"},  # no remark
        {"remark": "", "outcome": "follow_up"},
        {"remark": "   ", "outcome": "follow_up"},
        {"remark": "x" * 2001, "outcome": "follow_up"},
        {"remark": "ok"},  # no outcome
        {"remark": "ok", "outcome": "later"},
        {"remark": "ok", "outcome": "follow_up", "follow_up_at": "tomorrow"},
        # A time without a zone is ambiguous: refused.
        {"remark": "ok", "outcome": "follow_up", "follow_up_at": "2030-01-01T10:00"},
        {"remark": "ok", "outcome": "end_service", "follow_up_at": soon(days=1)},
        {"remark": "ok", "outcome": "follow_up", "created_by": 1},
    ],
)
def test_update_validation(client, job, body):
    response = client.post(f"{JOBS}/{job['id']}/updates", json=body)
    assert response.status_code == 422, response.text


def test_a_follow_up_time_in_the_past_is_refused(client, job, db_session):
    response = post_update(client, job["id"], follow_up_at=soon(minutes=-1))
    assert response.status_code == 422
    assert response.json() == {"detail": "The follow-up time must be in the future."}
    assert client.get(f"{JOBS}/{job['id']}/updates").json() == []


def test_remark_of_2000_characters_is_accepted(client, job):
    assert post_update(client, job["id"], "x" * 2000).status_code == 201


def test_end_service_completes_the_job(client, admin_user, job, db_session):
    post_update(client, job["id"], "Documents collected")
    response = post_update(client, job["id"], "PAN card delivered", "end_service")
    assert response.status_code == 201, response.text
    assert response.json()["follow_up_at"] is None

    read = client.get(f"{JOBS}/{job['id']}").json()
    assert read["status"] == "completed"
    assert read["follow_up_at"] is None
    assert read["follow_up_due"] is False
    assert read["latest_remark"] == "PAN card delivered"
    history = client.get(f"{JOBS}/{job['id']}/status-history").json()
    assert (history[-1]["old_status"], history[-1]["new_status"]) == (
        "pending",
        "completed",
    )
    assert history[-1]["changed_by"]["id"] == admin_user.id


def test_updates_are_listed_newest_first(client, job):
    for remark in ("First call", "Second call", "Third call"):
        post_update(client, job["id"], remark)
    updates = client.get(f"{JOBS}/{job['id']}/updates").json()
    assert [u["remark"] for u in updates] == ["Third call", "Second call", "First call"]


def test_follow_up_reopens_a_completed_job(client, job):
    assert (
        client.post(f"{JOBS}/{job['id']}/status", json={"status": "completed"})
    ).status_code == 200
    when = soon(days=1)
    response = post_update(client, job["id"], "Customer came back", follow_up_at=when)
    assert response.status_code == 201, response.text
    read = client.get(f"{JOBS}/{job['id']}").json()
    assert read["status"] == "pending"
    assert at(read["follow_up_at"]) == at(when)
    history = client.get(f"{JOBS}/{job['id']}/status-history").json()
    assert (history[-1]["old_status"], history[-1]["new_status"]) == (
        "completed",
        "pending",
    )


def test_end_service_on_a_completed_job_only_adds_the_remark(client, job):
    client.post(f"{JOBS}/{job['id']}/status", json={"status": "completed"})
    history_before = client.get(f"{JOBS}/{job['id']}/status-history").json()
    response = post_update(client, job["id"], "Receipt collected", "end_service")
    assert response.status_code == 201
    read = client.get(f"{JOBS}/{job['id']}").json()
    assert (read["status"], read["latest_remark"]) == ("completed", "Receipt collected")
    assert client.get(f"{JOBS}/{job['id']}/status-history").json() == history_before


@pytest.mark.parametrize("outcome", ["follow_up", "end_service"])
def test_cancelled_jobs_take_no_updates(client, job, outcome):
    client.post(f"{JOBS}/{job['id']}/cancel", json={"reason": "Customer withdrew"})
    response = post_update(client, job["id"], "Too late", outcome)
    assert response.status_code == 409
    assert response.json() == {
        "detail": "This job is cancelled, so it cannot be changed."
    }
    assert client.get(f"{JOBS}/{job['id']}/updates").json() == []


def test_cancelling_clears_the_follow_up(client, job):
    post_update(client, job["id"])
    client.post(f"{JOBS}/{job['id']}/cancel", json={"reason": "Customer withdrew"})
    assert client.get(f"{JOBS}/{job['id']}").json()["follow_up_at"] is None


def test_completing_by_status_clears_the_follow_up(client, job):
    post_update(client, job["id"])
    done = client.post(f"{JOBS}/{job['id']}/status", json={"status": "completed"})
    assert done.json()["follow_up_at"] is None


def test_unknown_job(client):
    assert post_update(client, 999999).status_code == 404
    assert client.get(f"{JOBS}/999999/updates").status_code == 404


def test_updates_are_audited_without_the_remark_text(
    client, admin_user, job, db_session
):
    post_update(client, job["id"], "Spoke to Kavya about the photo")
    entry = db_session.scalar(
        select(AuditLog).where(
            AuditLog.action == "job_update_added", AuditLog.entity_id == job["id"]
        )
    )
    assert entry.user_id == admin_user.id
    details = json.loads(entry.details)
    assert details["outcome"] == "follow_up"
    assert (details["from"], details["to"]) == ("pending", "pending")
    assert details["remark_length"] == len("Spoke to Kavya about the photo")
    assert "Kavya" not in entry.details


# ---------- permissions ----------


def test_updates_need_sign_in_and_csrf(anon_client, client, job):
    assert post_update(anon_client, job["id"]).status_code == 401
    assert anon_client.get(f"{JOBS}/{job['id']}/updates").status_code == 401
    del client.headers["X-CSRF-Token"]
    assert post_update(client, job["id"]).status_code == 403


def test_employees_update_only_their_assigned_jobs(
    client, employee_client, employee_user, job
):
    assert post_update(employee_client, job["id"]).status_code == 404
    assert employee_client.get(f"{JOBS}/{job['id']}/updates").status_code == 404

    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})
    assert post_update(employee_client, job["id"], "Mine now").status_code == 201
    done = post_update(employee_client, job["id"], "Delivered", "end_service")
    assert done.status_code == 201
    # The same people may reopen it.
    again = post_update(employee_client, job["id"], "One more thing")
    assert again.status_code == 201
    updates = employee_client.get(f"{JOBS}/{job['id']}/updates").json()
    assert [u["created_by"]["id"] for u in updates] == [employee_user.id] * 3
    assert employee_client.get(f"{JOBS}/{job['id']}").json()["status"] == "pending"


def test_employee_taken_off_the_job_loses_access(
    client, employee_client, employee_user, job
):
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})
    client.delete(f"{JOBS}/{job['id']}/assignments/{employee_user.id}")
    assert post_update(employee_client, job["id"]).status_code == 404


def test_employee_still_cannot_cancel(client, employee_client, employee_user, job):
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})
    response = employee_client.post(f"{JOBS}/{job['id']}/cancel", json={"reason": "x"})
    assert response.status_code == 403


# ---------- follow_up_due: flag, filter, counts ----------


def test_follow_up_due_flag_filter_and_counts(
    client, employee_client, employee_user, new_job, db_session
):
    past = datetime.now(UTC) - timedelta(minutes=5)
    due_mine = new_job(as_client=employee_client)
    due_other = new_job()
    later = new_job(as_client=employee_client)
    finished = new_job()
    for j in (due_mine, due_other, later, finished):
        post_update(client, j["id"])
    set_follow_up(db_session, due_mine["id"], past)
    set_follow_up(db_session, due_other["id"], past)
    client.post(f"{JOBS}/{finished['id']}/status", json={"status": "completed"})
    set_follow_up(db_session, finished["id"], past)  # not pending: never due

    assert client.get(f"{JOBS}/{due_mine['id']}").json()["follow_up_due"] is True
    assert client.get(f"{JOBS}/{later['id']}").json()["follow_up_due"] is False

    def found(c):
        body = c.get(JOBS, params={"follow_up_due": "true"}).json()
        return {j["id"] for j in body["items"]}

    assert found(client) == {due_mine["id"], due_other["id"]}
    assert found(employee_client) == {due_mine["id"]}
    everything = client.get(JOBS).json()["total"]
    assert client.get(JOBS, params={"follow_up_due": "false"}).json()["total"] == (
        everything
    )

    assert client.get(f"{API}/dashboard").json()["jobs"]["follow_ups_due"] == 2
    assert employee_client.get(f"{API}/dashboard").json()["jobs"]["follow_ups_due"] == 1
    assert client.get(f"{API}/work-queue").json()["jobs_follow_up_due"] == 2
    queue = employee_client.get(f"{API}/work-queue").json()
    assert queue["jobs_follow_up_due"] == 1
    assert "jobs_ready_to_resume" not in queue


def test_follow_up_due_combines_with_other_filters(client, new_job, db_session):
    first, second = new_job(), new_job()
    for j in (first, second):
        post_update(client, j["id"])
        set_follow_up(db_session, j["id"], datetime.now(UTC) - timedelta(hours=1))
    body = client.get(
        JOBS, params={"follow_up_due": "true", "search": second["job_number"]}
    ).json()
    assert [j["id"] for j in body["items"]] == [second["id"]]


def test_dashboard_open_counts_have_pending_only(client, job):
    body = client.get(f"{API}/dashboard").json()
    assert body["jobs"]["open"] == {"pending": 1}
    assert body["jobs"]["follow_ups_due"] == 0


# ---------- follow-up reminders ----------


def follow_up_notes(db_session, job_id=None):
    conditions = [Notification.kind == "follow_up_due"]
    if job_id is not None:
        conditions.append(Notification.job_id == job_id)
    return db_session.scalars(
        select(Notification).where(*conditions).order_by(Notification.id)
    ).all()


def later(hours=1):
    return datetime.now(UTC) + timedelta(hours=hours)


def test_reminder_goes_once_to_the_assigned_employee(
    client, employee_user, job, db_session
):
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})
    post_update(client, job["id"], follow_up_at=soon(minutes=30))

    assert follow_up_service.run(db_session, now=datetime.now(UTC)) == 0  # not yet
    assert follow_up_service.run(db_session, now=later()) == 1
    [note] = follow_up_notes(db_session, job["id"])
    assert note.user_id == employee_user.id
    assert note.title == (
        f"Follow-up due: what is the status of job {job['job_number']}?"
    )
    assert "Kavya Rao" in note.body
    assert note.read_at is None
    # Every later loop: nothing new.
    assert follow_up_service.run(db_session, now=later(2)) == 0
    assert len(follow_up_notes(db_session, job["id"])) == 1


def test_a_new_follow_up_time_is_a_new_reminder(client, employee_user, job, db_session):
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})
    post_update(client, job["id"], follow_up_at=soon(minutes=30))
    follow_up_service.run(db_session, now=later())
    # The employee answers: the old reminder is settled, a new time is set.
    post_update(client, job["id"], "Still waiting", follow_up_at=soon(hours=3))
    [first] = follow_up_notes(db_session, job["id"])
    db_session.refresh(first)
    assert first.read_at is not None
    assert follow_up_service.run(db_session, now=later(2)) == 0
    assert follow_up_service.run(db_session, now=later(4)) == 1
    assert len(follow_up_notes(db_session, job["id"])) == 2


def test_reminder_goes_to_the_creator_when_nobody_is_assigned(
    client, admin_user, job, db_session
):
    post_update(client, job["id"])
    assert follow_up_service.run(db_session, now=later(25)) == 1
    [note] = follow_up_notes(db_session, job["id"])
    assert note.user_id == admin_user.id


def test_first_active_assignee_is_told_and_inactive_people_are_skipped(
    client, make_user, job, db_session
):
    first, second = make_user("employee"), make_user("employee")
    for user in (first, second):
        client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": user.id})
    post_update(client, job["id"])
    first.is_active = False
    db_session.flush()
    follow_up_service.run(db_session, now=later(25))
    assert [n.user_id for n in follow_up_notes(db_session, job["id"])] == [second.id]


def nobody_responsible(db_session, job_id):
    db_session.expire_all()
    db_session.get(Job, job_id).created_by = None
    db_session.flush()


def test_without_anyone_responsible_the_admins_are_reminded(
    client, admin_user, make_user, job, db_session
):
    """Audit, 29 Dec 2026: nobody was told before."""
    other_admin = make_user("admin", name="Second Admin")
    make_user("employee", name="Someone else")
    post_update(client, job["id"])
    nobody_responsible(db_session, job["id"])
    assert follow_up_service.run(db_session, now=later(25)) == 2
    assert {n.user_id for n in follow_up_notes(db_session, job["id"])} == {
        admin_user.id,
        other_admin.id,
    }


def test_nobody_to_tell_means_no_reminder(client, admin_user, job, db_session):
    post_update(client, job["id"])
    nobody_responsible(db_session, job["id"])
    admin_user.is_active = False
    db_session.flush()
    assert follow_up_service.run(db_session, now=later(25)) == 0


# ---------- overdue jobs nobody was asked about (audit, 29 Dec 2026) ----------


def yesterday(db_session):
    return business_today(db_session) - timedelta(days=1)


def test_an_overdue_job_without_a_remark_tells_someone_once(
    client, employee_user, new_job, db_session
):
    due = yesterday(db_session)
    late = new_job(due_date=due.isoformat())
    new_job(due_date=business_today(db_session).isoformat())  # not over yet
    new_job()  # no due date
    client.post(f"{JOBS}/{late['id']}/assignments", json={"user_id": employee_user.id})

    now = datetime.now(UTC)
    assert follow_up_service.run(db_session, now=now) == 1
    [note] = follow_up_notes(db_session)
    assert (note.job_id, note.user_id) == (late["id"], employee_user.id)
    assert note.title == (
        f"Overdue: job {late['job_number']} was due on {due:%d-%m-%Y}"
    )
    assert follow_up_service.run(db_session, now=now) == 0


@pytest.mark.parametrize("what", ["remark", "complete", "cancel", "new date"])
def test_the_overdue_notice_is_settled(client, new_job, db_session, what):
    late = new_job(due_date=yesterday(db_session).isoformat())
    now = datetime.now(UTC)
    assert follow_up_service.run(db_session, now=now) == 1
    url = f"{JOBS}/{late['id']}"
    match what:
        case "remark":
            post_update(client, late["id"])
        case "complete":
            client.post(f"{url}/status", json={"status": "completed"})
        case "cancel":
            client.post(f"{url}/cancel", json={"reason": "Withdrawn"})
        case "new date":
            tomorrow = business_today(db_session) + timedelta(days=1)
            client.patch(url, json={"due_date": tomorrow.isoformat()})
    [note] = follow_up_notes(db_session, late["id"])
    db_session.refresh(note)
    assert note.read_at is not None
    assert follow_up_service.run(db_session, now=now) == 0


def test_a_new_due_date_that_passes_is_a_new_notice(client, new_job, db_session):
    late = new_job(due_date=yesterday(db_session).isoformat())
    now = datetime.now(UTC)
    follow_up_service.run(db_session, now=now)
    today = business_today(db_session)
    client.patch(f"{JOBS}/{late['id']}", json={"due_date": today.isoformat()})
    assert follow_up_service.run(db_session, now=now) == 0
    assert follow_up_service.run(db_session, now=now + timedelta(days=1)) == 1


def test_overdue_uses_the_date_in_india(client, new_job, db_session):
    today = business_today(db_session)
    new_job(due_date=today.isoformat())
    midnight = datetime(today.year, today.month, today.day, tzinfo=IST) + timedelta(1)
    before, after = midnight - timedelta(minutes=1), midnight + timedelta(minutes=1)
    assert follow_up_service.run(db_session, now=before.astimezone(UTC)) == 0
    assert follow_up_service.run(db_session, now=after.astimezone(UTC)) == 1


@pytest.mark.parametrize("close", ["complete", "cancel"])
def test_closed_jobs_get_no_reminders_and_old_ones_are_settled(
    client, employee_user, job, db_session, close
):
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})
    post_update(client, job["id"])
    follow_up_service.run(db_session, now=later(25))
    if close == "complete":
        client.post(f"{JOBS}/{job['id']}/status", json={"status": "completed"})
    else:
        client.post(f"{JOBS}/{job['id']}/cancel", json={"reason": "Withdrawn"})
    [note] = follow_up_notes(db_session, job["id"])
    db_session.refresh(note)
    assert note.read_at is not None
    assert follow_up_service.run(db_session, now=later(50)) == 0


def test_unassigning_settles_the_reminder(client, employee_user, job, db_session):
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})
    post_update(client, job["id"])
    follow_up_service.run(db_session, now=later(25))
    client.delete(f"{JOBS}/{job['id']}/assignments/{employee_user.id}")
    [note] = follow_up_notes(db_session, job["id"])
    db_session.refresh(note)
    assert note.read_at is not None


def test_reminders_show_in_the_inbox(
    client, employee_client, employee_user, job, db_session
):
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})
    post_update(client, job["id"])
    follow_up_service.run(db_session, now=later(25))
    inbox = employee_client.get(f"{API}/notifications").json()["items"]
    assert [(n["kind"], n["job_id"]) for n in inbox if n["kind"] != "job_assigned"] == [
        ("follow_up_due", job["id"])
    ]


def test_the_worker_registers_the_reminders():
    from app.workers import handlers  # noqa: F401
    from app.workers.registry import maintenance_jobs

    assert follow_up_service.run in maintenance_jobs()


# ---------- fees: two types ----------


def test_default_fee_is_an_expense_line(client, job):
    body = client.get(f"{JOBS}/{job['id']}/fees").json()
    assert [(f["fee_type"], f["amount"]) for f in body["items"]] == [
        ("expense", "100.00")
    ]
    assert body["totals"] == {
        "expense": "100.00",
        "department": "0.00",
        "total": "100.00",
    }


def pay(client, job_id, amount):
    response = client.post(
        f"{JOBS}/{job_id}/payments",
        json={"amount": amount, "method": "cash"},
        headers={"Idempotency-Key": f"phase4-fees-{next(_keys):06d}"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_billing_invariant_holds_with_both_fee_types(client, new_job, db_session):
    paid, part, over = new_job(), new_job(), new_job()
    for j in (paid, part, over):
        client.post(
            f"{JOBS}/{j['id']}/fees",
            json={"fee_type": "department", "description": "NSDL", "amount": "50"},
        )
    pay(client, paid["id"], "150.00")
    pay(client, part["id"], "40.00")
    pay(client, over["id"], "150.00")
    fee_id = client.get(f"{JOBS}/{over['id']}/fees").json()["items"][1]["id"]
    client.delete(f"{JOBS}/{over['id']}/fees/{fee_id}")  # now overpaid by 50

    report = client.get(f"{API}/reports/billing").json()
    billed, received = Decimal(report["billed"]), Decimal(report["received"])
    pending, overpaid = Decimal(report["pending"]), Decimal(report["overpaid"])
    assert (billed, received, pending, overpaid) == (
        Decimal("400.00"),
        Decimal("340.00"),
        Decimal("110.00"),
        Decimal("50.00"),
    )
    assert billed == received + pending - overpaid
    assert report["by_day"]
    for day in report["by_day"]:
        assert Decimal(day["billed"]) == (
            Decimal(day["received"])
            + Decimal(day["pending"])
            - Decimal(day["overpaid"])
        )


def pdf_text(response) -> str:
    import io

    assert response.status_code == 200, response.text
    return "\n".join(
        p.extract_text() for p in PdfReader(io.BytesIO(response.content)).pages
    )


def test_new_receipts_freeze_the_new_labels(client, job):
    client.post(
        f"{JOBS}/{job['id']}/fees",
        json={"fee_type": "department", "description": "RTO fee", "amount": "50"},
    )
    receipt = pay(client, job["id"], "150.00")["receipt"]
    detail = client.get(f"{API}/receipts/{receipt['id']}").json()
    assert [(f["fee_type"], f["label"]) for f in detail["snapshot"]["fees"]] == [
        ("expense", "Expense"),
        ("department", "Department"),
    ]
    printed = pdf_text(client.post(f"{API}/receipts/{receipt['id']}/print"))
    assert "Expense: PAN card" in printed
    assert "Department: RTO fee" in printed


def test_old_receipts_reprint_with_their_old_labels(client, job, db_session):
    """Snapshots are frozen: a receipt issued before 12 Dec 2026 keeps its
    old fee types and prints the labels it was first printed with."""
    receipt = pay(client, job["id"], "100.00")["receipt"]
    row = db_session.get(Receipt, receipt["id"])
    old = dict(row.snapshot)
    old["fees"] = [
        {"fee_type": "service", "description": "PAN card", "amount": "60.00"},
        {"fee_type": "third_party", "description": "Courier", "amount": "15.00"},
        {"fee_type": "department", "description": "NSDL", "amount": "25.00"},
    ]
    row.snapshot = old
    db_session.flush()

    detail = client.get(f"{API}/receipts/{receipt['id']}")
    assert detail.status_code == 200
    assert [f["fee_type"] for f in detail.json()["snapshot"]["fees"]] == [
        "service",
        "third_party",
        "department",
    ]
    assert all(f["label"] is None for f in detail.json()["snapshot"]["fees"])
    printed = pdf_text(client.post(f"{API}/receipts/{receipt['id']}/print"))
    for line in (
        "Service charge: PAN card",
        "Third-party fee: Courier",
        "Department fee: NSDL",
    ):
        assert line in printed, line
    db_session.refresh(row)
    assert row.snapshot["fees"][0]["fee_type"] == "service"  # never rewritten


# ---------- the migration ----------

MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "e2f3a4b5c6d8_jobs_three_states_follow_ups_fee_types.py"
)


def _migration():
    spec = importlib.util.spec_from_file_location("phase4_jobs_fees", MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(connection, step):
    with Operations.context(MigrationContext.configure(connection)):
        step()


def _insert_job(connection, customer_id, number, status):
    return connection.execute(
        text(
            "INSERT INTO jobs (job_number, customer_id, title, status) "
            "VALUES (:n, :c, 'Old job', :s) RETURNING id"
        ),
        {"n": number, "c": customer_id, "s": status},
    ).scalar()


def _insert_fee(connection, job_id, fee_type):
    return connection.execute(
        text(
            "INSERT INTO job_fees (job_id, fee_type, description, amount) "
            "VALUES (:j, :t, 'Old fee', 10) RETURNING id"
        ),
        {"j": job_id, "t": fee_type},
    ).scalar()


def test_migration_maps_old_statuses_and_fee_types(db_session, customer):
    migration = _migration()
    connection = db_session.connection()
    # Inside this test's transaction (rolled back afterwards).
    _run(connection, migration.downgrade)
    jobs = {
        status: _insert_job(connection, customer.id, f"OLD-{i}", status)
        for i, status in enumerate(
            (
                "pending",
                "in_progress",
                "waiting_for_documents",
                "submitted",
                "completed",
                "cancelled",
            )
        )
    }
    fees = {
        fee_type: _insert_fee(connection, jobs["pending"], fee_type)
        for fee_type in ("service", "third_party", "department")
    }
    _run(connection, migration.upgrade)

    statuses = dict(
        connection.execute(
            text("SELECT id, status FROM jobs WHERE id = ANY(:ids)"),
            {"ids": list(jobs.values())},
        ).all()
    )
    assert {old: statuses[i] for old, i in jobs.items()} == {
        "pending": "pending",
        "in_progress": "pending",
        "waiting_for_documents": "pending",
        "submitted": "pending",
        "completed": "completed",
        "cancelled": "cancelled",
    }
    history = connection.execute(
        text(
            "SELECT job_id, old_status, new_status, changed_by, reason "
            "FROM job_status_history WHERE job_id = ANY(:ids) ORDER BY job_id"
        ),
        {"ids": list(jobs.values())},
    ).all()
    assert [(h.job_id, h.old_status, h.new_status) for h in history] == [
        (jobs["in_progress"], "in_progress", "pending"),
        (jobs["waiting_for_documents"], "waiting_for_documents", "pending"),
        (jobs["submitted"], "submitted", "pending"),
    ]
    assert {(h.changed_by, h.reason) for h in history} == {
        (None, migration.MIGRATION_REASON)
    }
    types = dict(
        connection.execute(
            text("SELECT id, fee_type FROM job_fees WHERE id = ANY(:ids)"),
            {"ids": list(fees.values())},
        ).all()
    )
    assert {old: types[i] for old, i in fees.items()} == {
        "service": "expense",
        "third_party": "expense",
        "department": "department",
    }
    # The new rules hold in the database.
    for bad in ("in_progress", "submitted"):
        with (
            pytest.raises(IntegrityError, match="ck_jobs_status"),
            connection.begin_nested(),
        ):
            _insert_job(connection, customer.id, f"BAD-{bad}", bad)
    with (
        pytest.raises(IntegrityError, match="ck_job_fees_fee_type"),
        connection.begin_nested(),
    ):
        _insert_fee(connection, jobs["pending"], "third_party")


def test_migration_downgrade_is_reversible(client, admin_user, job, db_session):
    post_update(client, job["id"])
    follow_up_service.run(db_session, now=later(25))
    assert len(follow_up_notes(db_session, job["id"])) == 1
    migration = _migration()
    connection = db_session.connection()
    _run(connection, migration.downgrade)

    assert (
        connection.execute(text("SELECT to_regclass('job_updates')")).scalar() is None
    )
    columns = connection.execute(
        text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_name = 'jobs' AND column_name = 'follow_up_at'"
        )
    ).all()
    assert columns == []
    fee_types = (
        connection.execute(
            text("SELECT DISTINCT fee_type FROM job_fees WHERE job_id = :j"),
            {"j": job["id"]},
        )
        .scalars()
        .all()
    )
    assert fee_types == ["service"]
    assert (
        connection.execute(
            text("SELECT count(*) FROM notifications WHERE kind = 'follow_up_due'")
        ).scalar()
        == 0
    )
    # The old statuses are allowed again; existing jobs stay as they are.
    _insert_job(connection, job["customer"]["id"], "OLD-AGAIN", "in_progress")
    assert (
        connection.execute(
            text("SELECT status FROM jobs WHERE id = :j"), {"j": job["id"]}
        ).scalar()
        == "pending"
    )

    _run(connection, migration.upgrade)  # and forward again
    assert connection.execute(text("SELECT to_regclass('job_updates')")).scalar()
    assert (
        connection.execute(
            text("SELECT status FROM jobs WHERE job_number = 'OLD-AGAIN'")
        ).scalar()
        == "pending"
    )


def test_jobs_export_has_the_follow_up_and_latest_remark(
    client, admin_user, job, db_session
):
    import io

    from openpyxl import load_workbook

    from app.services import export_service

    when = (datetime.now(UTC) + timedelta(days=30)).replace(second=0, microsecond=0)
    post_update(client, job["id"], "=Call back", follow_up_at=when.isoformat())
    _, data, _ = export_service.build_jobs(
        db_session, admin_user, max_rows=10, follow_up_due=False
    )
    ws = load_workbook(io.BytesIO(data))["Jobs"]
    header, row = list(ws.iter_rows(values_only=True))[:2]
    values = dict(zip(header, row, strict=True))
    assert values["Status"] == "Pending"
    assert values["Follow-up (IST)"] == when.astimezone(IST).strftime("%d-%m-%Y %H:%M")
    # Spreadsheet formulas are escaped.
    assert values["Latest remark"] == "'=Call back"


# ---------- review fixes (13 Dec 2026) ----------


def test_a_follow_up_more_than_a_year_ahead_is_refused(client, job):
    """Review N-3: most likely a typo (3026 for 2026)."""
    too_far = post_update(client, job["id"], follow_up_at=soon(days=367))
    assert too_far.status_code == 422
    assert too_far.json() == {
        "detail": "The follow-up time must be within a year from now."
    }
    assert post_update(client, job["id"], follow_up_at=soon(days=365)).status_code == (
        201
    )


def test_completed_counts_follow_the_current_status_after_a_reopen(
    client, employee_client, employee_user, job
):
    """Review S-1: a job completed, reopened and completed again counts
    once; a reopened (pending) job is not counted as completed."""
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})

    def counts():
        body = client.get(f"{API}/dashboard").json()
        mine = employee_client.get(f"{API}/dashboard").json()["jobs"]
        workload = {w["user"]["id"]: w for w in body["workload"]}
        jobs = body["jobs"]
        return (
            jobs["completed_today"],
            jobs["completed_this_month"],
            mine["completed_today"],
            workload[employee_user.id]["completed_this_month"],
            jobs["open"]["pending"],
        )

    post_update(employee_client, job["id"], "Delivered", "end_service")
    assert counts() == (1, 1, 1, 1, 0)
    post_update(employee_client, job["id"], "Customer came back")  # reopened
    assert counts() == (0, 0, 0, 0, 1)
    post_update(employee_client, job["id"], "Delivered again", "end_service")
    assert counts() == (1, 1, 1, 1, 0)
    client.post(f"{JOBS}/{job['id']}/status", json={"status": "pending"})
    client.post(f"{JOBS}/{job['id']}/status", json={"status": "completed"})
    assert counts() == (1, 1, 1, 1, 0)


def test_cancelled_count_is_one_per_job(client, job):
    client.post(f"{JOBS}/{job['id']}/cancel", json={"reason": "Customer withdrew"})
    assert client.get(f"{API}/dashboard").json()["jobs"]["cancelled_this_month"] == 1


def test_a_new_recipient_is_told_after_the_first_is_taken_off(
    client, make_user, job, db_session
):
    """Review S-3 (owner decision): the follow-up reaches whoever is the
    recipient now; still one reminder per person."""
    ravi, priya = make_user("employee"), make_user("employee")
    for user in (ravi, priya):
        client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": user.id})
    post_update(client, job["id"])
    assert follow_up_service.run(db_session, now=later(25)) == 1
    assert [n.user_id for n in follow_up_notes(db_session, job["id"])] == [ravi.id]
    # Ravi still has it unread: nobody else is told.
    assert follow_up_service.run(db_session, now=later(26)) == 0

    client.delete(f"{JOBS}/{job['id']}/assignments/{ravi.id}")
    assert follow_up_service.run(db_session, now=later(26)) == 1
    assert [n.user_id for n in follow_up_notes(db_session, job["id"])] == [
        ravi.id,
        priya.id,
    ]
    assert follow_up_service.run(db_session, now=later(27)) == 0


def test_a_deactivated_recipient_is_replaced_by_the_creator(
    client, admin_user, make_user, job, db_session
):
    ravi = make_user("employee")
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": ravi.id})
    post_update(client, job["id"])
    follow_up_service.run(db_session, now=later(25))
    client.post(f"{API}/users/{ravi.id}/deactivate")
    assert follow_up_service.run(db_session, now=later(26)) == 1
    notes = follow_up_notes(db_session, job["id"])
    assert [n.user_id for n in notes] == [ravi.id, admin_user.id]


def test_a_reminder_read_by_its_recipient_is_not_sent_again(
    client, employee_user, job, db_session
):
    client.post(f"{JOBS}/{job['id']}/assignments", json={"user_id": employee_user.id})
    post_update(client, job["id"])
    follow_up_service.run(db_session, now=later(25))
    [note] = follow_up_notes(db_session, job["id"])
    note.read_at = datetime.now(UTC)
    db_session.flush()
    assert follow_up_service.run(db_session, now=later(26)) == 0
    assert len(follow_up_notes(db_session, job["id"])) == 1


@pytest.fixture
def committed_follow_up(test_engine):
    """A pending job with a follow-up, committed (for row locks)."""
    from sqlalchemy.orm import Session

    from app.core.security import hash_password
    from app.models import Customer, Service, ServiceCategory, User
    from app.schemas.job import JobCreate, JobUpdateCreate
    from app.services import job_service

    def truncate():
        with test_engine.begin() as conn:
            conn.execute(
                text(
                    "TRUNCATE notifications, job_updates, audit_logs, "
                    "job_status_history, job_assignments, job_fees, jobs, "
                    "sequence_counters, customers, services, service_categories, "
                    "user_sessions, users RESTART IDENTITY CASCADE"
                )
            )

    truncate()
    with Session(test_engine) as session:
        category = ServiceCategory(name="Follow", code="FOLLOW")
        session.add(category)
        session.flush()
        service = Service(
            category_id=category.id,
            name="Follow",
            code="FOLLOW-SVC",
            fee_type="variable",
        )
        customer = Customer(name="Follow Customer")
        admin = User(
            name="Admin",
            email="follow.admin@example.com",
            password_hash=hash_password("unused-password"),
            role="admin",
        )
        session.add_all([service, customer, admin])
        session.flush()
        job = job_service.create_job(
            session,
            JobCreate(customer_id=customer.id, service_id=service.id, title="T"),
            creator=admin,
        )
        job_service.add_update(
            session,
            job.id,
            JobUpdateCreate(remark="Call back", outcome="follow_up"),
            admin,
        )
        ids = job.id, admin.id
    yield ids
    truncate()


def test_reminder_skips_a_job_being_closed(test_engine, committed_follow_up):
    """Review S-2: the worker locks due jobs; a job being completed right
    now is skipped (not waited for), and once completed gets nothing."""
    from sqlalchemy.orm import Session

    from app.models import User
    from app.schemas.job import JobUpdateCreate
    from app.services import job_service

    job_id, admin_id = committed_follow_up
    holder = Session(test_engine, autoflush=False)
    try:
        real_commit = holder.commit
        holder.commit = holder.flush  # pause before the commit: keep the lock
        job_service.add_update(
            holder,
            job_id,
            JobUpdateCreate(remark="Delivered", outcome="end_service"),
            holder.get(User, admin_id),
        )
        holder.commit = real_commit

        with Session(test_engine) as worker:
            # Not blocked: the locked job is skipped.
            worker.execute(text("SET LOCAL lock_timeout = '2s'"))
            assert follow_up_service.run(worker, now=later(25)) == 0
            worker.commit()
        holder.commit()
    finally:
        holder.close()

    with Session(test_engine) as worker:
        assert follow_up_service.run(worker, now=later(25)) == 0
        worker.commit()
    with Session(test_engine) as session:
        assert session.get(Job, job_id).status == "completed"
        assert session.scalars(select(Notification)).all() == []


def test_reminder_is_made_for_an_unlocked_due_job(test_engine, committed_follow_up):
    """The other side of the test above: without the lock it is made."""
    from sqlalchemy.orm import Session

    job_id, admin_id = committed_follow_up
    with Session(test_engine) as worker:
        assert follow_up_service.run(worker, now=later(25)) == 1
        worker.commit()
    with Session(test_engine) as session:
        [note] = session.scalars(select(Notification)).all()
        assert (note.job_id, note.user_id) == (job_id, admin_id)


def test_migration_keeps_payments_receipts_and_billing(client, job, db_session):
    """Review N-5: money recorded before the upgrade is unchanged after it;
    the receipt snapshot is not touched and billing still adds up."""
    client.post(
        f"{JOBS}/{job['id']}/fees",
        json={"fee_type": "department", "description": "NSDL", "amount": "50"},
    )
    receipt = pay(client, job["id"], "120.00")["receipt"]
    snapshot_before = json.dumps(
        db_session.get(Receipt, receipt["id"]).snapshot, sort_keys=True
    )

    migration = _migration()
    connection = db_session.connection()
    _run(connection, migration.downgrade)
    # Old data: an in-progress job with a third-party fee as well.
    connection.execute(
        text("UPDATE jobs SET status = 'in_progress' WHERE id = :j"), {"j": job["id"]}
    )
    _insert_fee(connection, job["id"], "third_party")  # 10.00
    _run(connection, migration.upgrade)
    db_session.expire_all()

    assert (
        json.dumps(db_session.get(Receipt, receipt["id"]).snapshot, sort_keys=True)
        == snapshot_before
    )
    read = client.get(f"{JOBS}/{job['id']}").json()
    assert read["status"] == "pending"
    assert read["payment_summary"] == {
        "fees_total": "160.00",
        "paid": "120.00",
        "balance": "40.00",
        "state": "partial",
    }
    totals = client.get(f"{JOBS}/{job['id']}/fees").json()["totals"]
    assert totals == {"expense": "110.00", "department": "50.00", "total": "160.00"}
    printed = pdf_text(client.post(f"{API}/receipts/{receipt['id']}/print"))
    assert "Expense: PAN card" in printed
    report = client.get(f"{API}/reports/billing").json()
    billed, received = Decimal(report["billed"]), Decimal(report["received"])
    pending, overpaid = Decimal(report["pending"]), Decimal(report["overpaid"])
    assert (billed, received, pending) == (
        Decimal("160.00"),
        Decimal("120.00"),
        Decimal("40.00"),
    )
    assert billed == received + pending - overpaid
