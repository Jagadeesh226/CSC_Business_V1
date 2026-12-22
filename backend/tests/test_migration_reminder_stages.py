"""Migration b3c4d5e6f7a9 (reminder stages), up and down with existing
reminders present.

Runs Alembic on the test database and commits, so it cleans up after
itself and leaves the database at head. Every value here is FAKE.
"""

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, text

BACKEND_DIR = Path(__file__).resolve().parents[1]
BEFORE = "a7b8c9d0e1f3"
MARK = "migration-test-stages"


@pytest.fixture
def alembic(test_engine: Engine) -> Iterator:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    previous = os.environ.get("DATABASE_URL")
    os.environ["DATABASE_URL"] = test_engine.url.render_as_string(hide_password=False)

    def to(revision: str) -> None:
        if revision == "head":
            command.upgrade(config, "head")
        else:
            command.downgrade(config, revision)

    try:
        yield to
    finally:
        try:
            _clean(test_engine)
            to("head")
        finally:
            if previous is None:
                os.environ.pop("DATABASE_URL", None)
            else:
                os.environ["DATABASE_URL"] = previous


def _clean(engine: Engine) -> None:
    vehicles = (
        "SELECT v.id FROM vehicles v JOIN customers c ON c.id = v.customer_id "
        f"WHERE c.name = '{MARK}'"
    )
    with engine.begin() as c:
        c.execute(
            text(
                "DELETE FROM notifications WHERE reminder_id IN (SELECT id FROM "
                f"vehicle_reminders WHERE vehicle_id IN ({vehicles}))"
            )
        )
        c.execute(
            text(f"DELETE FROM vehicle_reminders WHERE vehicle_id IN ({vehicles})")
        )
        c.execute(text(f"DELETE FROM vehicles WHERE id IN ({vehicles})"))
        c.execute(text(f"DELETE FROM customers WHERE name = '{MARK}'"))
        c.execute(text(f"DELETE FROM users WHERE email LIKE '{MARK}%'"))


TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date"


def _old_data(engine: Engine) -> dict:
    """Reminders made before stages, with 25, 8 and 3 days left when made."""
    with engine.begin() as c:
        user = c.scalar(
            text(
                "INSERT INTO users (name, email, password_hash, role, is_active, "
                "must_change_password) VALUES ('Migration Test', "
                f"'{MARK}@example.com', 'x', 'employee', true, false) RETURNING id"
            )
        )
        customer = c.scalar(
            text(f"INSERT INTO customers (name) VALUES ('{MARK}') RETURNING id")
        )
        vehicle = c.scalar(
            text(
                "INSERT INTO vehicles (customer_id, registration_number, "
                "registration_key, category, assigned_to) VALUES "
                "(:c, 'KA 01 MS 0001', 'KA01MS0001', 'private_four_wheeler', :u) "
                "RETURNING id"
            ),
            {"c": customer, "u": user},
        )
        ids = {}
        for kind, days in (("insurance", 25), ("pucc", 8), ("tax", 3)):
            ids[kind] = c.scalar(
                text(
                    "INSERT INTO vehicle_reminders (vehicle_id, expiry_type, "
                    f"valid_until, status) VALUES (:v, :k, {TODAY} + :d, 'open') "
                    "RETURNING id"
                ),
                {"v": vehicle, "k": kind, "d": days},
            )
            c.execute(
                text(
                    "INSERT INTO notifications (user_id, kind, reminder_id, title, "
                    "body) VALUES (:u, 'vehicle_expiry', :r, 'Fake', 'Fake')"
                ),
                {"u": user, "r": ids[kind]},
            )
    return {"user": user, "vehicle": vehicle, "reminders": ids}


def test_stages_up_and_down(alembic, test_engine):
    alembic(BEFORE)
    data = _old_data(test_engine)
    alembic("head")

    with test_engine.connect() as c:
        stages = dict(
            c.execute(
                text(
                    "SELECT expiry_type, stage FROM vehicle_reminders "
                    "WHERE vehicle_id = :v"
                ),
                {"v": data["vehicle"]},
            ).all()
        )
    assert stages == {"insurance": 20, "pucc": 10, "tax": 5}

    # At head: a later stage of the same insurance expiry, with its own
    # notification.
    with test_engine.begin() as c:
        later = c.scalar(
            text(
                "INSERT INTO vehicle_reminders (vehicle_id, expiry_type, "
                "valid_until, stage, status) SELECT vehicle_id, expiry_type, "
                "valid_until, 10, 'open' FROM vehicle_reminders WHERE id = :r "
                "RETURNING id"
            ),
            {"r": data["reminders"]["insurance"]},
        )
        c.execute(
            text(
                "INSERT INTO notifications (user_id, kind, reminder_id, title, "
                "body) VALUES (:u, 'vehicle_expiry', :r, 'Fake', 'Fake')"
            ),
            {"u": data["user"], "r": later},
        )
        with (
            pytest.raises(Exception, match="ck_vehicle_reminders_stage"),
            c.begin_nested(),
        ):
            c.execute(
                text("UPDATE vehicle_reminders SET stage = 7 WHERE id = :r"),
                {"r": later},
            )

    alembic(BEFORE)
    with test_engine.connect() as c:
        kept = c.execute(
            text(
                "SELECT id, expiry_type FROM vehicle_reminders "
                "WHERE vehicle_id = :v ORDER BY id"
            ),
            {"v": data["vehicle"]},
        ).all()
        noted = c.scalars(
            text(
                "SELECT reminder_id FROM notifications WHERE user_id = :u "
                "ORDER BY reminder_id"
            ),
            {"u": data["user"]},
        ).all()
    # The newest row of each expiry stays, with its notification.
    expected = sorted(
        [
            (data["reminders"]["pucc"], "pucc"),
            (data["reminders"]["tax"], "tax"),
            (later, "insurance"),
        ]
    )
    assert [tuple(r) for r in kept] == expected
    assert noted == [i for i, _ in expected]
