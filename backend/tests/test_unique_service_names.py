"""Owner decision: two services may not share a name (letter case and
surrounding spaces ignored); inactive services keep their name."""

import importlib.util
import re
from pathlib import Path

import pytest
from alembic.operations import Operations
from alembic.runtime.migration import MigrationContext
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError

from app.models import AuditLog, Service
from app.repositories import catalogue_repository
from app.schemas.catalogue import ServiceCreate, ServiceUpdate
from app.services import catalogue_service
from app.services.errors import ConflictError

API = "/api/v1"
MESSAGE = "A service with this name already exists."
RACE_CREATE_MESSAGE = "A service with this code or name already exists."
MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "d4e5f6a7b8c0_unique_service_names.py"
)


@pytest.fixture
def category(client):
    response = client.post(
        f"{API}/service-categories", json={"name": "Identity", "code": "identity"}
    )
    assert response.status_code == 201, response.text
    return response.json()


def _exactly(message: str) -> str:
    return f"^{re.escape(message)}$"


def _updated_audits(db_session) -> int:
    return db_session.scalar(
        select(func.count()).where(AuditLog.action == "service_updated")
    )


def _create(client, category, name, code):
    return client.post(
        f"{API}/services",
        json={
            "category_id": category["id"],
            "name": name,
            "code": code,
            "fee_type": "variable",
        },
    )


@pytest.fixture
def pan_new(client, category):
    response = _create(client, category, "PAN card: new application", "pan-new")
    assert response.status_code == 201, response.text
    return response.json()


def test_create_with_same_name_other_case_and_spaces_is_conflict(
    client, db_session, pan_new, category
):
    services = db_session.scalar(select(func.count()).select_from(Service))
    audits = db_session.scalar(
        select(func.count()).where(AuditLog.action == "service_created")
    )
    response = _create(client, category, "  pan card: NEW application ", "pan-new-2")
    assert response.status_code == 409
    assert response.json()["detail"] == MESSAGE
    assert db_session.scalar(select(func.count()).select_from(Service)) == services
    assert (
        db_session.scalar(
            select(func.count()).where(AuditLog.action == "service_created")
        )
        == audits
    )


def test_rename_to_another_services_name_is_conflict(
    client, db_session, pan_new, category
):
    other = _create(client, category, "PAN card: correction", "pan-fix").json()
    url = f"{API}/services/{other['id']}"
    audits = _updated_audits(db_session)
    response = client.patch(url, json={"name": "pan card: new application "})
    assert response.status_code == 409
    assert response.json()["detail"] == MESSAGE
    assert _updated_audits(db_session) == audits
    assert client.get(url).json()["name"] == "PAN card: correction"


def test_rename_to_own_name_in_other_case_is_allowed(client, pan_new):
    url = f"{API}/services/{pan_new['id']}"
    response = client.patch(url, json={"name": " Pan Card: New Application "})
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "Pan Card: New Application"


def test_inactive_service_keeps_its_name(client, pan_new, category):
    url = f"{API}/services/{pan_new['id']}"
    assert client.patch(url, json={"is_active": False}).status_code == 200
    response = _create(client, category, "PAN CARD: NEW APPLICATION", "pan-new-3")
    assert response.status_code == 409
    assert response.json()["detail"] == MESSAGE
    # The admin reactivates the old service instead.
    assert client.patch(url, json={"is_active": True}).json()["is_active"] is True


def test_index_turns_a_create_that_skipped_the_check_into_conflict(
    db_session, monkeypatch, admin_user, pan_new, category
):
    """Race path: a request that passed the pre-check still gets a 409."""
    monkeypatch.setattr(catalogue_repository, "name_taken", lambda *a, **k: False)
    data = ServiceCreate(
        category_id=category["id"],
        name="PAN Card: New Application",
        code="PAN-RACE",
        fee_type="variable",
    )
    services = db_session.scalar(select(func.count()).select_from(Service))
    with pytest.raises(ConflictError, match=_exactly(RACE_CREATE_MESSAGE)):
        catalogue_service.create_service(db_session, data, admin_user)
    assert db_session.scalar(select(func.count()).select_from(Service)) == services


def test_index_turns_a_rename_that_skipped_the_check_into_conflict(
    client, db_session, monkeypatch, admin_user, pan_new, category
):
    other = _create(client, category, "PAN card: correction", "pan-fix").json()
    monkeypatch.setattr(catalogue_repository, "name_taken", lambda *a, **k: False)
    audits = _updated_audits(db_session)
    with pytest.raises(ConflictError, match=_exactly(MESSAGE)):
        catalogue_service.update_service(
            db_session,
            other["id"],
            ServiceUpdate(name="pan card: new application"),
            admin_user,
        )
    assert _updated_audits(db_session) == audits
    assert db_session.get(Service, other["id"]).name == "PAN card: correction"


def test_other_integrity_errors_on_update_are_not_called_a_name_clash(
    db_session, admin_user, make_service
):
    """A racing fee change that breaks ck_services_fixed_fee_required is not
    reported as "A service with this name already exists." (review N-1)."""
    service = make_service()  # fixed, fee 100.00
    service.fee_type = "variable"
    db_session.flush()
    # Another admin switches it back to fixed behind this session's back; the
    # session still holds the stale "variable" copy, so clearing the fee
    # passes the Python check and only the database constraint catches it.
    db_session.execute(
        text("UPDATE services SET fee_type = 'fixed' WHERE id = :id"),
        {"id": service.id},
    )
    with pytest.raises(IntegrityError, match="ck_services_fixed_fee_required"):
        catalogue_service.update_service(
            db_session,
            service.id,
            ServiceUpdate(default_service_fee=None),
            admin_user,
        )


def test_direct_duplicate_insert_violates_the_index(make_service):
    make_service(name="Driving licence: renewal")
    with pytest.raises(IntegrityError, match="uq_services_name_lower"):
        make_service(name="DRIVING LICENCE: RENEWAL")


# ---------- migration ----------


def _migration():
    spec = importlib.util.spec_from_file_location("unique_service_names", MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _index_count(connection, name: str) -> int:
    return connection.scalar(
        text("SELECT count(*) FROM pg_indexes WHERE indexname = :n"), {"n": name}
    )


def test_migration_stops_with_a_readable_list_of_duplicates(db_session, make_service):
    migration = _migration()
    connection = db_session.connection()
    # Undo the upgrade inside this test's transaction (rolled back afterwards).
    with Operations.context(MigrationContext.configure(connection)):
        migration.downgrade()
    assert _index_count(connection, migration.INDEX_NAME) == 0
    a = make_service(name="Voter ID: new")
    b = make_service(name="voter id: NEW")
    make_service(name="Ration card: update")
    c = make_service(name="Birth certificate")
    d = make_service(name="BIRTH CERTIFICATE")

    with (
        pytest.raises(migration.DuplicateServiceNamesError) as error,
        Operations.context(MigrationContext.configure(connection)),
    ):
        migration.upgrade()
    message = str(error.value)
    assert "Rename all but one" in message
    for service in (a, b, c, d):
        assert f"id {service.id} code {service.code!r} name {service.name!r}" in message
    assert "Ration card" not in message
    assert _index_count(connection, migration.INDEX_NAME) == 0

    # Once the owner renames them, the upgrade succeeds.
    b.name = "Voter ID: correction"
    d.name = "Birth certificate: copy"
    db_session.flush()
    assert migration.find_duplicate_names(connection) == []
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()
    assert _index_count(connection, migration.INDEX_NAME) == 1
