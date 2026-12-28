"""Migration d0e1f2a3b4c6 (an amount per job for each department), up and
down: the fixed bonus ends with this month, and older months keep theirs.

Runs Alembic on the test database and commits, so it cleans up after
itself and leaves the database at head. Every value here is FAKE.
"""

import pytest
from sqlalchemy import Engine, inspect, text
from test_migration_performance import _add_user, alembic  # noqa: F401

BEFORE = "c8d9e0f1a2b4"
AFTER = "d0e1f2a3b4c6"
THIS_MONTH = "date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')::date"


@pytest.fixture
def people(alembic, test_engine: Engine):  # noqa: F811
    """An admin and an employee; gone again before the shared clean-up."""
    alembic(BEFORE, down=True)
    with test_engine.begin() as c:
        ids = _add_user(c, "admin", "admin"), _add_user(c, "asha", "employee")
    yield ids
    alembic("heads")
    with test_engine.begin() as c:
        c.execute(text("DELETE FROM employee_pays WHERE user_id = :u"), {"u": ids[1]})
        c.execute(text("DELETE FROM performance_targets"))


def _targets(c) -> list[tuple]:
    """(months from now, daily, monthly, bonus, extra)"""
    return [
        tuple(row)
        for row in c.execute(
            text(
                "SELECT (EXTRACT(YEAR FROM age(month, "
                f"{THIS_MONTH})) * 12 + EXTRACT(MONTH FROM age(month, {THIS_MONTH})))"
                "::int, daily_target, monthly_target, bonus_amount, extra_per_job "
                "FROM performance_targets ORDER BY month"
            )
        )
    ]


def _add_targets(c, months: int, bonus, extra=None) -> None:
    c.execute(
        text(
            "INSERT INTO performance_targets (month, daily_target, monthly_target, "
            f"bonus_amount, extra_per_job) VALUES ({THIS_MONTH} + "
            "make_interval(months => :m), 10, 400, :b, :e)"
        ),
        {"m": months, "b": bonus, "e": extra},
    )


def test_the_fixed_amount_ends_this_month(alembic, test_engine, people):  # noqa: F811
    admin, asha = people
    with test_engine.begin() as c:
        _add_targets(c, -2, 300)
        _add_targets(c, 1, 500, 5)
    alembic(AFTER)
    with test_engine.begin() as c:
        # This month followed the one two months ago; now it has its own row.
        assert _targets(c) == [
            (-2, 10, 400, 300, None),
            (0, 10, 400, None, None),
            (1, 10, 400, None, None),
        ]
        c.execute(
            text(
                "INSERT INTO employee_pays (user_id, month, completed_jobs, "
                "monthly_target, salary, bonus, extra, total, paid_by) VALUES "
                "(:u, '2026-10-01', 10, 500, 15000, 70, 5, 15075, :a), "
                "(:u, '2026-09-01', 500, 500, 15000, 500, 0, 15500, :a)"
            ),
            {"u": asha, "a": admin},
        )

    alembic(BEFORE, down=True)
    assert "performance_job_amounts" not in inspect(test_engine).get_table_names()
    with test_engine.connect() as c:
        rows = c.execute(
            text(
                "SELECT bonus, extra, total FROM employee_pays WHERE user_id = :u "
                "ORDER BY month"
            ),
            {"u": asha},
        ).all()
    assert [tuple(r) for r in rows] == [(500, 0, 15500), (0, 75, 15075)]


def test_this_months_own_amount_ends_too(alembic, test_engine, people):  # noqa: F811
    with test_engine.begin() as c:
        _add_targets(c, -1, 300)
        _add_targets(c, 0, 400, 5)
    alembic(AFTER)
    with test_engine.connect() as c:
        assert _targets(c) == [(-1, 10, 400, 300, None), (0, 10, 400, None, None)]


def test_targets_without_an_amount_are_left_alone(alembic, test_engine, people):  # noqa: F811
    with test_engine.begin() as c:
        _add_targets(c, -1, None)
    alembic(AFTER)
    with test_engine.connect() as c:
        assert _targets(c) == [(-1, 10, 400, None, None)]
