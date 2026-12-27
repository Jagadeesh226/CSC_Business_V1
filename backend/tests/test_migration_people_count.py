"""Migration b7c8d9e0f1a3 (how many people a job is for), up and down with a
job made before it.

Runs Alembic on the test database and commits, so it cleans up after
itself and leaves the database at head. Every value here is FAKE.
"""

import pytest
from sqlalchemy import Engine, inspect, text
from test_migration_performance import alembic  # noqa: F401

BEFORE = "e3f4a5b6c7d9"
AFTER = "b7c8d9e0f1a3"


@pytest.fixture
def old_job(alembic, test_engine: Engine):  # noqa: F811
    alembic(BEFORE, down=True)
    with test_engine.begin() as c:
        customer = c.scalar(
            text("INSERT INTO customers (name) VALUES ('Fake Before') RETURNING id")
        )
        job = c.scalar(
            text(
                "INSERT INTO jobs (job_number, customer_id, title, status) "
                "VALUES ('CSC-FAKE-1', :c, 'Fake', 'pending') RETURNING id"
            ),
            {"c": customer},
        )
    yield job
    alembic("heads")
    with test_engine.begin() as c:
        c.execute(text("DELETE FROM jobs WHERE id = :j"), {"j": job})
        c.execute(text("DELETE FROM customers WHERE id = :c"), {"c": customer})


def test_an_older_job_stays_without_a_number(alembic, test_engine, old_job):  # noqa: F811
    alembic(AFTER)
    with test_engine.begin() as c:
        row = c.execute(
            text("SELECT people_count, service_option FROM jobs WHERE id = :j"),
            {"j": old_job},
        ).one()
        assert tuple(row) == (None, None)
        c.execute(
            text("UPDATE jobs SET people_count = 3 WHERE id = :j"), {"j": old_job}
        )
    alembic(BEFORE, down=True)
    columns = {c["name"] for c in inspect(test_engine).get_columns("jobs")}
    assert not columns & {"people_count", "service_option"}
    with test_engine.begin() as c:
        kept = c.scalar(text("SELECT title FROM jobs WHERE id = :j"), {"j": old_job})
    assert kept == "Fake"
