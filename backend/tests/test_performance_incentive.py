"""The additional incentive (owner, 27 Dec 2026): an amount for each finished
job, set for its department. A day's jobs earn it when the daily target was
reached that day; once the month's target is reached, all jobs of the month
do. The admin may change the amount before paying it. Every name and amount
here is fake."""

import json
from collections import Counter
from datetime import date

import pytest
from performance_helpers import PERFORMANCE, ok
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from test_performance_bonus import audit, notes

from app.models import PerformanceJobAmount
from app.services.performance_rules import jobs_that_earn

MON, TUE, WED = date(2026, 12, 14), date(2026, 12, 15), date(2026, 12, 16)
POLICE, HEALTH = 1, 2


@pytest.fixture
def asha(centre):
    return centre.employee("Asha One")


@pytest.fixture
def ravi(centre):
    return centre.employee("Ravi Two")


@pytest.fixture
def police(centre):
    return centre.department("Police")


@pytest.fixture
def health(centre):
    return centre.department("Health")


def earned(centre, person, month=None):
    """What the Employees page says a month earned so far."""
    status = centre.status(person, month)
    assert status["pay"]["bonus"] == (status["bonus"]["calculated_amount"] or "0.00")
    assert centre.page(person, month)["pay"] == status["pay"]
    return status["pay"]["bonus"]


# ---------- the rule by itself ----------


@pytest.mark.parametrize(
    ("days", "expected"),
    [
        ({}, {}),
        # A day at the target earns, one below it does not.
        ({MON: {POLICE: 10}, TUE: {POLICE: 9}}, {POLICE: 10}),
        # The target is for all jobs of the day together.
        ({MON: {POLICE: 6, HEALTH: 4}}, {POLICE: 6, HEALTH: 4}),
        # A job without a department helps to reach it but earns nothing.
        ({MON: {POLICE: 9, None: 1}}, {POLICE: 9}),
        # The month's target reached (30): days below the daily one count too.
        (
            {MON: {POLICE: 20}, TUE: {HEALTH: 7}, WED: {POLICE: 3}},
            {POLICE: 23, HEALTH: 7},
        ),
        # One short of it: only the day on target.
        ({MON: {POLICE: 20}, TUE: {HEALTH: 7}, WED: {POLICE: 2}}, {POLICE: 20}),
    ],
)
def test_the_jobs_that_earn(days, expected):
    assert jobs_that_earn(days, 10, 30) == Counter(expected)


# ---------- setting the amounts ----------


def test_an_admin_sets_an_amount_for_each_department(centre, police, health):
    saved = ok(centre.set_amounts({police: "5", health: "2.50"}, daily=10))
    assert [
        (a["category"]["id"], a["category"]["name"], a["amount"])
        for a in saved["this_month"]["job_amounts"]
    ] == [
        (police.category_id, "Police", "5.00"),
        (health.category_id, "Health", "2.50"),
    ]
    assert centre.overview()["targets"] == saved["this_month"]
    # The list is replaced as a whole.
    changed = ok(centre.set_amounts({health: "3"}, daily=10))["this_month"]
    assert [a["amount"] for a in changed["job_amounts"]] == ["3.00"]
    assert [
        (e["from"]["incentive_per_job"], e["to"]["incentive_per_job"])
        for e in audit(centre.db, "targets_updated")
    ] == [
        ({}, {"Police": "5.00", "Health": "2.50"}),
        ({"Police": "5.00", "Health": "2.50"}, {"Health": "3.00"}),
    ]


def test_an_older_client_keeps_the_amounts(centre, police):
    ok(centre.set_amounts({police: "5"}))
    saved = ok(centre.set_targets(daily=25))["this_month"]
    assert saved["daily_target"] == 25
    assert [a["amount"] for a in saved["job_amounts"]] == ["5.00"]


@pytest.mark.parametrize("amount", ["0", "-1", "1.001", "ten", None])
def test_a_wrong_amount_is_refused(centre, police, amount):
    assert centre.set_amounts({police: amount}).status_code == 422
    assert centre.db.scalar(select(func.count(PerformanceJobAmount.id))) == 0


def test_each_department_once_and_only_known_ones(centre, police):
    def save(*ids):
        return centre.admin.put(
            f"{PERFORMANCE}/targets",
            json={
                "applies_from": "this_month",
                "daily_target": 20,
                "monthly_target": 500,
                "job_amounts": [{"category_id": i, "amount": "5"} for i in ids],
            },
        )

    assert save(police.category_id, police.category_id).status_code == 422
    unknown = save(police.category_id, 999_999)
    assert unknown.status_code == 422
    assert unknown.json()["detail"] == "Choose a department from the list."
    assert centre.overview()["targets"]["job_amounts"] == []


def test_the_database_refuses_them_too(centre, police):
    ok(centre.set_amounts({police: "5"}))
    for month, amount in (
        ("2026-12-01", "7"),  # the same department twice
        ("2026-12-01", "0"),
        ("2026-11-01", "7"),  # no targets of that month
    ):
        with pytest.raises(IntegrityError), centre.db.begin_nested():
            centre.db.execute(
                text(
                    "INSERT INTO performance_job_amounts (month, category_id, amount) "
                    f"VALUES ('{month}', :c, {amount})"
                ),
                {"c": police.category_id},
            )


def test_the_amounts_of_next_month_are_planned(centre, asha, police):
    ok(centre.set_amounts({police: "5"}, daily=2))
    planned = ok(centre.set_amounts({police: "8"}, daily=2, applies_from="next_month"))
    assert planned["this_month"]["job_amounts"][0]["amount"] == "5.00"
    assert planned["next_month"]["job_amounts"][0]["amount"] == "8.00"
    # The targets stay, so an employee has nothing to read about next month.
    own = ok(asha.client.get(f"{PERFORMANCE}/targets"))
    assert (own["next_month"], own["this_month"]["job_amounts"]) == (None, None)
    centre.finished(asha, "2026-12-10", 2, service=police)
    centre.finished(asha, "2027-01-05", 2, service=police)
    centre.at("2027-01-05 18:00")
    assert earned(centre, asha, "2026-12") == "10.00"
    assert earned(centre, asha) == "16.00"
    # The same as this month again: the plan goes.
    centre.at("2026-12-20 10:00")
    same = ok(centre.set_amounts({police: "5"}, daily=2, applies_from="next_month"))
    assert same["next_month"] is None


# ---------- what it comes to ----------


def test_days_on_target_earn_even_when_the_month_falls_short(
    centre, asha, police, health
):
    """The owner's example: the target for 20 days, and not on the others."""
    ok(centre.set_amounts({police: "5", health: "2"}, daily=10, monthly=500))
    for day in range(1, 21):
        centre.finished(asha, f"2026-12-{day:02}", 6, service=police)
        centre.finished(asha, f"2026-12-{day:02}", 4, service=health)
    centre.finished(asha, "2026-12-21", 9, service=police)
    centre.at("2027-01-02 10:00")
    # 20 days x (6 x 5 + 4 x 2)
    assert earned(centre, asha, "2026-12") == "760.00"
    state = centre.status(asha, "2026-12")["pay"]
    assert [
        (i["category"]["name"], i["jobs"], i["amount"], i["total"])
        for i in state["bonus_items"]
    ] == [
        ("Police", 120, "5.00", "600.00"),
        ("Health", 80, "2.00", "160.00"),
    ]
    assert centre.status(asha, "2026-12")["bonus"]["status"] == "not_reached"


def test_the_months_target_makes_every_job_count(centre, asha, police):
    ok(centre.set_amounts({police: "5"}, daily=10, monthly=25))
    centre.finished(asha, "2026-12-10", 12, service=police)
    centre.finished(asha, "2026-12-11", 8, service=police)
    centre.finished(asha, "2026-12-12", 4, service=police)
    assert earned(centre, asha) == "60.00"
    centre.finished_job(asha, service=police)  # the 25th
    assert earned(centre, asha) == "125.00"
    assert centre.overview()["bonuses_due"][0]["calculated_amount"] == "125.00"


def test_the_day_reached_with_its_last_job(centre, asha, police):
    ok(centre.set_amounts({police: "5"}, daily=2))
    first = centre.finished_job(asha, service=police)
    assert earned(centre, asha) == "0.00"
    centre.finished_job(asha, service=police)
    assert earned(centre, asha) == "10.00"
    # Opened again it does not count, and the day is below its target.
    centre.reopen(first, by=asha)
    assert earned(centre, asha) == "0.00"


def test_a_department_without_an_amount_earns_nothing(centre, asha, police, health):
    centre.finished(asha, "2026-12-10", 3, service=police)
    centre.finished(asha, "2026-12-10", 2, service=health)
    # No amount at all: nothing is invented, and there is nothing to list.
    ok(centre.set_amounts({}, daily=5))
    state = centre.status(asha)["pay"]
    assert (state["bonus"], state["bonus_items"]) == ("0.00", [])
    ok(centre.set_amounts({police: "5"}, daily=5))
    state = centre.status(asha)["pay"]
    assert state["bonus"] == "15.00"
    # The admin sees which one was left out.
    assert [
        (i["category"]["name"], i["jobs"], i["amount"], i["total"])
        for i in state["bonus_items"]
    ] == [("Police", 3, "5.00", "15.00"), ("Health", 2, None, "0.00")]


def test_everybody_earns_by_their_own_jobs(centre, asha, ravi, police):
    ok(centre.set_amounts({police: "5"}, daily=3))
    centre.finished(asha, "2026-12-10", 3, service=police)
    centre.finished(ravi, "2026-12-10", 2, service=police)
    assert (earned(centre, asha), earned(centre, ravi)) == ("15.00", "0.00")


# ---------- paying it ----------


@pytest.fixture
def worth_ten(centre, asha, police):
    """₹12,000 a month, and ₹10 earned."""
    ok(centre.set_salary(asha, "12000"))
    ok(centre.set_amounts({police: "5"}, daily=2))
    centre.finished(asha, "2026-12-10", 2, service=police)


def test_the_amount_worked_out_is_paid(centre, asha, worth_ten):
    paid = ok(centre.pay(asha, "12010"), 201)
    assert (paid["bonus"], paid["total"]) == ("10.00", "12010.00")
    state = centre.status(asha)["pay"]
    assert (state["bonus_when_paid"], state["bonus_missing"]) == ("10.00", False)
    assert notes(centre.db, asha.id, "paid")[0].body == (
        "Salary ₹12,000 + additional incentive ₹10."
    )


@pytest.mark.parametrize(
    ("typed", "total"), [("750.50", "12750.50"), ("4", "12004"), ("0", "12000")]
)
def test_the_admin_may_pay_another_amount(centre, asha, worth_ten, typed, total):
    paid = ok(centre.pay(asha, total, bonus=typed), 201)
    assert float(paid["bonus"]) == float(typed)
    state = centre.status(asha)["pay"]
    # Both amounts are kept, and a lower one is not "missing".
    assert (state["bonus_when_paid"], state["bonus_missing"]) == ("10.00", False)
    [entry] = audit(centre.db, "employee_paid")
    assert entry["incentive_worked_out"] == "10.00"
    assert float(entry["additional_incentive"]) == float(typed)
    centre.at("2027-01-02 10:00")
    assert centre.overview()["pays_due"] == []


def test_an_incentive_for_a_month_that_earned_none(centre, asha):
    ok(centre.set_salary(asha, "12000"))
    paid = ok(centre.pay(asha, "12300", bonus="300"), 201)
    assert (paid["bonus"], paid["completed_jobs"]) == ("300.00", 0)
    assert centre.status(asha)["pay"]["bonus_when_paid"] is None


def test_only_the_total_the_admin_saw_is_paid(centre, asha, police, worth_ten):
    centre.finished(asha, "2026-12-11", 2, service=police)
    # The admin still had ₹10 on the screen, not typed by them.
    refused = centre.pay(asha, "12010")
    assert refused.status_code == 409
    assert refused.json()["detail"] == (
        "The amount changed to ₹12,020 in the meantime. Check it again."
    )
    # What an admin typed is theirs, but the sum must be right.
    assert centre.pay(asha, "12010", bonus="9000").status_code == 409
    ok(centre.pay(asha, "12500", bonus="500"), 201)


def test_more_earned_after_the_pay_is_not_lost(centre, asha, ravi, police, worth_ten):
    ok(centre.set_salary(ravi, "12000"))
    centre.finished(ravi, "2026-12-10", 2, service=police)
    ok(centre.pay(asha, "12010"), 201)
    ok(centre.pay(ravi, "12500", bonus="500"), 201)
    for person in (asha, ravi):
        centre.finished(person, "2026-12-16", 2, service=police)
    centre.at("2027-01-02 10:00")
    # Ravi was given more than all of it.
    [due] = centre.overview()["pays_due"]
    assert (due["user"]["name"], due["bonus"], due["bonus_missing"]) == (
        "Asha One",
        "20.00",
        True,
    )
    assert centre.status(asha, "2026-12")["pay"]["bonus_missing"] is True
    assert centre.status(ravi, "2026-12")["pay"]["bonus_missing"] is False


# ---------- who sees what ----------


def test_an_employee_sees_it_once_it_is_paid(centre, asha, ravi, worth_ten):
    def shown():
        return [
            ok(asha.client.get(f"{PERFORMANCE}/{path}"))
            for path in ("me", f"employees/{asha.id}", "targets", "leaderboard")
        ]

    mine, page, targets, _ = shown()
    assert mine["bonus"]["calculated_amount"] is None
    assert page["bonus"]["calculated_amount"] is None
    assert (page["pay"], page["targets"]["job_amounts"]) == (None, None)
    assert mine["targets"]["job_amounts"] is None
    assert targets["this_month"]["job_amounts"] is None
    for answer in shown():
        assert "10.00" not in json.dumps(answer)
    assert ravi.client.get(f"{PERFORMANCE}/employees/{asha.id}").status_code == 403

    ok(centre.pay(asha, "12500", bonus="500"), 201)
    mine, page, _, board = shown()
    assert mine["bonus"]["bonus"]["amount"] == "500.00"
    assert page["pays"][0]["bonus"] == "500.00"
    # Not that something else had been worked out, and nothing for colleagues.
    for answer in (mine, page):
        assert '"10.00"' not in json.dumps(answer)
    assert "500.00" not in json.dumps(board)


def test_without_amounts_nobody_is_promised_any(centre, asha, admin_user):
    ok(centre.set_amounts({}, daily=1, monthly=1))
    centre.finished_job(asha)
    assert notes(centre.db, asha.id, "target_reached")[0].body == "Well done!"
    assert notes(centre.db, admin_user.id, "bonus_due")[0].body == (
        "Open Employees to see their month."
    )
