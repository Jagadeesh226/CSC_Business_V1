"""Services that come in several types (client change, 25 Dec 2026): a tenant
verification is for an individual, a family, a group or a company. Every
customer here is FAKE."""

import json

import pytest
from sqlalchemy import select

from app.models import AuditLog, Job, JobFee, Receipt

API = "/api/v1"
NAME = "Police Form/Tenant Verification"
TYPES = [
    {"name": name, "note": note, "per_person": False, "options": []}
    for name, note in (
        ("Individual", "One person"),
        ("Family", None),
        ("Group of Individuals", "Co-workers or friends"),
        ("Company or Business", "Commercial spaces"),
    )
]


@pytest.fixture
def category(client):
    return client.post(
        f"{API}/service-categories", json={"name": "Police", "code": "police"}
    ).json()


@pytest.fixture
def add_service(client, category):
    def _add(**over):
        body = {
            "category_id": category["id"],
            "name": NAME,
            "code": "police_tenant",
            "default_service_fee": "150",
            "types": TYPES,
        }
        return client.post(f"{API}/services", json={**body, **over})

    return _add


@pytest.fixture
def tenant(add_service):
    response = add_service()
    assert response.status_code == 201, response.text
    return response.json()


@pytest.fixture
def new_job(client, make_customer):
    owner = make_customer(name="Fake Owner", phone="9000000001")

    def _new(service_id, who=None, **over):
        body = {"customer_id": owner.id, "service_id": service_id, "title": "Job"}
        return (who or client).post(f"{API}/jobs", json={**body, **over})

    return _new


# ---------- the catalogue ----------


def test_types_are_kept_in_their_order_and_everyone_reads_them(
    client, employee_client, tenant
):
    assert tenant["types"] == TYPES
    path = f"{API}/services/{tenant['id']}"
    assert employee_client.get(path).json()["types"] == TYPES
    listed = employee_client.get(f"{API}/services", params={"active": True}).json()
    assert [s["types"] for s in listed if s["id"] == tenant["id"]] == [TYPES]
    assert employee_client.patch(path, json={"types": []}).status_code == 403


def test_a_service_has_no_types_unless_given(add_service):
    created = add_service(name="PCC", code="pcc", types=[]).json()
    assert created["types"] == []


def test_an_admin_changes_the_whole_list(client, db_session, tenant):
    path = f"{API}/services/{tenant['id']}"
    other = client.patch(path, json={"description": "150 + department fee"}).json()
    assert other["types"] == TYPES  # left out: not touched
    changed = client.patch(path, json={"types": [{"name": " Family "}]})
    assert changed.status_code == 200, changed.text
    assert changed.json()["types"] == [
        {"name": "Family", "note": None, "per_person": False, "options": []}
    ]
    last = db_session.scalars(
        select(AuditLog)
        .where(AuditLog.action == "service_updated")
        .order_by(AuditLog.id.desc())
    ).first()
    assert json.loads(last.details) == {"fields": ["types"]}
    assert client.patch(path, json={"types": []}).json()["types"] == []


@pytest.mark.parametrize(
    "types",
    [
        None,
        [{"name": " "}],
        [{"name": "x" * 61}],
        [{"name": "Family", "note": "x" * 101}],
        [{"name": "Family"}, {"name": "family"}],
        [{"name": "Family", "price": 5}],
        [{"name": f"Type {n}"} for n in range(21)],
    ],
)
def test_odd_types_are_refused(client, tenant, types):
    response = client.patch(f"{API}/services/{tenant['id']}", json={"types": types})
    assert response.status_code == 422


def test_the_full_name_must_fit_on_a_job(client, add_service):
    long = "x" * 190
    refused = add_service(name=long, types=[{"name": "Ten chars."}])
    assert refused.status_code == 422
    assert "at most 200 characters" in refused.json()["detail"]
    fits = add_service(name=long, types=[{"name": "Nine char"}]).json()
    path = f"{API}/services/{fits['id']}"
    assert client.patch(path, json={"name": long + "y"}).status_code == 422
    longer = client.patch(path, json={"types": [{"name": "Ten chars."}]})
    assert longer.status_code == 422
    # Without types the name alone may use all of it.
    alone = client.patch(path, json={"name": "x" * 200, "types": []})
    assert alone.status_code == 200, alone.text


# ---------- jobs ----------


@pytest.mark.parametrize("chosen", [t["name"] for t in TYPES])
def test_the_job_is_called_by_its_type(client, db_session, tenant, new_job, chosen):
    response = new_job(tenant["id"], service_type=chosen)
    assert response.status_code == 201, response.text
    job = response.json()
    full = f"{NAME}/{chosen}"
    assert job["service"] == {
        "id": tenant["id"],
        "name": full,
        "code": "POLICE_TENANT",
    }
    stored = db_session.get(Job, job["id"])
    assert (stored.service_id, stored.service_type) == (tenant["id"], chosen)
    # The service fee and the receipt carry the same name.
    fee = db_session.scalars(select(JobFee).where(JobFee.job_id == job["id"])).one()
    assert (fee.description, str(fee.amount)) == (full, "150.00")
    paid = client.post(
        f"{API}/jobs/{job['id']}/payments",
        json={"amount": "150", "method": "cash"},
        headers={"Idempotency-Key": "service-types-test-1"},
    )
    assert paid.status_code == 201, paid.text
    receipt = db_session.scalars(select(Receipt)).one()
    assert receipt.snapshot["job"]["service_name"] == full


def test_a_type_must_be_chosen(employee_client, tenant, new_job):
    missing = new_job(tenant["id"], who=employee_client)
    assert missing.status_code == 422
    assert missing.json()["detail"] == (
        "Choose the type of service: Individual, Family, Group of Individuals, "
        "Company or Business."
    )
    for wrong in ("Couple", "family", f"{NAME}/Family"):
        refused = new_job(tenant["id"], who=employee_client, service_type=wrong)
        assert refused.status_code == 422, wrong
        assert f"no type called {wrong}." in refused.json()["detail"]
    assert new_job(tenant["id"], service_type=" ").status_code == 422


def test_other_services_take_no_type(add_service, new_job):
    plain = add_service(name="PCC", code="pcc", types=[]).json()
    job = new_job(plain["id"])
    assert job.status_code == 201
    assert job.json()["service"]["name"] == "PCC"
    refused = new_job(plain["id"], service_type="Family")
    assert refused.status_code == 422
    assert "has no types" in refused.json()["detail"]


def test_later_changes_leave_existing_jobs_alone(client, tenant, new_job):
    job = new_job(tenant["id"], service_type="Family").json()
    path = f"{API}/services/{tenant['id']}"
    client.patch(path, json={"name": "Tenant form", "types": [{"name": "Couple"}]})
    kept = client.get(f"{API}/jobs/{job['id']}").json()
    assert kept["service"]["name"] == f"{NAME}/Family"
    fresh = new_job(tenant["id"], service_type="Couple").json()
    assert fresh["service"]["name"] == "Tenant form/Couple"


def test_the_types_share_the_service_in_lists_and_counts(client, tenant, new_job):
    jobs = [
        new_job(tenant["id"], service_type=t["name"]).json()["id"] for t in TYPES[:2]
    ]
    listed = client.get(f"{API}/jobs", params={"service_id": tenant["id"]}).json()
    assert sorted(j["id"] for j in listed["items"]) == sorted(jobs)
    popular = client.get(f"{API}/services/{tenant['id']}").json()
    assert popular["recent_job_count"] == 2
