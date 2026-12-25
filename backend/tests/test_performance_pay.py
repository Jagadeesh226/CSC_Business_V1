"""What to pay an employee at the end of a month (owner, 25 Dec 2026): the
salary, the bonus for reaching the target, and extra money with a compliment
or something to improve. Every name and amount here is fake."""

import json

import pytest
from performance_helpers import API, PERFORMANCE, ok
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from test_performance_bonus import audit, notes

from app.models import EmployeePay


@pytest.fixture
def asha(centre):
    return centre.employee("Asha One")


@pytest.fixture
def ravi(centre):
    return centre.employee("Ravi Two")


@pytest.fixture
def two_jobs(centre):
    """The target is 2 jobs a month and the bonus ₹500."""
    ok(centre.set_targets(daily=1, monthly=2, amount="500"))


def amounts(state):
    return state["salary"], state["bonus"], state["total"]


# ---------- the salary ----------


def test_an_admin_sets_each_employees_salary(centre, asha, ravi):
    assert amounts(centre.status(asha)["pay"]) == (None, "0.00", "0.00")
    state = ok(centre.set_salary(asha, "15000"))
    assert amounts(state) == ("15000.00", "0.00", "15000.00")
    assert amounts(centre.status(asha)["pay"]) == amounts(state)
    assert amounts(centre.page(asha)["pay"]) == amounts(state)
    assert centre.status(ravi)["pay"]["salary"] is None
    ok(centre.set_salary(asha, "15500.50"))
    ok(centre.set_salary(asha, "15500.50"))  # the same again: nothing changes
    assert audit(centre.db, "salary_changed") == [
        {"month": "2026-12", "from": None, "to": "15000.00"},
        {"month": "2026-12", "from": "15000.00", "to": "15500.50"},
    ]


def test_a_salary_counts_until_another_one_is_set(centre, asha):
    ok(centre.set_salary(asha, "15000", month="2026-10"))
    ok(centre.set_salary(asha, "18000", month="2026-12"))
    centre.at("2027-02-10 10:00")
    by_month = {
        month: centre.status(asha, month)["pay"]["salary"]
        for month in ("2026-09", "2026-10", "2026-11", "2026-12", "2027-02")
    }
    assert by_month == {
        "2026-09": None,
        "2026-10": "15000.00",
        "2026-11": "15000.00",
        "2026-12": "18000.00",
        "2027-02": "18000.00",
    }


@pytest.mark.parametrize(
    "body",
    [
        {"month": "2026-12", "amount": "-1"},
        {"month": "2026-12", "amount": "10.001"},
        {"month": "2026-12", "amount": "10000000000"},
        {"month": "2026-12"},
        {"amount": "10"},
        {"month": "2027-01", "amount": "10"},
        {"month": "2026-12", "amount": "10", "bonus": "5"},
    ],
)
def test_a_wrong_salary_is_refused(centre, asha, body):
    url = f"{PERFORMANCE}/employees/{asha.id}/salary"
    assert centre.admin.put(url, json=body).status_code == 422
    assert centre.status(asha)["pay"]["salary"] is None


def test_a_salary_is_for_employees(centre, asha, admin_user):
    for user_id in (admin_user.id, 999999):
        url = f"{PERFORMANCE}/employees/{user_id}"
        body = {"month": "2026-12", "amount": "10"}
        assert centre.admin.put(f"{url}/salary", json=body).status_code == 404
        body = {"month": "2026-12", "total": "10"}
        assert centre.admin.post(f"{url}/pay", json=body).status_code == 404


# ---------- what to pay ----------


def test_the_bonus_is_added_when_the_target_is_reached(centre, asha):
    ok(centre.set_targets(amount="500"))
    ok(centre.set_salary(asha, "15000"))
    centre.finished(asha, "2026-12-10", 499)
    assert amounts(centre.status(asha)["pay"]) == ("15000.00", "0.00", "15000.00")
    centre.finished_job(asha)
    assert amounts(centre.status(asha)["pay"]) == ("15000.00", "500.00", "15500.00")
    # The bonus is fixed: more jobs do not change it.
    centre.finished(asha, "2026-12-11", 80)
    assert amounts(centre.status(asha)["pay"]) == ("15000.00", "500.00", "15500.00")


def test_paying_with_extra_money_and_a_word(centre, asha, admin_user, two_jobs):
    ok(centre.set_salary(asha, "15000"))
    for _ in range(3):
        centre.finished_job(asha)
    assert len(notes(centre.db, admin_user.id, "bonus_due")) == 1
    paid = ok(
        centre.pay(
            asha,
            "15750",
            extra="250",
            compliment="  Very kind to customers  ",
            improvement="Enter the fee every time",
        ),
        201,
    )
    assert {k: paid[k] for k in ("salary", "bonus", "extra", "total")} == {
        "salary": "15000.00",
        "bonus": "500.00",
        "extra": "250.00",
        "total": "15750.00",
    }
    assert paid["compliment"] == "Very kind to customers"
    assert paid["improvement"] == "Enter the fee every time"
    assert (paid["completed_jobs"], paid["monthly_target"]) == (3, 2)
    assert paid["paid_by"] == {"id": admin_user.id, "name": admin_user.name}

    assert centre.status(asha)["pay"]["paid"] == paid
    page = centre.page(asha)
    assert (page["pay"]["paid"], page["pays"]) == (paid, [paid])
    assert centre.status(asha)["bonus"]["status"] == "given"
    # Whoever was paid is told, and no bonus is waiting any more.
    [told] = notes(centre.db, asha.id, "paid")
    assert told.title == "Your pay for December 2026: ₹15,750"
    assert told.body == (
        "Salary ₹15,000 + bonus ₹500 + extra ₹250.\n"
        "Very kind to customers\n"
        "To improve: Enter the fee every time"
    )
    assert notes(centre.db, admin_user.id, "bonus_due")[0].read_at is not None
    # The words are between the two of them, so not in the audit log.
    [entry] = audit(centre.db, "employee_paid")
    assert entry["total"] == "15750.00"
    assert "kind" not in json.dumps(entry)


def test_without_the_target_there_is_a_salary_but_no_bonus(centre, asha, two_jobs):
    ok(centre.set_salary(asha, "12000"))
    centre.finished_job(asha)
    paid = ok(centre.pay(asha, "12000"), 201)
    assert (paid["bonus"], paid["extra"], paid["total"]) == ("0.00", "0.00", "12000.00")
    assert (paid["compliment"], paid["improvement"]) == (None, None)
    assert centre.status(asha)["bonus"]["status"] == "not_reached"
    assert notes(centre.db, asha.id, "paid")[0].body == "Salary ₹12,000."


def test_a_month_is_paid_once(centre, asha):
    ok(centre.set_salary(asha, "12000"))
    ok(centre.pay(asha, "12000"), 201)
    again = centre.pay(asha, "12000")
    assert again.status_code == 409
    assert again.json()["detail"] == "Asha One was already paid for December 2026."
    assert centre.db.scalar(select(func.count()).select_from(EmployeePay)) == 1
    # A new salary does not change what was paid.
    ok(centre.set_salary(asha, "20000"))
    assert centre.status(asha)["pay"]["paid"]["total"] == "12000.00"


def test_only_the_amount_the_admin_saw_is_paid(centre, asha, two_jobs):
    ok(centre.set_salary(asha, "15000"))
    centre.finished_job(asha)
    job = centre.finished_job(asha)
    centre.reopen(job, by=asha)  # while the admin looks at ₹15,500
    refused = centre.pay(asha, "15500")
    assert refused.status_code == 409
    assert refused.json()["detail"] == (
        "The amount changed to ₹15,000 in the meantime. Check it again."
    )
    ok(centre.pay(asha, "15000"), 201)


def test_the_salary_is_set_before_paying(centre, asha):
    refused = centre.pay(asha, "100", extra="100")
    assert refused.status_code == 422
    assert refused.json()["detail"] == "Set the salary of Asha One first."
    ok(centre.set_salary(asha, "0"))  # someone paid by the bonus alone
    assert centre.pay(asha, "0").status_code == 422
    ok(centre.pay(asha, "100", extra="100"), 201)


@pytest.mark.parametrize(
    "wrong",
    [
        {"extra": "-1"},
        {"extra": "1.001"},
        {"month": "2027-01"},
        {"month": "december"},
        {"compliment": "x" * 501},
        {"improvement": "x" * 501},
        {"bonus": "9000"},  # nobody types the bonus
        {"salary": "9000"},
    ],
)
def test_a_wrong_pay_is_refused(centre, asha, wrong):
    ok(centre.set_salary(asha, "100"))
    body = {"month": "2026-12", "total": "100", **wrong}
    url = f"{PERFORMANCE}/employees/{asha.id}/pay"
    assert centre.admin.post(url, json=body).status_code == 422
    assert centre.db.scalar(select(func.count()).select_from(EmployeePay)) == 0


def test_undoing_a_pay_keeps_the_record(centre, asha, admin_user):
    ok(centre.set_salary(asha, "12000"))
    paid = ok(centre.pay(asha, "12000"), 201)
    assert centre.undo_pay(paid["id"], reason=" ").status_code == 422
    undone = ok(centre.undo_pay(paid["id"], reason="Wrong salary"))
    assert undone["cancelled_by"]["id"] == admin_user.id
    assert undone["cancel_reason"] == "Wrong salary"
    assert audit(centre.db, "pay_cancelled") == [
        {
            "user_id": asha.id,
            "month": "2026-12",
            "total": "12000.00",
            "reason": "Wrong salary",
        }
    ]
    assert notes(centre.db, asha.id, "paid")[0].read_at is not None
    assert centre.undo_pay(paid["id"]).status_code == 409
    assert centre.undo_pay(999999).status_code == 404
    page = centre.page(asha)
    assert (page["pay"]["paid"], page["pays"]) == (None, [])
    ok(centre.set_salary(asha, "13000"))
    ok(centre.pay(asha, "13000"), 201)
    assert centre.db.scalar(select(func.count()).select_from(EmployeePay)) == 2


def test_the_older_bonus_routes_pay_the_salary_too(centre, asha, two_jobs):
    ok(centre.set_salary(asha, "15000"))
    centre.finished_job(asha)
    centre.finished_job(asha)
    bonus = ok(centre.give(asha, "2026-12", amount="700"), 201)
    paid = centre.status(asha)["pay"]["paid"]
    assert (paid["salary"], paid["bonus"], paid["total"]) == (
        "15000.00",
        "700.00",
        "15700.00",
    )
    assert centre.pay(asha, "15500").status_code == 409
    url = f"{PERFORMANCE}/bonuses/{bonus['id']}/cancel"
    ok(centre.admin.post(url, json={"reason": "Use the pay"}))
    paid = ok(centre.pay(asha, "15500"), 201)
    ok(centre.undo_pay(paid["id"]))
    # A pay without a bonus is not one of these routes' bonuses.
    ok(centre.set_targets(daily=1, monthly=9, amount="500"))
    paid = ok(centre.pay(asha, "15000"), 201)
    url = f"{PERFORMANCE}/bonuses/{paid['id']}/cancel"
    assert centre.admin.post(url, json={"reason": "x"}).status_code == 404


def test_jobs_of_a_paid_bonus_stay_in_their_month(centre, asha, ravi, two_jobs):
    ok(centre.set_salary(asha, "15000"))
    first = centre.finished_job(asha)
    centre.finished_job(asha)
    ok(centre.pay(asha, "15500"), 201)
    centre.at("2027-01-05 10:00")
    centre.reopen(first, by=asha)
    centre.take_off(first, asha)
    centre.assign(first, ravi)
    centre.finish(first, by=ravi)
    assert centre.status(asha, "2026-12")["completed"] == 2
    assert centre.status(ravi, "2027-01")["completed"] == 0


# ---------- who is still to be paid ----------


def test_months_that_are_over_wait_until_they_are_paid(centre, asha, ravi, two_jobs):
    ok(centre.set_salary(asha, "15000"))
    centre.finished_job(ravi)
    centre.finished_job(ravi)  # a bonus, though no salary was set yet
    assert centre.overview()["pays_due"] == []  # December is not over
    centre.at("2027-01-02 10:00")

    def waiting():
        return [
            (d["user"]["name"], d["month"], d["total"], d["bonus_missing"])
            for d in centre.overview()["pays_due"]
        ]

    assert waiting() == [
        ("Asha One", "2026-12", "15000.00", False),
        ("Ravi Two", "2026-12", "500.00", False),
    ]
    ok(centre.pay(asha, "15000"), 201)
    assert waiting() == [("Ravi Two", "2026-12", "500.00", False)]
    centre.at("2027-02-02 10:00")
    assert waiting() == [
        ("Ravi Two", "2026-12", "500.00", False),
        ("Asha One", "2027-01", "15000.00", False),
    ]


def test_the_target_reached_after_the_pay_is_not_lost(centre, asha, two_jobs):
    ok(centre.set_salary(asha, "15000"))
    centre.finished_job(asha)
    centre.at("2026-12-31 10:00")
    paid = ok(centre.pay(asha, "15000"), 201)
    centre.finished_job(asha)  # the second one, that evening
    assert len(notes(centre.db, asha.id, "target_reached")) == 1
    centre.at("2027-01-02 10:00")
    [due] = centre.overview()["pays_due"]
    assert (due["month"], due["bonus"], due["bonus_missing"]) == (
        "2026-12",
        "500.00",
        True,
    )
    ok(centre.undo_pay(paid["id"], reason="The bonus was missing"))
    ok(centre.pay(asha, "15500"), 201)
    assert centre.overview()["pays_due"] == []


def test_someone_who_left_is_still_paid(centre, asha):
    ok(centre.set_salary(asha, "15000"))
    centre.finished_job(asha)
    ok(centre.admin.post(f"{API}/users/{asha.id}/deactivate"))
    assert centre.status(asha)["pay"]["total"] == "15000.00"
    ok(centre.pay(asha, "15000"), 201)
    assert notes(centre.db, asha.id, "paid") == []


# ---------- who sees what ----------


def test_everybody_sees_the_bonus_that_was_paid(centre, asha, ravi, two_jobs):
    ok(centre.set_salary(asha, "15000"))
    ok(centre.set_salary(ravi, "14000"))
    assert centre.board()["latest_bonuses"] is None
    centre.finished_job(asha)
    centre.finished_job(asha)
    centre.finished_job(ravi)
    ok(
        centre.pay(
            asha, "15750", extra="250", compliment="Super", improvement="Slower"
        ),
        201,
    )
    ok(centre.pay(ravi, "14000"), 201)

    board = centre.board("this_month", viewer=ravi.client)
    assert [(e["user"]["name"], e["bonus_paid"]) for e in board["items"]] == [
        ("Asha One", "750.00"),
        ("Ravi Two", None),
    ]
    assert board["latest_bonuses"] == {
        "month": "2026-12",
        "items": [{"user": {"id": asha.id, "name": "Asha One"}, "amount": "750.00"}],
    }
    # Never a salary, or the words that go with a pay.
    centre.at("2027-01-03 10:00")
    for period in ("today", "this_month", "last_month"):
        shown = centre.board(period, viewer=ravi.client)
        assert shown["latest_bonuses"]["month"] == "2026-12"
        for private in ("15000", "15750", "14000", "Super", "Slower"):
            assert private not in json.dumps(shown)
    last = centre.board("last_month", viewer=ravi.client)
    assert last["items"][0]["bonus_paid"] == "750.00"
    assert centre.board("this_month")["items"][0]["bonus_paid"] is None


def test_an_undone_pay_leaves_the_leaderboard(centre, asha, two_jobs):
    ok(centre.set_salary(asha, "15000"))
    centre.finished_job(asha)
    centre.finished_job(asha)
    paid = ok(centre.pay(asha, "15500"), 201)
    ok(centre.undo_pay(paid["id"]))
    board = centre.board("this_month")
    assert board["latest_bonuses"] is None
    assert board["items"][0]["bonus_paid"] is None


def test_pay_is_between_the_admin_and_the_employee(centre, asha, ravi):
    ok(centre.set_salary(asha, "15000"))
    # Before it is paid, the employee is not shown an amount.
    assert centre.page(asha, viewer=asha.client)["pay"] is None
    assert centre.page(asha, viewer=asha.client)["pays"] == []
    paid = ok(centre.pay(asha, "15000", improvement="Come on time"), 201)
    own = centre.page(asha, viewer=asha.client)
    assert (own["pay"], own["pays"]) == (None, [paid])
    # A colleague sees nothing of it and cannot do any of it.
    assert ravi.client.get(f"{PERFORMANCE}/employees/{asha.id}").status_code == 403
    assert ravi.client.get(f"{PERFORMANCE}/employees").status_code == 403
    for person in (asha, ravi):
        assert centre.set_salary(asha, "1", viewer=person.client).status_code == 403
        assert centre.pay(asha, "1", viewer=person.client).status_code == 403
        assert centre.undo_pay(paid["id"], viewer=person.client).status_code == 403


def test_the_database_refuses_amounts_that_do_not_fit(centre, asha, admin_user):
    for values in (
        "'2026-12-01', 1, 2, 100, 0, 0, 90",  # the total is wrong
        "'2026-12-01', 1, 2, 0, 0, 0, 0",
        "'2026-12-01', 1, 2, 100, 5, 0, 105",  # a bonus below the target
        "'2026-12-02', 1, 2, 100, 0, 0, 100",  # not the first of a month
        "'2026-12-01', 1, 2, 100, 0, -5, 95",
    ):
        with pytest.raises(IntegrityError), centre.db.begin_nested():
            centre.db.execute(
                text(
                    "INSERT INTO employee_pays (month, completed_jobs, "
                    "monthly_target, salary, bonus, extra, total, user_id, paid_by) "
                    f"VALUES ({values}, :u, :a)"
                ),
                {"u": asha.id, "a": admin_user.id},
            )
