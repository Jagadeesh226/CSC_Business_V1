"""Migration f2a3b4c5d6ea: a policy's and a PUC's type keep one box for the
one date. Runs Alembic on the test database, then leaves it at head."""

import json

import pytest
from sqlalchemy import Engine, text
from test_migration_performance import alembic  # noqa: F401

BEFORE = "e1f2a3b4c5e9"
AFTER = "f2a3b4c5d6ea"


@pytest.fixture
def at_before(alembic, test_engine: Engine):  # noqa: F811
    alembic(BEFORE, down=True)
    yield alembic
    with test_engine.begin() as c:
        c.execute(text("DELETE FROM document_types WHERE code LIKE 'MIG32%'"))
    alembic("heads")


def fields(*keys):
    return json.dumps(
        [{"key": k, "label": k.upper(), "sensitive": False} for k in keys]
    )


def test_the_second_box_goes_and_nothing_else(at_before, test_engine):
    rows = {
        "MIG32_POLICY": (
            "insurance",
            ["policy_number", "valid_until", "registration_number"]
            + ["insurance_valid_until"],
            ["policy_number", "registration_number", "insurance_valid_until"],
        ),
        "MIG32_PUC": (
            "puc",
            ["valid_until", "registration_number", "pucc_valid_until"],
            ["registration_number", "pucc_valid_until"],
        ),
        # Only one of the two: it is the box for the date.
        "MIG32_ONE": (
            "insurance",
            ["registration_number", "valid_until"],
            ["registration_number", "valid_until"],
        ),
        # No vehicle paper, or an RC: left alone.
        "MIG32_LICENCE": (
            None,
            ["valid_until", "insurance_valid_until"],
            ["valid_until", "insurance_valid_until"],
        ),
        "MIG32_EMPTY": (None, [], []),
    }
    with test_engine.begin() as c:
        for code, (role, keys, _) in rows.items():
            c.execute(
                text(
                    "INSERT INTO document_types (code, name, sensitivity, "
                    "ocr_fields, vehicle_role, needs_verification, is_active, "
                    "sort_order) VALUES (:c, :c, 'normal', CAST(:f AS JSONB), :r, "
                    "true, true, 0)"
                ),
                {"c": code, "f": fields(*keys), "r": role},
            )
    at_before(AFTER)
    with test_engine.begin() as c:
        for code, (_, _, expected) in rows.items():
            found = c.scalar(
                text("SELECT ocr_fields FROM document_types WHERE code = :c"),
                {"c": code},
            )
            assert [f["key"] for f in found] == expected, code
            assert all(f["label"] == f["key"].upper() for f in found)
