"""Migration e1f2a3b4c5e9 (other costs of the centre), up and down, and what
the table refuses.

Runs Alembic on the test database and commits, so it cleans up after
itself and leaves the database at head. Every value here is FAKE.
"""

import pytest
from sqlalchemy import Engine, inspect, text
from sqlalchemy.exc import IntegrityError
from test_migration_performance import _add_user, alembic  # noqa: F401

BEFORE = "d0e1f2a3b4c6"
AFTER = "e1f2a3b4c5e9"


@pytest.fixture
def admin(alembic, test_engine: Engine):  # noqa: F811
    alembic(BEFORE, down=True)
    with test_engine.begin() as c:
        user_id = _add_user(c, "admin", "admin")
    yield user_id
    alembic("heads")
    with test_engine.begin() as c:
        c.execute(text("DELETE FROM business_costs"))


def test_the_table_comes_and_goes(alembic, test_engine, admin):  # noqa: F811
    assert "business_costs" not in inspect(test_engine).get_table_names()
    alembic(AFTER)
    insert = (
        "INSERT INTO business_costs (name, amount, day, from_month, until_month, "
        "created_by) VALUES ('Rent', {}, {}, {}, {}, :a)"
    )
    with test_engine.begin() as c:
        for row in (
            ("100", "'2026-12-05'", "NULL", "NULL"),
            ("100", "NULL", "'2026-12-01'", "NULL"),
            ("100", "NULL", "'2026-12-01'", "'2027-02-01'"),
        ):
            c.execute(text(insert.format(*row)), {"a": admin})
    for wrong in (
        ("0", "'2026-12-05'", "NULL", "NULL"),
        ("100", "NULL", "NULL", "NULL"),
        ("100", "'2026-12-05'", "'2026-12-01'", "NULL"),
        ("100", "NULL", "'2026-12-05'", "NULL"),
        ("100", "NULL", "'2026-12-01'", "'2027-02-05'"),
        ("100", "NULL", "'2026-12-01'", "'2026-11-01'"),
    ):
        with pytest.raises(IntegrityError), test_engine.begin() as c:
            c.execute(text(insert.format(*wrong)), {"a": admin})
    alembic(BEFORE, down=True)
    assert "business_costs" not in inspect(test_engine).get_table_names()
