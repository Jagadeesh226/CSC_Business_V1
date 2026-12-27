"""The leaderboard, own progress and the admin's employees page (client
change, 25 Dec 2026). Every name here is fake."""

from datetime import timedelta

import pytest
from performance_helpers import API, PERFORMANCE, ok
from sqlalchemy import delete, text

from app.models import Job, JobFee, Vehicle


@pytest.fixture
def asha(centre):
    return centre.employee("Asha One")


@pytest.fixture
def ravi(centre):
    return centre.employee("Ravi Two")


@pytest.fixture
def sita(centre):
    return centre.employee("Sita Three")


def lines(board):
    return [(e["place"], e["user"]["name"], e["completed"]) for e in board["items"]]


# ---------- leaderboard ----------


def test_more_completed_jobs_come_first(centre, asha, ravi):
    """The owner's example: 13 completed jobs come above 8."""
    centre.finished(asha, "2026-12-16", 8)
    centre.finished(ravi, "2026-12-16", 13)
    board = centre.board()
    assert lines(board) == [(1, "Ravi Two", 13), (2, "Asha One", 8)]
    assert (board["target"], board["period"]) == (20, "today")
    assert board["date_from"] == board["date_to"] == "2026-12-16"


def test_equal_numbers_share_a_place_and_no_jobs_have_none(centre, asha, ravi, sita):
    dev = centre.employee("Dev Four")
    centre.finished(asha, "2026-12-16", 5)
    centre.finished(ravi, "2026-12-16", 5)
    centre.finished(dev, "2026-12-16", 2)
    assert lines(centre.board()) == [
        (1, "Asha One", 5),
        (1, "Ravi Two", 5),
        (3, "Dev Four", 2),
        (None, "Sita Three", 0),
    ]


def test_today_this_month_and_last_month(centre, asha, ravi):
    centre.finished(asha, "2026-11-20", 3)
    centre.finished(ravi, "2026-11-30", 1)
    centre.finished(ravi, "2026-12-01", 4)
    centre.finished(asha, "2026-12-16", 1)
    assert lines(centre.board("today"))[0] == (1, "Asha One", 1)
    month = centre.board("this_month")
    assert lines(month) == [(1, "Ravi Two", 4), (2, "Asha One", 1)]
    assert (month["date_from"], month["date_to"]) == ("2026-12-01", "2026-12-16")
    assert month["target"] == 500
    last = centre.board("last_month")
    assert lines(last) == [(1, "Asha One", 3), (2, "Ravi Two", 1)]
    assert (last["date_from"], last["date_to"]) == ("2026-11-01", "2026-11-30")


def test_the_target_met_mark(centre, asha, ravi):
    ok(centre.set_targets(daily=3, monthly=4))
    centre.finished(asha, "2026-12-16", 3)
    centre.finished(ravi, "2026-12-15", 4)
    centre.finished(ravi, "2026-12-16", 2)
    met = {e["user"]["name"]: e["target_met"] for e in centre.board()["items"]}
    assert met == {"Asha One": True, "Ravi Two": False}
    met = {
        e["user"]["name"]: e["target_met"] for e in centre.board("this_month")["items"]
    }
    assert met == {"Asha One": False, "Ravi Two": True}


def test_gold_stars_are_won_when_the_day_is_over(centre, asha, ravi):
    centre.finished(asha, "2026-12-14", 5)
    centre.finished(ravi, "2026-12-14", 3)
    centre.finished(asha, "2026-12-15", 2)
    centre.finished(ravi, "2026-12-15", 2)  # both win this one
    centre.finished(ravi, "2026-12-16", 9)  # today: not won yet
    stars = {e["user"]["name"]: e["gold_stars"] for e in centre.board()["items"]}
    assert stars == {"Asha One": 2, "Ravi Two": 1}
    centre.at("2026-12-17 09:00")
    stars = {e["user"]["name"]: e["gold_stars"] for e in centre.board()["items"]}
    assert stars == {"Asha One": 2, "Ravi Two": 2}


def test_who_won_the_last_gold_star(centre, asha, ravi):
    assert centre.board()["last_winners"] is None
    centre.finished(asha, "2026-12-12", 6)  # then two days without a job
    centre.finished(ravi, "2026-12-12", 4)
    winners = centre.board()["last_winners"]
    assert winners == {
        "day": "2026-12-12",
        "completed": 6,
        "users": [{"id": asha.id, "name": "Asha One"}],
    }
    centre.finished(ravi, "2026-12-12", 2)
    names = [u["name"] for u in centre.board()["last_winners"]["users"]]
    assert names == ["Asha One", "Ravi Two"]
    assert centre.board("this_month")["last_winners"] is None
    # Too long ago is no news.
    centre.at("2027-01-20 09:00")
    assert centre.board()["last_winners"] is None


def test_the_board_is_for_employees_working_here_now(centre, asha, ravi):
    centre.finished(asha, "2026-11-10", 7)
    centre.finished(asha, "2026-12-15", 7)
    centre.finished(ravi, "2026-12-15", 1)
    ok(centre.admin.post(f"{API}/users/{asha.id}/deactivate"))
    assert lines(centre.board("this_month")) == [(1, "Ravi Two", 1)]
    # A month that is over keeps everyone who earned a place in it.
    assert (1, "Asha One", 7) in lines(centre.board("last_month"))
    # Nor does the star of a day move to somebody else.
    board = centre.board("this_month")
    assert board["items"][0]["gold_stars"] == 0


def test_someone_who_becomes_an_admin_keeps_their_past(centre, asha, ravi):
    centre.finished(asha, "2026-11-10", 7)
    ok(centre.admin.patch(f"{API}/users/{asha.id}", json={"role": "admin"}))
    assert lines(centre.board("last_month"))[0] == (1, "Asha One", 7)
    assert "Asha One" not in [n for _, n, _ in lines(centre.board("this_month"))]


def test_what_employees_see_on_the_leaderboard(centre, asha, ravi):
    ok(centre.set_targets(amount="2000"))
    centre.finished(ravi, "2026-12-16", 2)
    board = centre.board(viewer=asha.client)
    assert lines(board) == [(1, "Ravi Two", 2), (None, "Asha One", 0)]
    # Numbers of jobs only; bonus_paid is always null (test_performance_pay).
    assert set(board["items"][0]) == {
        "user",
        "place",
        "completed",
        "target_met",
        "gold_stars",
        "bonus_paid",
    }


def test_an_unknown_period_is_refused(centre):
    response = centre.admin.get(f"{PERFORMANCE}/leaderboard", params={"period": "x"})
    assert response.status_code == 422


# ---------- own progress ----------


def test_my_progress(centre, asha):
    ok(centre.set_targets(amount="2000"))
    centre.finished(asha, "2026-11-20", 3)
    centre.finished(asha, "2026-12-10", 20)
    centre.finished(asha, "2026-12-15", 19)
    centre.finished(asha, "2026-12-16", 7)
    centre.job(asha)  # pending: not counted
    mine = ok(asha.client.get(f"{PERFORMANCE}/me"))
    assert mine["as_of"] == "2026-12-16"
    assert mine["days_left"] == 16
    assert (mine["completed_today"], mine["completed_this_month"]) == (7, 46)
    assert (mine["target_days"], mine["gold_stars"]) == (1, 2)
    assert mine["targets"] == {
        "month": "2026-12",
        "daily_target": 20,
        "monthly_target": 500,
        "bonus_amount": "2000.00",
        "extra_per_job": None,
        "job_amounts": None,
    }
    assert mine["bonus"] == {
        "status": "not_reached",
        "jobs_to_go": 454,
        "calculated_amount": None,
        "bonus": None,
    }
    assert mine["last_month"]["month"] == "2026-11"
    assert mine["last_month"]["completed"] == 3


@pytest.mark.parametrize(
    ("when", "left"),
    [("2026-12-01 00:01", 31), ("2026-12-31 23:59", 1), ("2028-02-10 12:00", 20)],
)
def test_days_left_counts_today(centre, asha, when, left):
    centre.at(when)
    assert ok(asha.client.get(f"{PERFORMANCE}/me"))["days_left"] == left


# ---------- every employee (admins) ----------


def test_the_admin_sees_every_employees_status(centre, asha, ravi):
    centre.finished(asha, "2026-12-15", 20)
    centre.finished(asha, "2026-12-16", 4)
    centre.job(asha)
    late = centre.job(asha, ravi)
    ok(
        centre.admin.patch(
            f"{API}/jobs/{late}",
            json={"due_date": (centre.today - timedelta(days=1)).isoformat()},
        )
    )
    overview = centre.overview()
    assert (overview["month"], overview["days_left"]) == ("2026-12", 16)
    everyone = {e["user"]["name"]: e for e in overview["employees"]}
    assert list(everyone) == ["Asha One", "Ravi Two"]
    one = everyone["Asha One"]
    assert (one["completed_today"], one["completed"], one["place"]) == (4, 24, 1)
    assert (one["pending"], one["overdue"], one["follow_ups_due"]) == (2, 1, 0)
    assert (one["target_days"], one["days_worked"], one["gold_stars"]) == (1, 2, 1)
    assert one["last_finished_at"].startswith("2026-12-16T")
    two = everyone["Ravi Two"]
    assert (two["completed"], two["place"], two["pending"]) == (0, None, 1)
    assert two["last_finished_at"] is None


def test_an_earlier_month(centre, asha, ravi):
    centre.finished(asha, "2026-11-20", 3)
    new = centre.employee("New Joiner", joined="2026-12-05")
    overview = centre.overview("2026-11")
    names = [e["user"]["name"] for e in overview["employees"]]
    assert names == ["Asha One", "Ravi Two"]  # not here yet in November
    assert overview["days_left"] is None
    one = overview["employees"][0]
    assert (one["completed"], one["completed_today"]) == (3, None)
    assert new.user.name in [e["user"]["name"] for e in centre.overview()["employees"]]


def test_someone_who_left_stays_in_the_months_they_worked(centre, asha):
    centre.finished(asha, "2026-12-15", 2)
    ok(centre.admin.post(f"{API}/users/{asha.id}/deactivate"))
    one = centre.status(asha)
    assert (one["is_active"], one["completed"], one["place"]) == (False, 2, None)
    ok(centre.admin.get(f"{PERFORMANCE}/employees/{asha.id}"))


@pytest.mark.parametrize("path", ["employees", "employees/{id}", "employees/{id}/jobs"])
def test_only_real_months_up_to_this_one(centre, asha, path):
    url = f"{PERFORMANCE}/{path.format(id=asha.id)}"
    for month in ("2026-13", "2026-1", "december", "2026-12-01", "1999-01"):
        assert centre.admin.get(url, params={"month": month}).status_code == 422
    later = centre.admin.get(url, params={"month": "2027-01"})
    assert later.status_code == 422
    assert later.json()["detail"] == "Choose this month or an earlier one."


# ---------- one employee ----------


def test_one_employee_day_by_day(centre, asha):
    centre.finished(asha, "2026-12-01", 2)
    centre.finished(asha, "2026-12-16", 5)
    page = centre.page(asha)
    assert [d["day"] for d in page["days"]] == [
        f"2026-12-{n:02d}" for n in range(1, 17)
    ]
    assert page["days"][0]["completed"] == 2 and page["days"][-1]["completed"] == 5
    assert sum(d["completed"] for d in page["days"]) == page["completed"] == 7
    # A month that is over shows all its days.
    assert len(centre.page(asha, "2026-11")["days"]) == 30


def test_what_is_worth_checking_before_a_bonus(centre, asha):
    """The same service twice for one customer, and jobs without a fee."""
    regular, other = centre.make_customer(), centre.make_customer()
    centre.finished_job(asha, customer=regular)
    centre.finished_job(asha, customer=regular)
    centre.finished_job(asha, customer=other)
    free = centre.finished_job(asha, customer=other, service=centre.make_service())
    centre.db.execute(delete(JobFee).where(JobFee.job_id == free))
    centre.db.flush()
    page = centre.page(asha)
    assert page["admin"] == {
        "collected": "0.00",
        "repeated_jobs": 2,
        "jobs_without_fees": 1,
    }
    url = f"{PERFORMANCE}/employees/{asha.id}/jobs"
    repeats = ok(centre.admin.get(url, params={"check": "repeated"}))
    assert repeats["total"] == 2
    assert {i["job"]["customer"]["id"] for i in repeats["items"]} == {regular.id}
    assert all(i["repeated"] for i in repeats["items"])
    no_fees = ok(centre.admin.get(url, params={"check": "no_fees"}))
    assert [i["job"]["id"] for i in no_fees["items"]] == [free]
    assert not no_fees["items"][0]["repeated"]


def test_the_same_service_for_two_vehicles_is_not_a_repeat(centre, asha):
    """An owner of two vehicles has two honest jobs; the same vehicle twice
    is worth a look."""
    owner = centre.make_customer()
    cars = [
        Vehicle(
            customer_id=owner.id,
            registration_number=f"GA01AB000{n}",
            registration_key=f"GA01AB000{n}",
            category="private_four_wheeler",
        )
        for n in (1, 2)
    ]
    centre.db.add_all(cars)
    centre.db.flush()

    def insured(car):
        job = centre.finished_job(asha, customer=owner)
        centre.db.get(Job, job).vehicle_id = car.id
        centre.db.flush()
        return job

    first, second = insured(cars[0]), insured(cars[1])
    assert centre.page(asha)["admin"]["repeated_jobs"] == 0
    again = insured(cars[0])
    assert centre.page(asha)["admin"]["repeated_jobs"] == 2
    repeats = ok(
        centre.admin.get(
            f"{PERFORMANCE}/employees/{asha.id}/jobs", params={"check": "repeated"}
        )
    )
    assert [i["job"]["id"] for i in repeats["items"]] == [first, again]
    assert second not in {i["job"]["id"] for i in repeats["items"]}


def test_money_the_employee_took(centre, asha):
    job = centre.finished_job(asha)
    ok(
        centre.admin.post(
            f"{API}/jobs/{job}/payments",
            json={"amount": "10.00", "method": "cash"},
            headers={"Idempotency-Key": "performance-admin-0001"},
        ),
        201,
    )
    ok(
        asha.client.post(
            f"{API}/jobs/{job}/payments",
            json={"amount": "40.00", "method": "cash"},
            headers={"Idempotency-Key": "performance-asha-0001"},
        ),
        201,
    )
    # Payments are dated by the real clock, not the pretended one.
    real_month = centre.db.scalar(
        text("SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')")
    )
    centre.at(f"{real_month}-28 12:00")
    assert centre.page(asha, real_month)["admin"]["collected"] == "40.00"


def test_the_jobs_behind_the_number(centre, asha):
    centre.finished(asha, "2026-11-30", 1)
    centre.finished(asha, "2026-12-14", 2)
    centre.finished(asha, "2026-12-16", 3)
    centre.job(asha)
    url = f"{PERFORMANCE}/employees/{asha.id}/jobs"
    first = ok(centre.admin.get(url, params={"page_size": 4}))
    assert (first["total"], first["total_pages"], len(first["items"])) == (5, 2, 4)
    times = [i["counted_at"] for i in first["items"]]
    assert times == sorted(times, reverse=True)
    assert all(i["job"]["status"] == "completed" for i in first["items"])
    day = ok(centre.admin.get(url, params={"day": "2026-12-14"}))
    assert day["total"] == 2
    wrong = centre.admin.get(url, params={"day": "2026-11-30"})
    assert wrong.status_code == 422
    assert wrong.json()["detail"] == "The day must be in December 2026."
    assert ok(centre.admin.get(url, params={"month": "2026-11"}))["total"] == 1


# ---------- who may see what ----------


def test_employees_see_their_own_page_without_the_admins_part(centre, asha):
    centre.finished(asha, "2026-12-16", 2)
    page = centre.page(asha, viewer=asha.client)
    assert (page["completed"], page["admin"]) == (2, None)
    jobs = ok(asha.client.get(f"{PERFORMANCE}/employees/{asha.id}/jobs"))
    assert jobs["total"] == 2
    assert [i["repeated"] for i in jobs["items"]] == [None, None]
    refused = asha.client.get(
        f"{PERFORMANCE}/employees/{asha.id}/jobs", params={"check": "repeated"}
    )
    assert refused.status_code == 403


def test_employees_cannot_open_a_colleagues_page(centre, asha, ravi):
    centre.finished(ravi, "2026-12-16", 2)
    for path in (f"employees/{ravi.id}", f"employees/{ravi.id}/jobs", "employees/9999"):
        response = asha.client.get(f"{PERFORMANCE}/{path}")
        assert response.status_code == 403, path
        assert response.json() == {"detail": "You can only see your own work."}


def test_an_employee_sees_only_jobs_they_may_still_open(centre, asha, ravi):
    """A job that earned Asha's bonus stays hers, but once it was handed to
    Ravi she can no longer open it, so its customer is not shown to her."""
    ok(centre.set_targets(daily=1, monthly=2))
    kept, handed = centre.finished_job(asha), centre.finished_job(asha)
    ok(centre.give(asha, "2026-12"), 201)
    centre.reopen(handed)
    centre.take_off(handed, asha)
    centre.assign(handed, ravi)
    centre.finish(handed, by=ravi)
    url = f"{PERFORMANCE}/employees/{asha.id}/jobs"
    mine = ok(asha.client.get(url))
    assert [i["job"]["id"] for i in mine["items"]] == [kept]
    assert ok(centre.admin.get(url))["total"] == 2
    assert asha.client.get(f"{API}/jobs/{handed}").status_code == 404


def test_an_admin_is_not_an_employee(centre, admin_user):
    for user_id in (admin_user.id, 999_999):
        response = centre.admin.get(f"{PERFORMANCE}/employees/{user_id}")
        assert response.status_code == 404
        assert response.json() == {"detail": "Employee not found."}


def test_another_type_of_the_same_service_is_not_a_repeat(centre, asha):
    """An owner who registers a family and a company as tenants has two
    honest jobs; two families are worth a look."""
    owner = centre.make_customer()

    def verified(kind):
        job = centre.finished_job(asha, customer=owner)
        centre.db.get(Job, job).service_type = kind
        centre.db.flush()
        return job

    first, other = verified("Family"), verified("Company or Business")
    assert centre.page(asha)["admin"]["repeated_jobs"] == 0
    again = verified("Family")
    assert centre.page(asha)["admin"]["repeated_jobs"] == 2
    repeats = ok(
        centre.admin.get(
            f"{PERFORMANCE}/employees/{asha.id}/jobs", params={"check": "repeated"}
        )
    )
    assert [i["job"]["id"] for i in repeats["items"]] == [first, again]
    assert other not in {i["job"]["id"] for i in repeats["items"]}


def test_another_choice_inside_the_type_is_not_a_repeat(centre, asha):
    """A company registers its shop and its staff rooms: two honest jobs."""
    owner = centre.make_customer()

    def verified(use):
        job = centre.finished_job(asha, customer=owner)
        row = centre.db.get(Job, job)
        row.service_type, row.service_option = "Company or Business", use
        centre.db.flush()
        return job

    verified("Commercial Use")
    verified("Resident/Staff Accommodation")
    assert centre.page(asha)["admin"]["repeated_jobs"] == 0
    verified("Commercial Use")
    assert centre.page(asha)["admin"]["repeated_jobs"] == 2
