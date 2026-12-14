"""Client Phase 5 migrations, down and up, with old lookup data present
(review N-8): f4a5b6c7d8e9 (vehicle details from documents, VAHAN lookup
removed) and a6b7c8d9e0f1 (review fixes).

Runs Alembic on the test database and commits, so it cleans up after
itself and leaves the database at head with the seeded screenshot type.
Every value here is FAKE.
"""

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, text

BACKEND_DIR = Path(__file__).resolve().parents[1]
BEFORE = "e2f3a4b5c6d8"
CODE = "VEHICLE_STATUS_SCREENSHOT"
ROLE = "vehicle_status_screenshot"
MARK = "migration-test"  # tags every row made here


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
            # Back to a fresh head: the seeded screenshot type as usual.
            to(BEFORE)
            to("head")
        finally:
            if previous is None:
                os.environ.pop("DATABASE_URL", None)
            else:
                os.environ["DATABASE_URL"] = previous


def _clean(engine: Engine) -> None:
    with engine.begin() as c:
        users = "SELECT id FROM users WHERE email LIKE 'migration-test%'"
        customers = f"SELECT id FROM customers WHERE name = '{MARK}'"
        c.execute(text(f"DELETE FROM notifications WHERE user_id IN ({users})"))
        c.execute(
            text(
                "DELETE FROM background_tasks WHERE idempotency_key LIKE "
                "'migration-test%'"
            )
        )
        c.execute(
            text(
                "DELETE FROM document_versions WHERE document_id IN (SELECT id "
                f"FROM documents WHERE customer_id IN ({customers}))"
            )
        )
        c.execute(text(f"DELETE FROM documents WHERE customer_id IN ({customers})"))
        if c.scalar(text("SELECT to_regclass('vehicle_lookups') IS NOT NULL")):
            c.execute(
                text(
                    "DELETE FROM vehicle_lookups WHERE vehicle_id IN (SELECT id "
                    f"FROM vehicles WHERE customer_id IN ({customers}))"
                )
            )
        c.execute(
            text(
                "DELETE FROM vehicle_expiries WHERE vehicle_id IN (SELECT id "
                f"FROM vehicles WHERE customer_id IN ({customers}))"
            )
        )
        c.execute(text(f"DELETE FROM vehicles WHERE customer_id IN ({customers})"))
        c.execute(text(f"DELETE FROM customers WHERE name = '{MARK}'"))
        c.execute(text(f"DELETE FROM users WHERE id IN ({users})"))
        # Types made here (and the migration's own, made again at head).
        c.execute(
            text(
                "DELETE FROM document_types t WHERE t.code LIKE 'VEHICLE_STATUS%' "
                "AND NOT EXISTS (SELECT 1 FROM documents d "
                "WHERE d.document_type_id = t.id) "
                "AND NOT EXISTS (SELECT 1 FROM service_document_requirements r "
                "WHERE r.document_type_id = t.id) "
                "AND NOT EXISTS (SELECT 1 FROM job_checklist_items i "
                "WHERE i.document_type_id = t.id)"
            )
        )


def _old_data(engine: Engine, *, owner_type_with_document: bool) -> dict:
    """What a database at e2f3a4b5c6d8 may hold: a vehicle with a challan
    status, a lookup waiting for a CAPTCHA with its notification and task,
    and the owner's own VEHICLE_STATUS_SCREENSHOT type (no vehicle role)."""
    with engine.begin() as c:
        # Start from no type with that code (a fresh head seeds one).
        c.execute(
            text(
                "DELETE FROM document_types t WHERE t.code LIKE 'VEHICLE_STATUS%' "
                "AND NOT EXISTS (SELECT 1 FROM documents d "
                "WHERE d.document_type_id = t.id) "
                "AND NOT EXISTS (SELECT 1 FROM service_document_requirements r "
                "WHERE r.document_type_id = t.id) "
                "AND NOT EXISTS (SELECT 1 FROM job_checklist_items i "
                "WHERE i.document_type_id = t.id)"
            )
        )
        assert not c.scalar(
            text("SELECT EXISTS (SELECT 1 FROM document_types WHERE code LIKE :c)"),
            {"c": "VEHICLE_STATUS%"},
        ), "a screenshot type in use is left over in the test database"
        user = c.scalar(
            text(
                "INSERT INTO users (name, email, password_hash, role, is_active, "
                "must_change_password) VALUES ('Migration Test', "
                "'migration-test@example.com', 'x', 'admin', true, false) "
                "RETURNING id"
            )
        )
        customer = c.scalar(
            text(f"INSERT INTO customers (name) VALUES ('{MARK}') RETURNING id")
        )
        vehicle = c.scalar(
            text(
                "INSERT INTO vehicles (customer_id, registration_number, "
                "registration_key, category, challan_status) VALUES "
                "(:c, 'KA 01 MT 0001', 'KA01MT0001', 'private_four_wheeler', "
                "'pending') RETURNING id"
            ),
            {"c": customer},
        )
        lookup = c.scalar(
            text(
                "INSERT INTO vehicle_lookups (vehicle_id, requested_by, status, "
                "captcha_png) VALUES (:v, :u, 'waiting_for_captcha', "
                "'\\x89504e47'::bytea) RETURNING id"
            ),
            {"v": vehicle, "u": user},
        )
        c.execute(
            text(
                "INSERT INTO notifications (user_id, kind, vehicle_lookup_id, "
                "event_key, title, body) VALUES (:u, 'lookup_captcha', :l, "
                "'migration-test:captcha', 'Type the code', 'Fake')"
            ),
            {"u": user, "l": lookup},
        )
        c.execute(
            text(
                "INSERT INTO background_tasks (task_type, idempotency_key, payload, "
                "status, attempts, max_attempts, timeout_seconds) VALUES "
                "('vehicle_expiry_lookup', 'migration-test:lookup', "
                "CAST(:p AS JSONB), 'queued', 0, 1, 60)"
            ),
            {"p": f'{{"vehicle_lookup_id": {lookup}}}'},
        )
        owner_type = c.scalar(
            text(
                "INSERT INTO document_types (code, name, is_active, sort_order) "
                "VALUES (:code, 'Owner screenshots', true, 99) RETURNING id"
            ),
            {"code": CODE},
        )
        if owner_type_with_document:
            document = c.scalar(
                text(
                    "INSERT INTO documents (customer_id, document_type_id, filename, "
                    "storage_key, content_type, size_bytes, sha256, current_version, "
                    "status, uploaded_by) VALUES (:c, :t, 'old.pdf', "
                    "'migration-test/old', 'application/pdf', 4, :h, 1, "
                    "'uploaded', :u) RETURNING id"
                ),
                {"c": customer, "t": owner_type, "u": user, "h": "0" * 64},
            )
            c.execute(
                text(
                    "INSERT INTO document_versions (document_id, version, "
                    "storage_key, original_filename, content_type, size_bytes, "
                    "sha256) VALUES (:d, 1, 'migration-test/old', 'old.pdf', "
                    "'application/pdf', 4, :h)"
                ),
                {"d": document, "h": "0" * 64},
            )
    return {"user": user, "vehicle": vehicle, "owner_type": owner_type}


def _types(engine: Engine) -> list[tuple]:
    with engine.connect() as c:
        return [
            tuple(r)
            for r in c.execute(
                text(
                    "SELECT code, vehicle_role, needs_verification, "
                    "jsonb_array_length(COALESCE(ocr_fields, '[]'::jsonb)) "
                    "FROM document_types WHERE code LIKE 'VEHICLE_STATUS%' "
                    "ORDER BY code"
                )
            )
        ]


def _lookup_leftovers(engine: Engine, user: int) -> tuple:
    with engine.connect() as c:
        return (
            c.scalar(text("SELECT to_regclass('vehicle_lookups') IS NOT NULL")),
            c.scalar(
                text("SELECT count(*) FROM notifications WHERE user_id = :u"),
                {"u": user},
            ),
            c.scalar(
                text(
                    "SELECT count(*) FROM background_tasks WHERE idempotency_key "
                    "LIKE 'migration-test%'"
                )
            ),
        )


def test_an_unused_owner_type_with_the_code_gets_the_role(alembic, test_engine):
    alembic(BEFORE)
    old = _old_data(test_engine, owner_type_with_document=False)
    alembic("head")
    # The lookup's data went; the vehicle stays.
    assert _lookup_leftovers(test_engine, old["user"]) == (False, 0, 0)
    with test_engine.connect() as c:
        assert c.scalar(
            text("SELECT registration_number FROM vehicles WHERE id = :v"),
            {"v": old["vehicle"]},
        ) == ("KA 01 MT 0001")
        role, owner_id = c.execute(
            text("SELECT vehicle_role, id FROM document_types WHERE code = :c"),
            {"c": CODE},
        ).one()
    # The owner's empty type became the screenshot type (no second one).
    assert (role, owner_id) == (ROLE, old["owner_type"])
    assert _types(test_engine) == [(CODE, ROLE, False, 14)]

    # Down: the lookup's schema comes back (empty); the unused type goes.
    alembic(BEFORE)
    assert _lookup_leftovers(test_engine, old["user"]) == (True, 0, 0)
    assert _types(test_engine) == []
    with test_engine.connect() as c:
        assert c.scalar(
            text("SELECT challan_status FROM vehicles WHERE id = :v"),
            {"v": old["vehicle"]},
        ) == ("unknown")
    alembic("head")
    assert _types(test_engine) == [(CODE, ROLE, False, 14)]


def test_an_owner_type_with_documents_is_left_alone(alembic, test_engine):
    alembic(BEFORE)
    old = _old_data(test_engine, owner_type_with_document=True)
    alembic("head")
    # The owner's type keeps its files and gets no role; the screenshot
    # type is made with a distinct code.
    assert _types(test_engine) == [
        (CODE, None, True, 0),
        (f"{CODE}_2", ROLE, False, 14),
    ]
    with test_engine.connect() as c:
        assert (
            c.scalar(text("SELECT id FROM document_types WHERE code = :c"), {"c": CODE})
            == (old["owner_type"])
        )
        # The new notification kind is allowed.
        c.execute(
            text(
                "INSERT INTO notifications (user_id, kind, event_key, title, body) "
                "VALUES (:u, 'vehicle_reading_mismatch', 'migration-test:m', "
                "'Fake', 'Fake')"
            ),
            {"u": old["user"]},
        )
        c.commit()

    # Down to before Phase 5 and up again.
    alembic(BEFORE)
    assert _types(test_engine) == [(CODE, None, True, 0)]
    assert _lookup_leftovers(test_engine, old["user"]) == (True, 0, 0)
    alembic("head")
    assert _types(test_engine) == [
        (CODE, None, True, 0),
        (f"{CODE}_2", ROLE, False, 14),
    ]
