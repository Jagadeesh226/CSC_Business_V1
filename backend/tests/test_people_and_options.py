"""Tenant verification is charged for each person, and one for a company says
what it is for (client change, 27 Dec 2026). Every customer here is FAKE."""

import io
import json

import pytest
from pypdf import PdfReader
from sqlalchemy import select, text

from app.models import AuditLog, Job, JobFee, Receipt, Service

API = "/api/v1"
NAME = "Police Form/Tenant Verification"
USES = ["Commercial Use", "Resident/Staff Accommodation", "Rotating Staff/Guesthouse"]
TYPES = [
    {"name": "Individual"},
    {"name": "Family", "per_person": True},
    {"name": "Company or Business", "per_person": True, "options": USES},
]


@pytest.fixture
def add_service(client):
    category = client.post(
        f"{API}/service-categories", json={"name": "Police", "code": "police"}
    ).json()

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


def fees_of(db, job_id):
    rows = db.scalars(select(JobFee).where(JobFee.job_id == job_id)).all()
    return [(f.description, str(f.amount)) for f in rows]


# ---------- the catalogue ----------


def test_a_type_keeps_its_fee_rule_and_choices(client, tenant):
    kept = client.get(f"{API}/services/{tenant['id']}").json()["types"]
    assert [(t["per_person"], t["options"]) for t in kept] == [
        (False, []),
        (True, []),
        (True, USES),
    ]


@pytest.mark.parametrize(
    "extra",
    [
        {"options": [" "]},
        {"options": ["x" * 61]},
        {"options": ["Shop", "shop"]},
        {"options": [f"Use {n}" for n in range(21)]},
        {"options": None},
        {"per_person": None},
    ],
)
def test_odd_choices_are_refused(client, tenant, extra):
    types = [{"name": "Company", **extra}]
    response = client.patch(f"{API}/services/{tenant['id']}", json={"types": types})
    assert response.status_code == 422


def test_the_name_with_the_longest_choice_must_fit_on_a_job(add_service):
    long = "x" * 190
    fits = [{"name": "Shop", "options": ["Big", "Tiny"]}]  # 190 + 1 + 4 + 1 + 4
    assert add_service(name=long, types=fits).status_code == 201
    over = [{"name": "Shop", "options": ["Big", "Small"]}]
    refused = add_service(name=long + "y", code="other", types=over)
    assert refused.status_code == 422
    assert "at most 200 characters" in refused.json()["detail"]


# ---------- the number of people and the fee ----------


@pytest.mark.parametrize(
    ("people", "line", "amount"),
    [
        (1, f"{NAME}/Family (1 person)", "150.00"),
        (2, f"{NAME}/Family (2 people x 150)", "300.00"),
        (7, f"{NAME}/Family (7 people x 150)", "1050.00"),
        (500, f"{NAME}/Family (500 people x 150)", "75000.00"),
    ],
)
def test_the_fee_is_for_each_person(
    employee_client, db_session, tenant, new_job, people, line, amount
):
    response = new_job(
        tenant["id"], who=employee_client, service_type="Family", people_count=people
    )
    assert response.status_code == 201, response.text
    job = response.json()
    assert job["people_count"] == people
    # The number is in the fee line, not in what the service is called.
    assert job["service"]["name"] == f"{NAME}/Family"
    assert fees_of(db_session, job["id"]) == [(line, amount)]
    assert job["payment_summary"]["fees_total"] == amount
    listed = employee_client.get(f"{API}/jobs").json()["items"]
    assert [j["people_count"] for j in listed] == [people]


def test_the_receipt_says_how_many_people(client, db_session, tenant, new_job):
    job = new_job(tenant["id"], service_type="Family", people_count=3).json()
    paid = client.post(
        f"{API}/jobs/{job['id']}/payments",
        json={"amount": "450", "method": "cash"},
        headers={"Idempotency-Key": "people-count-test-1"},
    )
    assert paid.status_code == 201, paid.text
    receipt = db_session.scalars(select(Receipt)).one()
    assert "(3 people x 150)" in json.dumps(receipt.snapshot["fees"])
    pdf = client.post(f"{API}/receipts/{receipt.id}/print")
    assert pdf.status_code == 200
    pages = PdfReader(io.BytesIO(pdf.content)).pages
    words = " ".join(" ".join(p.extract_text() for p in pages).split())
    assert "(3 people x 150)" in words


def test_paise_and_a_fee_decided_per_job(db_session, add_service, new_job):
    odd = add_service(name="Odd", code="odd", default_service_fee="99.50").json()
    job = new_job(odd["id"], service_type="Family", people_count=3).json()
    assert fees_of(db_session, job["id"]) == [
        ("Odd/Family (3 people x 99.50)", "298.50")
    ]
    varies = add_service(
        name="Varies", code="varies", fee_type="variable", default_service_fee=None
    ).json()
    job = new_job(varies["id"], service_type="Family", people_count=3).json()
    assert job["people_count"] == 3
    assert fees_of(db_session, job["id"]) == []
    free = add_service(name="Free", code="free", default_service_fee="0").json()
    job = new_job(free["id"], service_type="Family", people_count=3).json()
    assert fees_of(db_session, job["id"]) == []


def test_how_many_must_be_said(employee_client, db_session, tenant, new_job):
    missing = new_job(tenant["id"], who=employee_client, service_type="Family")
    assert missing.status_code == 422
    assert missing.json()["detail"] == "Enter how many people this is for."
    for odd in (0, -1, 501, 1.5, "many"):
        refused = new_job(tenant["id"], service_type="Family", people_count=odd)
        assert refused.status_code == 422, odd
    assert db_session.scalars(select(Job)).all() == []


def test_one_person_and_other_services_take_no_number(
    db_session, tenant, add_service, new_job
):
    job = new_job(tenant["id"], service_type="Individual").json()
    assert job["people_count"] is None
    assert fees_of(db_session, job["id"]) == [(f"{NAME}/Individual", "150.00")]
    refused = new_job(tenant["id"], service_type="Individual", people_count=2)
    assert refused.status_code == 422
    assert "not used for this service" in refused.json()["detail"]
    plain = add_service(name="PCC", code="pcc", types=[]).json()
    assert new_job(plain["id"], people_count=2).status_code == 422
    assert new_job(plain["id"]).json()["people_count"] is None


def test_a_fee_too_large_to_hold_is_refused_before_the_job(
    db_session, add_service, new_job
):
    dear = add_service(
        name="Dear", code="dear", default_service_fee="9999999999.99"
    ).json()
    assert new_job(dear["id"], service_type="Family", people_count=1).status_code == 201
    refused = new_job(dear["id"], service_type="Family", people_count=2)
    assert refused.status_code == 422
    assert "too large" in refused.json()["detail"]
    assert len(db_session.scalars(select(Job)).all()) == 1


# ---------- the choice inside a type ----------


@pytest.mark.parametrize("use", USES)
def test_a_company_says_what_it_is_for(client, db_session, tenant, new_job, use):
    response = new_job(
        tenant["id"],
        service_type="Company or Business",
        service_option=use,
        people_count=4,
    )
    assert response.status_code == 201, response.text
    job = response.json()
    full = f"{NAME}/Company or Business/{use}"
    assert job["service"]["name"] == full
    stored = db_session.get(Job, job["id"])
    assert (stored.service_type, stored.service_option, stored.people_count) == (
        "Company or Business",
        use,
        4,
    )
    assert fees_of(db_session, job["id"]) == [(f"{full} (4 people x 150)", "600.00")]


def test_the_choice_must_be_one_of_them(tenant, new_job):
    company = {"service_type": "Company or Business", "people_count": 2}
    missing = new_job(tenant["id"], **company)
    assert missing.status_code == 422
    assert missing.json()["detail"] == (
        "Choose what Company or Business is for: Commercial Use, "
        "Resident/Staff Accommodation, Rotating Staff/Guesthouse."
    )
    wrong = new_job(tenant["id"], **company, service_option="Shop")
    assert wrong.status_code == 422
    assert "has no choice called Shop." in wrong.json()["detail"]
    family = new_job(
        tenant["id"], service_type="Family", people_count=2, service_option=USES[0]
    )
    assert family.status_code == 422
    assert "no second choice" in family.json()["detail"]


# ---------- older data ----------


def test_types_saved_before_this_still_work(client, db_session, tenant, new_job):
    service = db_session.get(Service, tenant["id"])
    service.types = [{"name": "Family", "note": None}]
    db_session.commit()
    read = client.get(f"{API}/services/{tenant['id']}").json()
    assert read["types"] == [
        {"name": "Family", "note": None, "per_person": False, "options": []}
    ]
    job = new_job(tenant["id"], service_type="Family").json()
    assert fees_of(db_session, job["id"]) == [(f"{NAME}/Family", "150.00")]


def test_later_changes_leave_the_job_alone(client, db_session, tenant, new_job):
    job = new_job(tenant["id"], service_type="Family", people_count=2).json()
    client.patch(
        f"{API}/services/{tenant['id']}",
        json={"default_service_fee": "200", "types": [{"name": "Family"}]},
    )
    kept = client.get(f"{API}/jobs/{job['id']}").json()
    assert (kept["people_count"], kept["payment_summary"]["fees_total"]) == (
        2,
        "300.00",
    )


def test_the_database_refuses_an_impossible_number(db_session, tenant, new_job):
    job = new_job(tenant["id"], service_type="Family", people_count=2).json()
    with pytest.raises(Exception, match="ck_jobs_people_count"):
        db_session.execute(
            text("UPDATE jobs SET people_count = 0 WHERE id = :id"), {"id": job["id"]}
        )
    db_session.rollback()


def test_the_added_fee_is_in_the_audit_log(client, db_session, tenant, new_job):
    job = new_job(tenant["id"], service_type="Family", people_count=2).json()
    entry = db_session.scalars(
        select(AuditLog).where(
            AuditLog.action == "fee_added", AuditLog.entity_id == job["id"]
        )
    ).one()
    assert json.loads(entry.details)["amount"] == "300.00"
