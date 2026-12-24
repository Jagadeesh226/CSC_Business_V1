"""The plain rules of the leaderboard and the bonus (no database)."""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest

from app.services.performance_rules import (
    Score,
    bonus_for,
    day_winners,
    gold_stars,
    places,
    scores_from,
)
from app.services.target_service import (
    month_name,
    month_of,
    month_text,
    next_month,
    previous_month,
)

MON, TUE, WED = date(2026, 12, 14), date(2026, 12, 15), date(2026, 12, 16)


@pytest.mark.parametrize(
    ("completed", "expected"),
    [
        ({}, {}),
        # The owner's example: 13 jobs come above 8.
        ({1: 8, 2: 13}, {1: 2, 2: 1}),
        # Equal numbers share a place and the next one is skipped.
        ({1: 9, 2: 9, 3: 4}, {1: 1, 2: 1, 3: 3}),
        ({1: 9, 2: 5, 3: 5, 4: 5, 5: 1}, {1: 1, 2: 2, 3: 2, 4: 2, 5: 5}),
        # Nobody has a place without a finished job.
        ({1: 0, 2: 3}, {2: 1}),
        ({1: 0, 2: 0}, {}),
    ],
)
def test_places(completed, expected):
    assert places(completed) == expected


@pytest.mark.parametrize(
    ("jobs", "winners"),
    [({}, set()), ({1: 0}, set()), ({1: 3, 2: 7}, {2}), ({1: 7, 2: 7, 3: 1}, {1, 2})],
)
def test_day_winners(jobs, winners):
    assert day_winners(jobs) == winners


def test_a_gold_star_is_won_on_days_that_are_over():
    scores = {
        1: Score({MON: 5, TUE: 3, WED: 90}),
        2: Score({MON: 4, TUE: 3}),
        3: Score({MON: 1}),
    }
    # Monday: 1. Tuesday: 1 and 2 share it. Wednesday is not over yet.
    assert gold_stars(scores, today=WED) == {1: 2, 2: 1}
    assert gold_stars(scores, today=MON) == {}


def test_a_score_adds_up_its_days():
    score = Score({MON: 20, TUE: 19, WED: 25})
    assert (score.completed, score.days_worked, score.days_at(20)) == (64, 3, 2)
    assert (score.on(TUE), score.on(date(2026, 12, 1))) == (19, 0)
    assert (Score().completed, Score().days_worked, Score().days_at(1)) == (0, 0, 0)


def test_scores_are_grouped_per_person():
    early = datetime(2026, 12, 14, 9, tzinfo=UTC)
    late = datetime(2026, 12, 15, 9, tzinfo=UTC)
    scores = scores_from([(1, TUE, 2, late), (1, MON, 3, early), (2, MON, 1, early)])
    assert scores[1].by_day == {MON: 3, TUE: 2}
    assert scores[1].last_finished_at == late
    assert scores[2].completed == 1


@pytest.mark.parametrize(
    ("completed", "amount", "extra", "expected"),
    [
        (499, "2000", None, None),  # never before the target
        (500, "2000", None, "2000"),
        (640, "2000", None, "2000"),
        (500, "2000", "5", "2000"),
        (512, "2000", "5", "2060"),
        (512, "2000", "2.50", "2030.00"),
        (512, None, None, None),  # no amount set: nothing is invented
    ],
)
def test_the_bonus(completed, amount, extra, expected):
    def money(value):
        return Decimal(value) if value else None

    assert bonus_for(completed, 500, money(amount), money(extra)) == money(expected)


def test_months():
    assert month_of(date(2026, 12, 25)) == date(2026, 12, 1)
    assert next_month(date(2026, 12, 31)) == date(2027, 1, 1)
    assert next_month(date(2027, 1, 1)) == date(2027, 2, 1)
    assert previous_month(date(2027, 1, 31)) == date(2026, 12, 1)
    assert previous_month(date(2028, 3, 1)) == date(2028, 2, 1)
    assert month_text(date(2027, 2, 1)) == "2027-02"
    assert month_name(date(2027, 2, 1)) == "February 2027"
