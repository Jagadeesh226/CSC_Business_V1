"""Targets and the fixed bonus (client change, 25 Dec 2026): 20 completed
jobs a day and 500 a month; reaching the month's target earned one amount.
Months from then keep it, and the routes that give it by itself still work.
Since 27 Dec 2026 every job earns its department's amount instead
(test_performance_incentive). Every name here is fake."""

import json
import threading

import pytest
from performance_helpers import API, PERFORMANCE, ok
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.security import hash_password
from app.models import AuditLog, EmployeePay, Notification, User
from app.schemas.performance import BonusCreate
from app.services import pay_service
from app.services.errors import ConflictError


@pytest.fixture
def asha(centre):
    return centre.employee("Asha One")


@pytest.fixture
def ravi(centre):
    return centre.employee("Ravi Two")


def notes(db, user_id, kind):
    return list(
        db.scalars(
            select(Notification)
            .where(Notification.user_id == user_id, Notification.kind == kind)
            .order_by(Notification.id)
            .execution_options(populate_existing=True)
        )
    )


def audit(db, action):
    rows = db.scalars(
        select(AuditLog).where(AuditLog.action == action).order_by(AuditLog.id)
    )
    return [json.loads(r.details) for r in rows]


# ---------- targets ----------


def test_the_targets_start_at_20_a_day_and_500_a_month(centre, asha):
    # An employee is not shown the amounts per job.
    for viewer, amounts in ((centre.admin, []), (asha.client, None)):
        targets = ok(viewer.get(f"{PERFORMANCE}/targets"))
        assert targets == {
            "this_month": {
                "month": "2026-12",
                "daily_target": 20,
                "monthly_target": 500,
                "bonus_amount": None,
                "extra_per_job": None,
                "job_amounts": amounts,
            },
            "next_month": None,
            "updated_by": None,
            "updated_at": None,
        }


def test_an_admin_changes_this_month(centre, admin_user):
    changed = ok(centre.set_targets(daily=25, monthly=600, amount="2500", extra="5"))
    assert changed["this_month"] == {
        "month": "2026-12",
        "daily_target": 25,
        "monthly_target": 600,
        "bonus_amount": "2500.00",
        "extra_per_job": "5.00",
        "job_amounts": [],
    }
    assert changed["updated_by"]["id"] == admin_user.id
    assert audit(centre.db, "targets_updated") == [
        {
            "month": "2026-12",
            "from": {
                "daily_target": 20,
                "monthly_target": 500,
                "bonus_amount": None,
                "extra_per_job": None,
                "job_amounts": {},
            },
            "to": {
                "daily_target": 25,
                "monthly_target": 600,
                "bonus_amount": "2500.00",
                "extra_per_job": "5.00",
                "job_amounts": {},
            },
        }
    ]
    # Months from now on have them; months that are over keep theirs.
    centre.at("2027-02-10 10:00")
    assert centre.overview()["targets"]["monthly_target"] == 600
    assert centre.overview("2026-11")["targets"]["monthly_target"] == 500


def test_a_change_from_next_month_on(centre):
    ok(centre.set_targets(amount="2000"))
    planned = ok(
        centre.set_targets(monthly=600, amount="3000", applies_from="next_month")
    )
    assert planned["this_month"]["monthly_target"] == 500
    assert planned["next_month"]["month"] == "2027-01"
    assert planned["next_month"]["monthly_target"] == 600
    centre.at("2027-01-02 10:00")
    assert ok(centre.admin.get(f"{PERFORMANCE}/targets"))["this_month"] == {
        **planned["next_month"]
    }


def test_planning_the_same_again_removes_the_plan(centre):
    ok(centre.set_targets(amount="2000"))
    ok(centre.set_targets(monthly=600, amount="2000", applies_from="next_month"))
    same = ok(centre.set_targets(amount="2000", applies_from="next_month"))
    assert same["next_month"] is None
    # So a later change of this month goes on into the next one.
    ok(centre.set_targets(amount="2500"))
    centre.at("2027-01-02 10:00")
    assert centre.overview()["targets"]["bonus_amount"] == "2500.00"


@pytest.mark.parametrize(
    "wrong",
    [
        {"daily": 0},
        {"daily": 1001},
        {"monthly": 30001},
        {"daily": 30, "monthly": 29},
        {"amount": "0"},
        {"amount": "-5"},
        {"amount": "10.001"},
        {"extra": "5"},  # an extra without a bonus
        {"amount": "2000", "extra": "0"},
        {"applies_from": "last_month"},
    ],
)
def test_targets_that_make_no_sense_are_refused(centre, wrong):
    assert centre.set_targets(**wrong).status_code == 422
    assert ok(centre.admin.get(f"{PERFORMANCE}/targets"))["updated_at"] is None


def test_the_database_refuses_them_too(centre):
    for values in (
        "'2026-12-02', 20, 500, NULL, NULL",  # not the first of a month
        "'2026-12-01', 20, 19, NULL, NULL",
        "'2026-12-01', 20, 500, NULL, 5",
        "'2026-12-01', 20, 500, -1, NULL",
    ):
        with pytest.raises(IntegrityError), centre.db.begin_nested():
            centre.db.execute(
                text(
                    "INSERT INTO performance_targets (month, daily_target, "
                    f"monthly_target, bonus_amount, extra_per_job) VALUES ({values})"
                )
            )


# ---------- when a bonus is earned ----------


def test_500_completed_jobs_and_not_one_less(centre, asha):
    ok(centre.set_targets(amount="2000"))
    centre.finished(asha, "2026-12-10", 499)
    for _ in range(3):
        centre.job(asha)  # pending jobs do not help
    refused = centre.give(asha, "2026-12")
    assert refused.status_code == 422
    assert refused.json()["detail"] == (
        "The additional incentive needs 500 completed jobs in a month. "
        "Asha One completed 499 in December 2026."
    )
    assert centre.status(asha)["bonus"]["status"] == "not_reached"
    assert centre.status(asha)["bonus"]["jobs_to_go"] == 1
    assert centre.overview()["bonuses_due"] == []

    centre.finished_job(asha)
    assert centre.status(asha)["bonus"] == {
        "status": "due",
        "jobs_to_go": 0,
        "calculated_amount": "2000.00",
        "bonus": None,
    }
    assert centre.overview()["bonuses_due"] == [
        {
            "user": {"id": asha.id, "name": "Asha One"},
            "month": "2026-12",
            "completed": 500,
            "monthly_target": 500,
            "calculated_amount": "2000.00",
        }
    ]


def test_an_extra_for_every_job_above_the_target(centre, asha):
    ok(centre.set_targets(amount="2000", extra="5.50"))
    centre.finished(asha, "2026-12-10", 512)
    assert centre.status(asha)["bonus"]["calculated_amount"] == "2066.00"


def test_without_an_amount_none_is_invented(centre, asha):
    centre.finished(asha, "2026-12-10", 500)
    assert centre.status(asha)["bonus"]["status"] == "due"
    assert centre.status(asha)["bonus"]["calculated_amount"] is None
    given = ok(centre.give(asha, "2026-12", amount="1500"), 201)
    assert (given["amount"], given["calculated_amount"]) == ("1500.00", None)


def test_a_job_opened_again_takes_the_bonus_back_out_of_reach(centre, asha):
    ok(centre.set_targets(daily=1, monthly=2, amount="100"))
    first = centre.finished_job(asha)
    centre.finished_job(asha)
    assert len(centre.overview()["bonuses_due"]) == 1
    centre.reopen(first, by=asha)
    assert centre.overview()["bonuses_due"] == []
    assert centre.give(asha, "2026-12").status_code == 422


# ---------- giving it ----------


def test_giving_the_bonus(centre, asha, admin_user):
    ok(centre.set_targets(daily=1, monthly=2, amount="2000"))
    centre.finished_job(asha)
    centre.finished_job(asha)
    given = ok(centre.give(asha, "2026-12", note="  Great month  "), 201)
    assert (given["amount"], given["month"], given["note"]) == (
        "2000.00",
        "2026-12",
        "Great month",
    )
    assert (given["completed_jobs"], given["monthly_target"]) == (2, 2)
    assert given["given_by"] == {"id": admin_user.id, "name": admin_user.name}
    assert given["cancelled_at"] is None

    state = centre.status(asha)["bonus"]
    assert (state["status"], state["bonus"]["id"]) == ("given", given["id"])
    assert centre.overview()["bonuses_due"] == []
    # She sees it herself, but not what had been worked out.
    assert given["calculated_amount"] == "2000.00"
    mine = ok(asha.client.get(f"{PERFORMANCE}/me"))
    assert mine["bonus"]["bonus"]["amount"] == "2000.00"
    assert mine["bonus"]["bonus"]["calculated_amount"] is None
    # It is the month's pay: here of someone without a salary.
    assert audit(centre.db, "employee_paid") == [
        {
            "user_id": asha.id,
            "month": "2026-12",
            "completed_jobs": 2,
            "monthly_target": 2,
            "salary": "0.00",
            "calculated_bonus": "2000.00",
            "bonus": "2000.00",
            "extra": "0.00",
            "total": "2000.00",
        }
    ]


def test_a_month_is_rewarded_once(centre, asha):
    ok(centre.set_targets(daily=1, monthly=1))
    centre.finished_job(asha)
    ok(centre.give(asha, "2026-12"), 201)
    again = centre.give(asha, "2026-12")
    assert again.status_code == 409
    assert again.json()["detail"] == (
        "Asha One already got the additional incentive for December 2026."
    )


def test_last_months_bonus_can_still_be_given(centre, asha):
    centre.at("2026-11-20 10:00")
    ok(centre.set_targets(daily=1, monthly=1, amount="500"))
    centre.finished_job(asha)
    centre.at("2026-12-03 10:00")
    ok(centre.set_targets(daily=1, monthly=1, amount="900"))
    due = centre.overview()["bonuses_due"]
    # By the rule November had.
    assert [(d["month"], d["calculated_amount"]) for d in due] == [
        ("2026-11", "500.00")
    ]
    ok(centre.give(asha, "2026-11", amount="500"), 201)
    assert centre.overview()["bonuses_due"] == []
    mine = ok(asha.client.get(f"{PERFORMANCE}/me"))
    assert mine["last_month"]["bonus"]["status"] == "given"
    assert mine["bonus"]["status"] == "not_reached"


def test_someone_who_left_still_gets_the_bonus_they_earned(centre, asha):
    ok(centre.set_targets(daily=1, monthly=1))
    centre.finished_job(asha)
    ok(centre.admin.post(f"{API}/users/{asha.id}/deactivate"))
    assert len(centre.overview()["bonuses_due"]) == 1
    ok(centre.give(asha, "2026-12"), 201)


@pytest.mark.parametrize(
    "body",
    [
        {"month": "2026-12", "amount": "0"},
        {"month": "2026-12", "amount": "-1"},
        {"month": "2026-12"},
        {"amount": "10"},
        {"month": "2026-12-01", "amount": "10"},
        {"month": "2027-01", "amount": "10"},
        {"month": "2026-12", "amount": "10", "note": "x" * 501},
        {"month": "2026-12", "amount": "10", "completed_jobs": 900},
    ],
)
def test_a_wrong_bonus_is_refused(centre, asha, body):
    ok(centre.set_targets(daily=1, monthly=1))
    centre.finished_job(asha)
    url = f"{PERFORMANCE}/employees/{asha.id}/bonus"
    assert centre.admin.post(url, json=body).status_code == 422
    assert centre.db.scalar(select(func.count()).select_from(EmployeePay)) == 0


def test_nobody_gives_themselves_a_bonus(centre, asha, admin_user):
    """An admin's finished jobs do not count as an employee's, and an
    employee cannot give one."""
    ok(centre.set_targets(daily=1, monthly=1))
    centre.finish(centre.job())
    own = centre.admin.post(
        f"{PERFORMANCE}/employees/{admin_user.id}/bonus",
        json={"month": "2026-12", "amount": "5000"},
    )
    assert own.status_code == 422
    centre.finished_job(asha)
    refused = asha.client.post(
        f"{PERFORMANCE}/employees/{asha.id}/bonus",
        json={"month": "2026-12", "amount": "5000"},
    )
    assert refused.status_code == 403
    missing = centre.admin.post(
        f"{PERFORMANCE}/employees/999999/bonus",
        json={"month": "2026-12", "amount": "5000"},
    )
    assert missing.status_code == 404


# ---------- undoing it ----------


def test_undoing_a_bonus_keeps_the_record(centre, asha, admin_user):
    ok(centre.set_targets(daily=1, monthly=1, amount="200"))
    centre.finished_job(asha)
    given = ok(centre.give(asha, "2026-12", amount="20"), 201)
    url = f"{PERFORMANCE}/bonuses/{given['id']}/cancel"
    assert centre.admin.post(url, json={"reason": "  "}).status_code == 422
    assert asha.client.post(url, json={"reason": "x"}).status_code == 403
    undone = ok(centre.admin.post(url, json={"reason": "Wrong amount"}))
    assert undone["cancel_reason"] == "Wrong amount"
    assert undone["cancelled_by"]["id"] == admin_user.id
    assert undone["cancelled_at"] is not None
    assert audit(centre.db, "pay_cancelled") == [
        {
            "user_id": asha.id,
            "month": "2026-12",
            "total": "20.00",
            "reason": "Wrong amount",
        }
    ]
    assert centre.admin.post(url, json={"reason": "x"}).status_code == 409
    # It can be given again, properly.
    assert centre.status(asha)["bonus"]["status"] == "due"
    ok(centre.give(asha, "2026-12", amount="200"), 201)
    assert centre.db.scalar(select(func.count()).select_from(EmployeePay)) == 2
    unknown = centre.admin.post(
        f"{PERFORMANCE}/bonuses/999999/cancel", json={"reason": "x"}
    )
    assert unknown.status_code == 404


# ---------- telling people ----------


def test_reaching_the_target_tells_the_employee_and_the_admins_once(
    centre, asha, admin_user, make_user
):
    other_admin = make_user("admin", name="Second Admin")
    make_user("admin", name="Old Admin", is_active=False)
    ok(centre.set_targets(daily=1, monthly=2, amount="100"))
    first = centre.finished_job(asha)
    assert notes(centre.db, asha.id, "target_reached") == []
    centre.finished_job(asha)
    [mine] = notes(centre.db, asha.id, "target_reached")
    assert mine.title == "Target reached: 2 completed jobs in December 2026"
    assert mine.body == "Well done! Your additional incentive comes with your pay."
    for admin in (admin_user, other_admin):
        [note] = notes(centre.db, admin.id, "bonus_due")
        assert note.title == "Asha One completed 2 jobs in December 2026"
        assert note.body == (
            "Their additional incentive is added to their pay. "
            "Open Employees to see it."
        )
    # Once: not for every job after it, nor when one is opened and finished.
    centre.finished_job(asha)
    centre.reopen(first)
    centre.finish(first)
    assert len(notes(centre.db, asha.id, "target_reached")) == 1
    assert len(notes(centre.db, admin_user.id, "bonus_due")) == 1

    given = ok(centre.give(asha, "2026-12", amount="1250.50", note="Well done"), 201)
    [got] = notes(centre.db, asha.id, "paid")
    assert got.title == "Your pay for December 2026: ₹1,250.50"
    assert got.body == "Additional incentive ₹1,250.50.\nWell done"
    # Nobody needs to give it any more.
    for admin in (admin_user, other_admin):
        assert notes(centre.db, admin.id, "bonus_due")[0].read_at is not None
    ok(
        centre.admin.post(
            f"{PERFORMANCE}/bonuses/{given['id']}/cancel", json={"reason": "Mistake"}
        )
    )
    assert notes(centre.db, asha.id, "paid")[0].read_at is not None


def test_a_lower_target_that_is_reached_already_is_told_too(centre, asha, ravi):
    centre.finished(asha, "2026-12-10", 30)
    centre.finished(ravi, "2026-12-10", 29)
    ok(centre.set_targets(daily=2, monthly=30, amount="100"))
    assert len(notes(centre.db, asha.id, "target_reached")) == 1
    assert notes(centre.db, ravi.id, "target_reached") == []


# ---------- two admins at the same moment (real commits) ----------


@pytest.fixture
def committed_month(test_engine):
    def truncate():
        with test_engine.begin() as conn:
            conn.execute(
                text(
                    "TRUNCATE employee_pays, performance_targets, job_credits, "
                    "notifications, audit_logs, jobs, customers, services, "
                    "service_categories, user_sessions, users "
                    "RESTART IDENTITY CASCADE"
                )
            )

    truncate()
    with test_engine.begin() as conn:
        secret = hash_password("unused-password")
        admin, employee = (
            conn.scalar(
                text(
                    "INSERT INTO users (name, email, password_hash, role, is_active) "
                    "VALUES (:n, :e, :p, :r, true) RETURNING id"
                ),
                {"n": role, "e": f"conc.{role}@example.com", "p": secret, "r": role},
            )
            for role in ("admin", "employee")
        )
        customer = conn.scalar(
            text("INSERT INTO customers (name) VALUES ('Conc') RETURNING id")
        )
        conn.execute(
            text(
                "INSERT INTO performance_targets (month, daily_target, monthly_target) "
                "VALUES ('2020-01-01', 1, 1)"
            )
        )
        job = conn.scalar(
            text(
                "INSERT INTO jobs (job_number, customer_id, title, status) "
                "VALUES ('CSC-CONC', :c, 'T', 'completed') RETURNING id"
            ),
            {"c": customer},
        )
        conn.execute(
            text(
                "INSERT INTO job_credits (job_id, user_id, as_employee, counted_at) "
                "VALUES (:j, :u, true, '2026-11-10T10:00:00+05:30')"
            ),
            {"j": job, "u": employee},
        )
    yield admin, employee
    truncate()


def test_two_admins_cannot_give_the_same_bonus(test_engine, committed_month):
    admin_id, employee_id = committed_month
    start = threading.Barrier(2)
    results: list[object] = []

    def give() -> None:
        with Session(test_engine) as session:
            admin = session.get(User, admin_id)
            start.wait(timeout=10)
            try:
                results.append(
                    pay_service.give_bonus(
                        session,
                        employee_id,
                        BonusCreate(month="2026-11", amount="100"),
                        admin,
                    )
                )
            except ConflictError as exc:
                results.append(exc)

    threads = [threading.Thread(target=give) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=20)
    assert sorted(type(r).__name__ for r in results) == ["BonusRead", "ConflictError"]
    with Session(test_engine) as session:
        assert session.scalar(select(func.count()).select_from(EmployeePay)) == 1
        # And if the lock were ever forgotten, the database still refuses.
        with pytest.raises(IntegrityError, match="uq_employee_pays_standing"):
            session.execute(
                text(
                    "INSERT INTO employee_pays (user_id, month, completed_jobs, "
                    "monthly_target, salary, bonus, extra, total, paid_by) "
                    "VALUES (:u, '2026-11-01', 1, 1, 0, 5, 0, 5, :a)"
                ),
                {"u": employee_id, "a": admin_id},
            )
