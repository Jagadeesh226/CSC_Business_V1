"""Migration e6f7a8b9c0d2 (targets, leaderboard, bonus), up and down with
finished jobs present.

Runs Alembic on the test database and commits, so it cleans up after
itself and leaves the database at head. Every value here is FAKE.
"""

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, inspect, text

BACKEND_DIR = Path(__file__).resolve().parents[1]
BEFORE = "b3c4d5e6f7a9"
AFTER = "e6f7a8b9c0d2"
MARK = "migration-test-credits"
TABLES = {"job_credits", "performance_targets", "employee_bonuses"}
# employee_bonuses became employee_pays later (e3f4a5b6c7d9).
NOW = {"job_credits", "performance_targets", "employee_pays"}


def _clean(engine: Engine) -> None:
    jobs = f"SELECT id FROM jobs WHERE job_number LIKE '{MARK}%'"
    users = f"SELECT id FROM users WHERE email LIKE '{MARK}%'"
    present = set(inspect(engine).get_table_names())
    with engine.begin() as c:
        c.execute(text(f"DELETE FROM notifications WHERE user_id IN ({users})"))
        if "job_credits" in present:
            c.execute(text(f"DELETE FROM job_credits WHERE job_id IN ({jobs})"))
        for table in ("job_status_history", "job_assignments"):
            c.execute(text(f"DELETE FROM {table} WHERE job_id IN ({jobs})"))
        c.execute(text(f"DELETE FROM jobs WHERE job_number LIKE '{MARK}%'"))
        c.execute(text(f"DELETE FROM customers WHERE name = '{MARK}'"))
        c.execute(text(f"DELETE FROM users WHERE email LIKE '{MARK}%'"))


@pytest.fixture
def alembic(test_engine: Engine) -> Iterator:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    previous = os.environ.get("DATABASE_URL")
    os.environ["DATABASE_URL"] = test_engine.url.render_as_string(hide_password=False)

    def to(revision: str, *, down: bool = False) -> None:
        (command.downgrade if down else command.upgrade)(config, revision)

    try:
        yield to
    finally:
        try:
            _clean(test_engine)
            to("heads")
        finally:
            if previous is None:
                os.environ.pop("DATABASE_URL", None)
            else:
                os.environ["DATABASE_URL"] = previous


def _add_user(c, name: str, role: str) -> int:
    return c.scalar(
        text(
            "INSERT INTO users (name, email, password_hash, role, is_active, "
            "must_change_password) VALUES (:n, :e, 'x', :r, true, false) RETURNING id"
        ),
        {"n": name, "e": f"{MARK}-{name}@example.com", "r": role},
    )


def _add_job(c, name, customer, status, *, moves=(), people=(), off=()) -> int:
    """``moves``: (new status, who, when) in order."""
    job = c.scalar(
        text(
            "INSERT INTO jobs (job_number, customer_id, title, status) "
            "VALUES (:n, :c, 'Fake', :s) RETURNING id"
        ),
        {"n": f"{MARK}-{name}", "c": customer, "s": status},
    )
    for user in (*people, *off):
        c.execute(
            text(
                "INSERT INTO job_assignments (job_id, user_id, assigned_by, "
                "unassigned_at) VALUES (:j, :u, :u, "
                "CASE WHEN :off THEN now() ELSE NULL END)"
            ),
            {"j": job, "u": user, "off": user in off},
        )
    old = None
    for new, who, when in moves:
        c.execute(
            text(
                "INSERT INTO job_status_history (job_id, old_status, new_status, "
                "changed_by, changed_at) VALUES (:j, :o, :n, :w, :t)"
            ),
            {"j": job, "o": old, "n": new, "w": who, "t": when},
        )
        old = new
    return job


def test_credits_are_filled_in_from_the_history(alembic, test_engine):
    alembic(BEFORE, down=True)
    assert not TABLES & set(inspect(test_engine).get_table_names())
    first, second = "2026-11-10 10:00:00+00", "2026-11-12 10:00:00+00"
    with test_engine.begin() as c:
        admin = _add_user(c, "admin", "admin")
        asha = _add_user(c, "asha", "employee")
        ravi = _add_user(c, "ravi", "employee")
        customer = c.scalar(
            text(f"INSERT INTO customers (name) VALUES ('{MARK}') RETURNING id")
        )

        def job(name, status, **more):
            return _add_job(c, name, customer, status, **more)

        expected = {
            # Whoever finished it, not whoever was put on it first.
            job(
                "shared",
                "completed",
                moves=[("completed", ravi, first)],
                people=[asha, ravi],
            ): (ravi, True, first),
            # The last time it was finished.
            job(
                "twice",
                "completed",
                moves=[
                    ("completed", asha, first),
                    ("pending", asha, second),
                    ("completed", asha, second),
                ],
                people=[asha],
            ): (asha, True, second),
            # Finished by the admin: the employee on it now.
            job(
                "by-admin",
                "completed",
                moves=[("completed", admin, first)],
                people=[ravi],
                off=[asha],
            ): (ravi, True, first),
            # Finished by the admin alone.
            job("admins-own", "completed", moves=[("completed", admin, first)]): (
                admin,
                False,
                first,
            ),
            # Nobody noted, one employee on it.
            job(
                "unknown",
                "completed",
                moves=[("completed", None, first)],
                people=[asha],
            ): (asha, True, first),
        }
        # None of these counts.
        job("nobody", "completed", moves=[("completed", None, first)])
        job("pending", "pending", people=[asha])
        job(
            "reopened",
            "pending",
            moves=[("completed", asha, first), ("pending", asha, second)],
            people=[asha],
        )
        job(
            "cancelled",
            "cancelled",
            moves=[("cancelled", admin, first)],
            people=[asha],
        )

    alembic(AFTER)
    with test_engine.connect() as c:
        rows = c.execute(
            text(
                "SELECT k.job_id, k.user_id, k.as_employee, "
                "to_char(k.counted_at AT TIME ZONE 'UTC', "
                "'YYYY-MM-DD HH24:MI:SS+00'), k.reopened_at FROM job_credits k "
                "JOIN jobs j ON j.id = k.job_id WHERE j.job_number LIKE :m"
            ),
            {"m": f"{MARK}%"},
        ).all()
    assert {r[0]: tuple(r[1:4]) for r in rows} == expected
    assert all(r[4] is None for r in rows)

    # Down again with a notification of a new kind: it goes, the rest stays.
    with test_engine.begin() as c:
        for kind in ("target_reached", "job_assigned"):
            c.execute(
                text(
                    "INSERT INTO notifications (user_id, kind, event_key, title, "
                    "body) VALUES (:u, :k, :k, 'Fake', 'Fake')"
                ),
                {"u": asha, "k": kind},
            )
    alembic(BEFORE, down=True)
    assert not TABLES & set(inspect(test_engine).get_table_names())
    with test_engine.connect() as c:
        kinds = c.scalars(
            text("SELECT kind FROM notifications WHERE user_id = :u"), {"u": asha}
        ).all()
    assert kinds == ["job_assigned"]
    # And up once more on the same data.
    alembic("heads")
    assert set(inspect(test_engine).get_table_names()) >= NOW
