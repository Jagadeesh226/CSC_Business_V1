"""One finished job, one credit: whom a job counts for and on which day
(client change, 25 Dec 2026). The rules are listed in credit_service."""

import pytest
from performance_helpers import API, ok
from sqlalchemy import func, select

from app.models import JobCredit


@pytest.fixture
def asha(centre):
    return centre.employee("Asha One")


@pytest.fixture
def ravi(centre):
    return centre.employee("Ravi Two")


def test_only_completed_jobs_count(centre, asha):
    centre.job(asha)  # stays pending
    cancelled = centre.job(asha)
    ok(centre.admin.post(f"{API}/jobs/{cancelled}/cancel", json={"reason": "Asked"}))
    assert centre.status(asha)["completed"] == 0
    centre.finished_job(asha)
    status = centre.status(asha)
    assert (status["completed"], status["completed_today"]) == (1, 1)
    assert status["pending"] == 1


def test_a_shared_job_counts_once_for_whoever_finished_it(centre, asha, ravi):
    job = centre.job(asha, ravi)
    centre.finish(job, by=ravi)
    assert centre.status(ravi)["completed"] == 1
    assert centre.status(asha)["completed"] == 0


def test_ending_the_service_with_a_remark_counts_too(centre, asha):
    job = centre.job(asha)
    ok(
        asha.client.post(
            f"{API}/jobs/{job}/updates",
            json={"remark": "Delivered", "outcome": "end_service"},
        ),
        201,
    )
    assert centre.status(asha)["completed"] == 1
    # A follow-up on a finished job opens it again.
    ok(
        asha.client.post(
            f"{API}/jobs/{job}/updates",
            json={"remark": "Came back", "outcome": "follow_up"},
        ),
        201,
    )
    assert centre.status(asha)["completed"] == 0


def test_a_job_the_admin_finishes_counts_for_the_employee_on_it(centre, asha, ravi):
    job = centre.job(ravi, asha)  # Ravi was put on it first
    centre.finish(job)
    assert centre.status(ravi)["completed"] == 1
    assert centre.status(asha)["completed"] == 0


def test_an_admins_own_job_is_not_on_the_board(centre, asha, admin_user):
    job = centre.job()
    centre.finish(job)
    credit = centre.credit(job)
    assert (credit.user_id, credit.as_employee) == (admin_user.id, False)
    assert [e["user"]["name"] for e in centre.board()["items"]] == ["Asha One"]
    # It is still one of the centre's completed jobs, on the home page.
    home = ok(centre.admin.get(f"{API}/dashboard"))
    assert home["jobs"]["completed_today"] == 1
    assert sum(w["completed_today"] for w in home["workload"]) == 1


def test_opened_again_it_stops_counting_until_finished_again(centre, asha):
    job = centre.finished_job(asha)
    centre.reopen(job, by=asha)
    assert centre.status(asha)["completed"] == 0
    assert centre.page(asha)["open_again"] == 1
    centre.finish(job, by=asha)
    assert centre.status(asha)["completed"] == 1
    assert centre.page(asha)["open_again"] == 0
    assert centre.db.scalar(select(func.count()).select_from(JobCredit)) == 1


def test_an_old_job_finished_again_goes_back_to_its_own_day(centre, asha):
    """Otherwise opening old jobs again would fill today's number."""
    centre.at("2026-12-14 15:00")
    job = centre.finished_job(asha)
    centre.at("2026-12-16 10:00")
    centre.reopen(job, by=asha)
    centre.finish(job, by=asha)
    assert centre.per_day(asha, "2026-12") == {"2026-12-14": 1}
    assert centre.status(asha)["completed_today"] == 0


def test_last_months_job_never_counts_for_this_month(centre, asha):
    centre.at("2026-11-30 15:00")
    job = centre.finished_job(asha)
    centre.at("2026-12-01 10:00")
    centre.reopen(job, by=asha)
    assert centre.per_day(asha, "2026-11") == {}
    centre.finish(job, by=asha)
    assert centre.per_day(asha, "2026-11") == {"2026-11-30": 1}
    assert centre.per_day(asha, "2026-12") == {}


def test_a_job_ended_by_mistake_counts_on_the_day_it_is_really_done(centre, asha):
    centre.at("2026-12-14 15:00")
    job = centre.finished_job(asha)
    centre.at("2026-12-14 15:02")
    centre.reopen(job, by=asha)
    centre.at("2026-12-16 10:00")
    centre.finish(job, by=asha)
    assert centre.per_day(asha, "2026-12") == {"2026-12-16": 1}


def test_a_colleague_cannot_take_over_a_finished_job(centre, asha, ravi):
    job = centre.job(asha, ravi)
    centre.finish(job, by=asha)
    centre.reopen(job, by=ravi)
    centre.finish(job, by=ravi)
    assert centre.status(asha)["completed"] == 1
    assert centre.status(ravi)["completed"] == 0


def test_a_job_handed_over_counts_for_whoever_finishes_it(centre, asha, ravi):
    centre.at("2026-12-14 15:00")
    job = centre.finished_job(asha)
    centre.at("2026-12-16 10:00")
    centre.reopen(job)
    centre.take_off(job, asha)
    centre.assign(job, ravi)
    centre.finish(job, by=ravi)
    assert centre.status(asha)["completed"] == 0
    assert centre.per_day(ravi, "2026-12") == {"2026-12-16": 1}


def test_an_admin_finishing_again_leaves_it_with_the_employee(centre, asha, ravi):
    centre.at("2026-12-14 15:00")
    job = centre.job(asha, ravi)
    centre.finish(job, by=ravi)
    centre.at("2026-12-16 10:00")
    centre.reopen(job)
    centre.finish(job)
    assert centre.per_day(ravi, "2026-12") == {"2026-12-14": 1}
    assert centre.per_day(asha, "2026-12") == {}


def test_an_admins_job_counts_for_the_employee_who_finishes_it_later(centre, asha):
    centre.at("2026-12-14 15:00")
    job = centre.job()
    centre.finish(job)
    centre.at("2026-12-16 10:00")
    centre.reopen(job)
    centre.assign(job, asha)
    centre.finish(job, by=asha)
    assert centre.per_day(asha, "2026-12") == {"2026-12-16": 1}


def test_an_admins_own_job_goes_back_to_its_day_too(centre):
    centre.at("2026-12-14 15:00")
    job = centre.job()
    centre.finish(job)
    first = centre.credit(job).counted_at
    centre.at("2026-12-16 10:00")
    centre.reopen(job)
    centre.finish(job)
    assert centre.credit(job).counted_at == first
    centre.reopen(job)
    centre.finish(job)
    assert centre.credit(job).counted_at == first


def test_a_cancelled_job_never_counts_again(centre, asha):
    job = centre.finished_job(asha)
    centre.reopen(job)
    ok(centre.admin.post(f"{API}/jobs/{job}/cancel", json={"reason": "Never real"}))
    assert centre.status(asha)["completed"] == 0


def test_a_job_that_earned_a_bonus_stays_in_that_month(centre, asha, ravi):
    """Not even on the same day, and not when it is handed over."""
    ok(centre.set_targets(daily=1, monthly=2))
    centre.at("2026-12-31 16:00")
    mine, handed = centre.finished_job(asha), centre.finished_job(asha)
    ok(centre.give(asha, "2026-12"), 201)
    centre.reopen(mine, by=asha)
    centre.reopen(handed)
    centre.take_off(handed, asha)
    centre.assign(handed, ravi)
    assert centre.status(asha)["completed"] == 0
    centre.at("2027-01-04 10:00")
    centre.finish(mine, by=asha)
    centre.finish(handed, by=ravi)
    assert centre.per_day(asha, "2026-12") == {"2026-12-31": 2}
    assert centre.per_day(asha, "2027-01") == {}
    assert centre.per_day(ravi, "2027-01") == {}


def test_the_day_is_the_day_in_india(centre, asha):
    # 23:59 and 00:01 in India are both the 10th in London.
    centre.at("2026-12-10 23:59")
    centre.finished_job(asha)
    centre.at("2026-12-11 00:01")
    centre.finished_job(asha)
    assert centre.per_day(asha, "2026-12") == {"2026-12-10": 1, "2026-12-11": 1}
    assert centre.status(asha)["completed_today"] == 1


def test_the_home_page_shows_the_same_numbers(centre, asha, ravi):
    """The employee's own tiles, the admin's team list and the leaderboard
    never disagree, also for a job two people were on."""
    centre.finish(centre.job(asha, ravi), by=asha)
    centre.finished_job(asha)
    centre.finished_job(ravi)
    for person, expected in ((asha, 2), (ravi, 1)):
        tiles = ok(person.client.get(f"{API}/dashboard"))["jobs"]
        assert tiles["completed_today"] == expected
        assert tiles["completed_this_month"] == expected
    home = ok(centre.admin.get(f"{API}/dashboard"))
    assert home["jobs"]["completed_today"] == 3
    team = {w["user"]["id"]: w["completed_today"] for w in home["workload"]}
    board = {e["user"]["id"]: e["completed"] for e in centre.board()["items"]}
    assert {who: team[who] for who in board} == board == {asha.id: 2, ravi.id: 1}
