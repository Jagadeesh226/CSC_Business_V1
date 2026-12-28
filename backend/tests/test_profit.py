"""The profit report (client change, 28 Dec 2026): money received, less the
department fees, the salaries and the other costs. "Today" is 16 Dec 2026,
11:00 in India. Every name and amount here is fake."""

import itertools
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from performance_helpers import API, IST, ok
from sqlalchemy import select

from app.models import AuditLog, Payment
from app.services.profit_service import days_of, spread

PROFIT = f"{API}/reports/profit"
_keys = itertools.count(1)
AMOUNTS = (
    "collected",
    "department_fees",
    "gross_profit",
    "salaries",
    "incentives",
    "other_costs",
    "profit",
)


@pytest.fixture
def books(centre):
    return Books(centre)


class Books:
    """Jobs with fees and payments on chosen days, and the report."""

    def __init__(self, centre):
        self.centre = centre
        self.admin = centre.admin

    def job(self, own="0", department="0"):
        """A job whose fees are exactly these."""
        job_id = self.centre.job()
        for fee in ok(self.admin.get(f"{API}/jobs/{job_id}/fees"))["items"]:
            self.admin.delete(f"{API}/jobs/{job_id}/fees/{fee['id']}")
        for kind, amount in (("expense", own), ("department", department)):
            if Decimal(amount):
                self.fee(job_id, kind, amount)
        return job_id

    def fee(self, job_id, kind, amount):
        body = {"fee_type": kind, "amount": amount}
        return ok(self.admin.post(f"{API}/jobs/{job_id}/fees", json=body), 201)["id"]

    def paid(self, job_id, amount, when):
        """'2026-12-15 10:00', the time in India."""
        made = ok(
            self.admin.post(
                f"{API}/jobs/{job_id}/payments",
                json={"amount": amount, "method": "cash"},
                headers={"Idempotency-Key": f"profit-{next(_keys):08d}"},
            ),
            201,
        )
        row = self.centre.db.scalars(
            select(Payment).where(Payment.job_id == job_id).order_by(Payment.id.desc())
        ).first()
        row.received_at = datetime.fromisoformat(when).replace(tzinfo=IST)
        self.centre.db.flush()
        return made, row.id

    def report(self, first="2026-12-01", last="2026-12-16"):
        r = ok(self.admin.get(PROFIT, params={"date_from": first, "date_to": last}))
        # Whatever the period, its days add up to it, and the sums are right.
        for name in AMOUNTS:
            assert Decimal(r[name]) == sum(Decimal(d[name]) for d in r["by_day"])
        for part in (r, *r["by_day"]):
            a = {name: Decimal(part[name]) for name in AMOUNTS}
            assert a["gross_profit"] == a["collected"] - a["department_fees"]
            assert (
                a["profit"]
                == a["gross_profit"]
                - a["salaries"]
                - a["incentives"]
                - a["other_costs"]
            )
        assert Decimal(r["salaries"]) == sum(
            (Decimal(p["salary"]) for p in r["by_employee"]), Decimal(0)
        )
        assert Decimal(r["other_costs"]) == sum(
            (Decimal(c["amount"]) for c in r["costs"]), Decimal(0)
        )
        return r

    def day(self, day):
        return self.report(day, day)

    def cost(self, name="Electricity", amount="3100", status=201, **when):
        body = {"name": name, "amount": amount, **when}
        body["kind"] = "once" if "date" in when else "monthly"
        return ok(self.admin.post(f"{API}/costs", json=body), status)


# ---------- department fees ----------


def test_the_department_fee_is_covered_first(books):
    """Fees of 700 + 300 for the department, paid in three parts."""
    job = books.job(own="700", department="300")
    books.paid(job, "200", "2026-12-10 10:00")
    books.paid(job, "500", "2026-12-12 10:00")
    books.paid(job, "300", "2026-12-14 10:00")
    split = [
        (d["date"], d["collected"], d["department_fees"], d["gross_profit"])
        for d in books.report()["by_day"]
        if Decimal(d["collected"])
    ]
    assert split == [
        ("2026-12-10", "200.00", "200.00", "0.00"),
        ("2026-12-12", "500.00", "100.00", "400.00"),
        ("2026-12-14", "300.00", "0.00", "300.00"),
    ]
    whole = books.report()
    assert (whole["collected"], whole["department_fees"]) == ("1000.00", "300.00")
    assert (whole["gross_profit"], whole["payment_count"]) == ("700.00", 3)
    # What was paid before the period had covered it already.
    later = books.report("2026-12-14", "2026-12-16")
    assert (later["collected"], later["department_fees"]) == ("300.00", "0.00")


def test_the_department_never_takes_more_than_was_received(books):
    only_department = books.job(department="500")
    books.paid(only_department, "120.50", "2026-12-15 10:00")
    no_department = books.job(own="80")
    books.paid(no_department, "80", "2026-12-15 11:00")
    r = books.day("2026-12-15")
    assert (r["collected"], r["department_fees"]) == ("200.50", "120.50")


def test_two_payments_at_the_same_moment(books):
    job = books.job(own="100", department="100")
    books.paid(job, "50", "2026-12-15 10:00")
    books.paid(job, "150", "2026-12-15 10:00")
    assert books.day("2026-12-15")["department_fees"] == "100.00"


def test_voided_payments_and_removed_fees_do_not_count(books):
    job = books.job(own="100", department="300")
    _, first = books.paid(job, "250", "2026-12-14 10:00")
    books.paid(job, "150", "2026-12-15 10:00")
    assert books.day("2026-12-15")["department_fees"] == "50.00"
    ok(books.admin.post(f"{API}/payments/{first}/void", json={"reason": "Wrong job"}))
    r = books.report()
    assert (r["collected"], r["department_fees"]) == ("150.00", "150.00")
    fees = ok(books.admin.get(f"{API}/jobs/{job}/fees"))["items"]
    department = next(f for f in fees if f["fee_type"] == "department")
    books.admin.delete(f"{API}/jobs/{job}/fees/{department['id']}")
    assert books.report()["gross_profit"] == "150.00"


def test_days_are_the_centres(books):
    """00:30 in India is still the day before in UTC."""
    books.paid(books.job(own="100"), "100", "2026-12-15 00:30")
    assert books.day("2026-12-15")["collected"] == "100.00"
    assert books.day("2026-12-14")["collected"] == "0.00"


# ---------- salaries ----------


@pytest.fixture
def asha(centre):
    """₹31,000 a month: ₹1,000 a day in December."""
    person = centre.employee("Asha One")
    ok(centre.set_salary(person, "31000", month="2026-12"))
    return person


def test_a_salary_counts_a_little_each_day(books, asha):
    assert books.day("2026-12-16")["salaries"] == "1000.00"
    r = books.report()
    assert (r["salaries"], r["profit"]) == ("16000.00", "-16000.00")
    assert r["by_employee"] == [
        {
            "user": {"id": asha.id, "name": "Asha One"},
            "days": 16,
            "salary": "16000.00",
            "incentives": "0.00",
        }
    ]


def test_days_to_come_are_left_out(books, asha):
    books.cost(from_month="2026-12")
    r = books.report("2026-12-01", "2026-12-31")
    assert (r["counted_to"], len(r["by_day"])) == ("2026-12-16", 16)
    assert (r["salaries"], r["other_costs"]) == ("16000.00", "1600.00")
    ahead = books.report("2026-12-17", "2026-12-31")
    assert (ahead["counted_to"], ahead["by_day"]) == (None, [])
    assert (ahead["profit"], ahead["costs"]) == ("0.00", [])


def test_a_month_adds_up_to_its_salary(books, asha):
    ok(books.centre.set_salary(asha, "10000", month="2026-11"))
    ok(books.centre.set_salary(asha, "31000", month="2026-12"))
    books.centre.at("2027-03-05 10:00")
    november = books.report("2026-11-01", "2026-11-30")
    assert november["salaries"] == "10000.00"
    assert {d["salaries"] for d in november["by_day"]} == {"333.33", "333.34"}
    # Two salaries in one period, and February has 28 days.
    r = books.report("2026-11-30", "2027-02-28")
    by_day = {d["date"]: d["salaries"] for d in r["by_day"]}
    assert (by_day["2026-11-30"], by_day["2026-12-01"]) == ("333.33", "1000.00")
    assert Decimal(r["salaries"]) == Decimal("333.33") + 3 * 31000


def test_somebody_new_counts_from_their_first_day(books):
    ravi = books.centre.employee("Ravi Two", joined="2026-12-15")
    ok(books.centre.set_salary(ravi, "31000", month="2026-12"))
    r = books.report()
    assert (r["salaries"], r["by_employee"][0]["days"]) == ("2000.00", 2)
    # Set from an earlier month: they worked here before the app knew them.
    ok(books.centre.set_salary(ravi, "31000", month="2026-11"))
    assert books.report()["salaries"] == "16000.00"


def changed_at(books, action, when):
    """The last such change was made at this time in India."""
    entry = books.centre.db.scalars(
        select(AuditLog).where(AuditLog.action == action).order_by(AuditLog.id.desc())
    ).first()
    entry.created_at = datetime.fromisoformat(when).replace(tzinfo=IST)
    books.centre.db.flush()


def test_somebody_who_left_stops_counting(books, asha):
    ok(books.admin.post(f"{API}/users/{asha.id}/deactivate"))
    changed_at(books, "user_deactivated", "2026-12-05 18:00")
    r = books.report()
    assert (r["salaries"], r["by_employee"][0]["days"]) == ("5000.00", 5)
    ok(books.admin.post(f"{API}/users/{asha.id}/reactivate"))
    changed_at(books, "user_reactivated", "2026-12-14 09:00")
    assert books.report()["salaries"] == "8000.00"
    assert books.day("2026-12-10")["salaries"] == "0.00"


def test_somebody_who_became_an_admin_stops_counting(books, asha):
    ok(books.admin.patch(f"{API}/users/{asha.id}", json={"role": "admin"}))
    changed_at(books, "user_updated", "2026-12-10 12:00")
    assert books.report()["salaries"] == "10000.00"
    # A change of the name alone changes nothing.
    ok(books.admin.patch(f"{API}/users/{asha.id}", json={"name": "Asha New"}))
    assert books.report()["by_employee"][0]["days"] == 10


def test_an_inactive_account_with_no_known_day_does_not_count(books, asha):
    asha.user.is_active = False
    books.centre.db.flush()
    r = books.report()
    assert (r["salaries"], r["by_employee"], r["salary_missing"]) == ("0.00", [], [])


def test_a_paid_month_counts_what_was_paid(books, asha):
    books.centre.at("2027-01-03 10:00")
    december = ("2026-12-01", "2026-12-31")
    assert books.report(*december)["salaries"] == "31000.00"
    paid = ok(books.centre.pay(asha, "31930", bonus="620", extra="310"), 201)
    r = books.report(*december)
    assert (r["salaries"], r["incentives"]) == ("31000.00", "930.00")
    assert r["by_employee"][0]["incentives"] == "930.00"
    assert books.day("2026-12-10")["incentives"] == "30.00"
    # January is not paid: its salary counts, and nothing extra.
    assert books.day("2027-01-02")["incentives"] == "0.00"
    # A salary changed afterwards does not change what was paid.
    ok(books.centre.set_salary(asha, "62000", month="2026-12"))
    assert books.report(*december)["salaries"] == "31000.00"
    ok(books.centre.undo_pay(paid["id"]))
    r = books.report(*december)
    assert (r["salaries"], r["incentives"]) == ("62000.00", "0.00")


def test_a_full_month_paid_to_somebody_new_counts_in_full(books):
    ravi = books.centre.employee("Ravi Two", joined="2026-12-30")
    ok(books.centre.set_salary(ravi, "31000", month="2026-12"))
    books.centre.at("2027-01-03 10:00")
    assert books.report("2026-12-01", "2026-12-31")["salaries"] == "2000.00"
    ok(books.centre.pay(ravi, "31000"), 201)
    assert books.report("2026-12-01", "2026-12-31")["salaries"] == "31000.00"
    assert books.day("2026-12-29")["salaries"] == "0.00"


def test_a_missing_salary_is_named(books, asha):
    ravi = books.centre.employee("Ravi Two", joined="2026-12-10")
    # Asha's salary starts in December only.
    r = books.report("2026-11-20", "2026-12-16")
    assert r["salary_missing"] == [
        {"user": {"id": asha.id, "name": "Asha One"}, "months": ["2026-11"]},
        {"user": {"id": ravi.id, "name": "Ravi Two"}, "months": ["2026-12"]},
    ]
    assert books.report("2026-12-01", "2026-12-09")["salary_missing"] == []
    ok(books.centre.set_salary(ravi, "0", month="2026-12"))
    assert books.report()["salary_missing"] == []


# ---------- other costs ----------


def test_a_cost_counts_on_its_day(books):
    made = books.cost("Printer repair", "450.50", date="2026-12-10")
    assert books.report()["other_costs"] == "450.50"
    assert books.day("2026-12-10")["profit"] == "-450.50"
    assert books.day("2026-12-11")["costs"] == []
    (entry,) = books.report()["costs"]
    assert entry == {"cost": made, "amount": "450.50"}
    assert (made["kind"], made["from_month"]) == ("once", None)


def test_a_monthly_cost_counts_a_little_each_day_until_it_ends(books):
    books.cost("Internet", "1000", from_month="2026-10", until_month="2026-11")
    books.cost("Rent", "3100", from_month="2026-12")
    october = books.report("2026-10-01", "2026-10-31")
    assert [c["amount"] for c in october["costs"]] == ["1000.00"]
    r = books.report("2026-09-01", "2026-12-16")
    amounts = {c["cost"]["name"]: c["amount"] for c in r["costs"]}
    assert amounts == {"Internet": "2000.00", "Rent": "1600.00"}
    assert books.day("2026-09-30")["other_costs"] == "0.00"
    assert books.day("2026-12-01")["other_costs"] == "100.00"


def test_a_cost_is_corrected_and_removed(books):
    made = books.cost("Electrcity", "3100", from_month="2026-12")
    url = f"{API}/costs/{made['id']}"
    right = {
        "name": "Electricity",
        "kind": "monthly",
        "amount": "6200",
        "from_month": "2026-12",
    }
    changed = ok(books.admin.put(url, json=right))
    assert (changed["name"], changed["amount"]) == ("Electricity", "6200.00")
    ok(books.admin.put(url, json=right))  # the same again: nothing changes
    assert books.report()["other_costs"] == "3200.00"
    once = {"name": "Bill", "kind": "once", "amount": "50", "date": "2026-12-16"}
    assert ok(books.admin.put(url, json=once))["from_month"] is None
    assert books.day("2026-12-16")["other_costs"] == "50.00"
    assert books.admin.delete(url).status_code == 204
    assert books.report()["costs"] == []
    assert books.admin.delete(url).status_code == 404
    assert books.admin.put(url, json=right).status_code == 404
    actions = books.centre.db.scalars(
        select(AuditLog.action)
        .where(AuditLog.entity_type == "business_cost")
        .order_by(AuditLog.id)
    ).all()
    assert actions == ["cost_added", "cost_changed", "cost_changed", "cost_removed"]


@pytest.mark.parametrize(
    "wrong",
    [
        {"name": "  "},
        {"name": "x" * 101},
        {"amount": "0"},
        {"amount": "-5"},
        {"amount": "10.001"},
        {"date": "2026-12-17"},  # tomorrow
        {"date": "1999-12-31"},
        {"date": None},
        {"from_month": "2026-12"},  # a day and a month
        {"kind": "monthly"},
        {"kind": "monthly", "date": None},
        {"kind": "monthly", "date": None, "from_month": "2027-01"},
        {"kind": "monthly", "date": None, "from_month": "2026-13"},
        {
            "kind": "monthly",
            "date": None,
            "from_month": "2026-12",
            "until_month": "2026-11",
        },
        {"id": 5},
    ],
)
def test_a_wrong_cost_is_refused(books, wrong):
    body = {"name": "Rent", "kind": "once", "amount": "10", "date": "2026-12-16"}
    response = books.admin.post(f"{API}/costs", json={**body, **wrong})
    assert response.status_code == 422, response.text
    assert books.report()["costs"] == []


# ---------- the whole report ----------


def test_everything_together(books, asha):
    job = books.job(own="5000", department="1200")
    books.paid(job, "6200", "2026-12-16 10:00")
    books.cost("Internet", "3100", from_month="2026-12")
    books.cost("Paper", "250", date="2026-12-16")
    r = books.day("2026-12-16")
    assert {name: r[name] for name in AMOUNTS} == {
        "collected": "6200.00",
        "department_fees": "1200.00",
        "gross_profit": "5000.00",
        "salaries": "1000.00",
        "incentives": "0.00",
        "other_costs": "350.00",
        "profit": "3650.00",
    }
    # The money received is the same as in the collections report.
    same = ok(
        books.admin.get(
            f"{API}/reports/collections",
            params={"date_from": "2026-12-16", "date_to": "2026-12-16"},
        )
    )
    assert (same["total"], same["count"]) == (r["collected"], r["payment_count"])


def test_the_period_follows_the_other_reports(books):
    today = ok(books.admin.get(PROFIT))
    assert (today["date_from"], today["date_to"]) == ("2026-12-16", "2026-12-16")
    for wrong in (
        {"date_from": "2026-12-16", "date_to": "2026-12-15"},
        {"date_from": "2025-12-01", "date_to": "2026-12-16"},
        {"date_from": "1999-12-01", "date_to": "1999-12-16"},
    ):
        assert books.admin.get(PROFIT, params=wrong).status_code == 422


def test_only_admins_see_the_profit_and_the_costs(books, asha):
    cost = books.cost(date="2026-12-16")
    body = {"name": "Rent", "kind": "once", "amount": "10", "date": "2026-12-16"}
    url = f"{API}/costs/{cost['id']}"
    for response in (
        asha.client.get(PROFIT),
        asha.client.post(f"{API}/costs", json=body),
        asha.client.put(url, json=body),
        asha.client.delete(url),
    ):
        assert response.status_code == 403
    assert len(books.report()["costs"]) == 1


@pytest.mark.parametrize("amount", ["0", "0.01", "0.30", "10000", "9999999999.99"])
def test_a_spread_adds_up_to_the_paisa(amount):
    for month in (date(2026, 2, 1), date(2026, 11, 1), date(2028, 2, 1)):
        parts = spread(Decimal(amount), days_of(month))
        assert sum(parts.values()) == Decimal(amount)
        assert max(parts.values()) - min(parts.values()) <= Decimal("0.01")


def test_utc_and_india_agree_on_the_first_day(books):
    """An account made at 23:30 UTC is made the next day in India."""
    ravi = books.centre.employee("Ravi Two")
    ravi.user.created_at = datetime(2026, 12, 14, 23, 30, tzinfo=UTC)
    books.centre.db.flush()
    ok(books.centre.set_salary(ravi, "31000", month="2026-12"))
    assert books.report()["by_employee"][0]["days"] == 2
