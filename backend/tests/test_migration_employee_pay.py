"""Migration e3f4a5b6c7d9 (salaries and pay), up and down with a bonus that
was given before it.

Runs Alembic on the test database and commits, so it cleans up after
itself and leaves the database at head. Every value here is FAKE.
"""

import pytest
from sqlalchemy import Engine, inspect, text
from test_migration_performance import _add_user, alembic  # noqa: F401

BEFORE = "d2e3f4a5b6c8"
AFTER = "e3f4a5b6c7d9"


@pytest.fixture
def people(alembic, test_engine: Engine):  # noqa: F811
    """An admin and an employee; gone again before the shared clean-up."""
    alembic(BEFORE, down=True)
    with test_engine.begin() as c:
        ids = _add_user(c, "admin", "admin"), _add_user(c, "asha", "employee")
    yield ids
    alembic("heads")
    with test_engine.begin() as c:
        for table in ("employee_pays", "employee_salaries"):
            c.execute(text(f"DELETE FROM {table} WHERE user_id = :u"), {"u": ids[1]})


def test_a_bonus_becomes_a_pay_and_back(alembic, test_engine, people):  # noqa: F811
    admin, asha = people
    with test_engine.begin() as c:
        c.execute(
            text(
                "INSERT INTO employee_bonuses (user_id, month, completed_jobs, "
                "monthly_target, calculated_amount, amount, note, given_by) "
                "VALUES (:u, '2026-11-01', 510, 500, 500, 600, 'Great', :a)"
            ),
            {"u": asha, "a": admin},
        )
    alembic(AFTER)
    assert "employee_bonuses" not in inspect(test_engine).get_table_names()
    with test_engine.begin() as c:
        row = c.execute(
            text(
                "SELECT salary, calculated_bonus, bonus, extra, total, compliment, "
                "improvement, paid_by, completed_jobs FROM employee_pays "
                "WHERE user_id = :u"
            ),
            {"u": asha},
        ).one()
        assert tuple(row) == (0, 500, 600, 0, 600, "Great", None, admin, 510)
        # What the older version cannot hold.
        c.execute(
            text(
                "INSERT INTO employee_pays (user_id, month, completed_jobs, "
                "monthly_target, salary, bonus, extra, total, paid_by) VALUES "
                "(:u, '2026-10-01', 10, 500, 15000, 0, 0, 15000, :a), "
                "(:u, '2026-09-01', 500, 500, 15000, 500, 50, 15550, :a)"
            ),
            {"u": asha, "a": admin},
        )
        c.execute(
            text(
                "INSERT INTO employee_salaries (user_id, month, amount, set_by) "
                "VALUES (:u, '2026-09-01', 15000, :a)"
            ),
            {"u": asha, "a": admin},
        )
        for kind in ("paid", "bonus_given"):
            c.execute(
                text(
                    "INSERT INTO notifications (user_id, kind, event_key, title, "
                    "body) VALUES (:u, :k, :k, 'Fake', 'Fake')"
                ),
                {"u": asha, "k": kind},
            )

    alembic(BEFORE, down=True)
    assert not {"employee_pays", "employee_salaries"} & set(
        inspect(test_engine).get_table_names()
    )
    with test_engine.connect() as c:
        rows = c.execute(
            text(
                "SELECT to_char(month, 'YYYY-MM'), amount, calculated_amount, note "
                "FROM employee_bonuses WHERE user_id = :u ORDER BY month"
            ),
            {"u": asha},
        ).all()
        kinds = c.scalars(
            text("SELECT kind FROM notifications WHERE user_id = :u"), {"u": asha}
        ).all()
    assert [tuple(r) for r in rows] == [
        ("2026-09", 500, None, None),
        ("2026-11", 600, 500, "Great"),
    ]
    assert kinds == ["bonus_given"]
    # And up once more on the same data.
    alembic("heads")
    with test_engine.connect() as c:
        kept = c.scalar(
            text("SELECT count(*) FROM employee_pays WHERE user_id = :u"), {"u": asha}
        )
    assert kept == 2
