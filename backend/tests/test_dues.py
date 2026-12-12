"""Customer dues (GET /dues), balance_due on customers, and the billing
report (GET /reports/billing). Fake customers only."""

import itertools
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.models import AuditLog, Job
from app.repositories.readiness_repository import business_today

API = "/api/v1"
_keys = itertools.count(1)


@pytest.fixture
def service(make_service):
    return make_service(name="Income Certificate")  # fixed fee 100.00


@pytest.fixture
def new_job(client, make_customer, service):
    """A job whose only fee is ``fee``; created by ``who`` (an employee who
    opens a job is assigned to it)."""

    def _make(fee="100.00", customer=None, who=None, title="Job"):
        customer = customer or make_customer()
        response = (who or client).post(
            f"{API}/jobs",
            json={"customer_id": customer.id, "service_id": service.id, "title": title},
        )
        assert response.status_code == 201, response.text
        job = response.json()
        if fee != "100.00":
            fees = client.get(f"{API}/jobs/{job['id']}/fees").json()["items"]
            response = client.patch(
                f"{API}/jobs/{job['id']}/fees/{fees[0]['id']}", json={"amount": fee}
            )
            assert response.status_code == 200, response.text
        return job

    return _make


def pay(who, job_id, amount):
    response = who.post(
        f"{API}/jobs/{job_id}/payments",
        json={"amount": amount, "method": "cash"},
        headers={"Idempotency-Key": f"dues-{next(_keys):06d}"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def set_fee(client, job_id, amount):
    fee = client.get(f"{API}/jobs/{job_id}/fees").json()["items"][0]
    response = client.patch(
        f"{API}/jobs/{job_id}/fees/{fee['id']}", json={"amount": amount}
    )
    assert response.status_code == 200, response.text


def dues(who, **params):
    response = who.get(f"{API}/dues", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def balance_due(who, customer_id):
    response = who.get(f"{API}/customers/{customer_id}")
    assert response.status_code == 200, response.text
    return response.json()["balance_due"]


def listed_balance(who, customer):
    response = who.get(f"{API}/customers", params={"search": customer.name})
    assert response.status_code == 200, response.text
    return {c["id"]: c["balance_due"] for c in response.json()["items"]}[customer.id]


def summary(client, job_id):
    return client.get(f"{API}/jobs/{job_id}").json()["payment_summary"]


# ---------- dues ----------


def test_the_owners_example(client, make_customer, new_job):
    """Service costs 450, customer pays 200 today: 250 still owed."""
    customer = make_customer("Lakshmi Testcase", phone="9811122233")
    job = new_job("450.00", customer=customer)
    pay(client, job["id"], "200.00")

    body = dues(client)
    assert (body["total"], body["customer_count"], body["total_due"]) == (
        1,
        1,
        "250.00",
    )
    [item] = body["items"]
    assert item["id"] == customer.id
    assert item["name"] == "Lakshmi Testcase"
    assert (
        item["phone_masked"]
        == client.get(f"{API}/customers").json()["items"][0]["phone_masked"]
    )
    # Owner decision (12 Dec 2026): nothing masked; the field keeps its name.
    assert item["phone_masked"] == "9811122233"
    assert (item["total_due"], item["job_count"]) == ("250.00", 1)
    [due] = item["jobs"]
    assert due["id"] == job["id"]
    assert due["job_number"] == job["job_number"]
    assert due["title"] == "Job"
    assert due["service_name"] == "Income Certificate"
    assert due["status"] == "pending"
    assert due["created_at"]
    assert (due["fees_total"], due["paid"], due["balance"]) == (
        "450.00",
        "200.00",
        "250.00",
    )
    assert balance_due(client, customer.id) == "250.00"
    assert listed_balance(client, customer) == "250.00"


def test_partial_and_multiple_payments(client, make_customer, new_job):
    customer = make_customer()
    first = new_job("450.00", customer=customer)
    second = new_job("100.00", customer=customer)
    pay(client, first["id"], "100.00")
    pay(client, first["id"], "150.00")

    [item] = dues(client)["items"]
    assert (item["total_due"], item["job_count"]) == ("300.00", 2)
    # Oldest job first.
    assert [(j["id"], j["paid"], j["balance"]) for j in item["jobs"]] == [
        (first["id"], "250.00", "200.00"),
        (second["id"], "0.00", "100.00"),
    ]
    pay(client, first["id"], "200.00")  # first job now settled
    [item] = dues(client)["items"]
    assert (item["total_due"], [j["id"] for j in item["jobs"]]) == (
        "100.00",
        [second["id"]],
    )
    assert balance_due(client, customer.id) == "100.00"


def test_a_voided_payment_is_not_counted(client, make_customer, new_job):
    customer = make_customer()
    job = new_job("450.00", customer=customer)
    pay(client, job["id"], "200.00")
    mistake = pay(client, job["id"], "250.00")
    assert dues(client)["items"] == []
    assert balance_due(client, customer.id) == "0.00"

    response = client.post(
        f"{API}/payments/{mistake['id']}/void", json={"reason": "Wrong job"}
    )
    assert response.status_code == 200, response.text
    [item] = dues(client)["items"]
    assert item["total_due"] == "250.00"
    assert item["jobs"][0]["paid"] == "200.00"
    assert balance_due(client, customer.id) == "250.00"


def test_cancelled_left_out_completed_included(
    client, make_customer, new_job, db_session
):
    customer = make_customer()
    completed = new_job("300.00", customer=customer)
    cancelled = new_job("500.00", customer=customer)
    db_session.get(Job, completed["id"]).status = "completed"
    db_session.flush()
    response = client.post(
        f"{API}/jobs/{cancelled['id']}/cancel", json={"reason": "Customer left"}
    )
    assert response.status_code == 200, response.text

    [item] = dues(client)["items"]
    assert (item["total_due"], item["job_count"]) == ("300.00", 1)
    assert item["jobs"][0]["id"] == completed["id"]
    assert item["jobs"][0]["status"] == "completed"
    assert balance_due(client, customer.id) == "300.00"
    assert listed_balance(client, customer) == "300.00"


def test_overpaid_and_settled_jobs_are_not_dues(client, make_customer, new_job):
    overpaid_customer, settled_customer = make_customer(), make_customer()
    overpaid = new_job("100.00", customer=overpaid_customer)
    pay(client, overpaid["id"], "100.00")
    set_fee(client, overpaid["id"], "60.00")
    settled = new_job("100.00", customer=settled_customer)
    pay(client, settled["id"], "100.00")
    owing = new_job("100.00", customer=overpaid_customer)

    assert summary(client, overpaid["id"])["state"] == "overpaid"
    [item] = dues(client)["items"]
    # The overpaid job does not lower what the other job owes.
    assert (item["id"], item["total_due"]) == (overpaid_customer.id, "100.00")
    assert [j["id"] for j in item["jobs"]] == [owing["id"]]
    assert balance_due(client, overpaid_customer.id) == "100.00"
    assert balance_due(client, settled_customer.id) == "0.00"


def test_a_job_with_no_fees_is_not_a_due(client, make_customer, new_job):
    customer = make_customer()
    job = new_job("100.00", customer=customer)
    fee = client.get(f"{API}/jobs/{job['id']}/fees").json()["items"][0]
    response = client.delete(
        f"{API}/jobs/{job['id']}/fees/{fee['id']}", params={"reason": "Waived"}
    )
    assert response.status_code in (200, 204), response.text
    assert summary(client, job["id"])["state"] == "no_fees"
    assert dues(client)["items"] == []
    assert balance_due(client, customer.id) == "0.00"


def test_employees_see_only_dues_on_their_jobs(
    client, make_customer, new_job, make_user, make_client
):
    employee = make_user("employee")
    desk = make_client(employee)
    shared = make_customer("Shared Customer")
    other = make_customer("Other Customer")
    mine = new_job("200.00", customer=shared, who=desk)
    new_job("300.00", customer=shared)  # someone else's job
    new_job("400.00", customer=other)

    body = dues(desk)
    assert (body["total"], body["customer_count"], body["total_due"]) == (
        1,
        1,
        "200.00",
    )
    [item] = body["items"]
    assert (item["id"], item["total_due"], item["job_count"]) == (
        shared.id,
        "200.00",
        1,
    )
    assert [j["id"] for j in item["jobs"]] == [mine["id"]]
    assert dues(desk, customer_id=other.id)["items"] == []

    # The customer views agree with what each person may see.
    assert balance_due(desk, shared.id) == "200.00"
    assert balance_due(client, shared.id) == "500.00"
    assert balance_due(desk, other.id) == "0.00"
    assert listed_balance(desk, shared) == "200.00"
    assert listed_balance(client, shared) == "500.00"
    assert listed_balance(desk, other) == "0.00"
    assert dues(client)["total_due"] == "900.00"


def test_an_unassigned_employee_loses_the_dues(
    client, make_customer, new_job, make_user, make_client
):
    employee = make_user("employee")
    desk = make_client(employee)
    job = new_job("200.00", customer=make_customer(), who=desk)
    assert dues(desk)["customer_count"] == 1
    response = client.delete(f"{API}/jobs/{job['id']}/assignments/{employee.id}")
    assert response.status_code in (200, 204), response.text
    assert dues(desk)["customer_count"] == 0


def test_order_paging_and_totals(client, make_customer, new_job):
    small = make_customer("Zara Small")
    big = make_customer("Mohan Big")
    tie_b = make_customer("Banu Tie")
    tie_a = make_customer("Arjun Tie")
    new_job("50.00", customer=small)
    new_job("700.00", customer=big)
    new_job("200.00", customer=tie_b)
    new_job("120.00", customer=tie_a)
    new_job("80.00", customer=tie_a)

    first = dues(client, page_size=2)
    assert [c["id"] for c in first["items"]] == [big.id, tie_a.id]
    assert (first["total"], first["total_pages"], first["page"]) == (4, 2, 1)
    assert (first["customer_count"], first["total_due"]) == (4, "1150.00")
    second = dues(client, page_size=2, page=2)
    assert [c["id"] for c in second["items"]] == [tie_b.id, small.id]
    assert (second["customer_count"], second["total_due"]) == (4, "1150.00")
    assert dues(client, page=3, page_size=2)["items"] == []
    for bad in ({"page": 0}, {"page_size": 101}, {"customer_id": 0}):
        assert client.get(f"{API}/dues", params=bad).status_code == 422


def test_search_and_customer_filters(client, make_customer, new_job):
    ravi = make_customer("Ravi Testname", phone="9876500001")
    ravina = make_customer("Ravina Example", phone="9123400002")
    other = make_customer("Sunil Other", phone="9555500003")
    for customer, fee in ((ravi, "100.00"), (ravina, "200.00"), (other, "300.00")):
        new_job(fee, customer=customer)

    def found(**params):
        body = dues(client, **params)
        return (
            [c["id"] for c in body["items"]],
            body["customer_count"],
            body["total_due"],
        )

    assert found(search="ravi") == ([ravina.id, ravi.id], 2, "300.00")
    assert found(search="+91 98765 00001") == ([ravi.id], 1, "100.00")
    assert found(search="5500") == ([other.id], 1, "300.00")
    assert found(search="12") == ([], 0, "0.00")  # under 4 digits: nothing
    assert found(customer_id=ravina.id) == ([ravina.id], 1, "200.00")
    assert found(customer_id=ravina.id, search="Sunil") == ([], 0, "0.00")
    # The customer list finds the same people for the same search.
    listed = client.get(f"{API}/customers", params={"search": "ravi"}).json()
    assert {c["id"] for c in listed["items"]} == {ravi.id, ravina.id}


def test_dues_match_the_job_page(client, make_customer, new_job):
    customer = make_customer()
    jobs = [
        new_job("450.00", customer=customer),
        new_job("125.50", customer=customer),
        new_job("100.00", customer=customer),
    ]
    pay(client, jobs[0]["id"], "200.00")
    pay(client, jobs[1]["id"], "0.50")
    [item] = dues(client)["items"]
    for due in item["jobs"]:
        money = summary(client, due["id"])
        assert (due["fees_total"], due["paid"], due["balance"]) == (
            money["fees_total"],
            money["paid"],
            money["balance"],
        )
        assert money["state"] in {"unpaid", "partial"}
    assert item["total_due"] == "475.00"


def test_dues_need_sign_in(anon_client):
    assert anon_client.get(f"{API}/dues").status_code == 401


def test_dues_reads_are_not_audited(client, make_customer, new_job, db_session):
    new_job("100.00", customer=make_customer())
    before = db_session.scalar(select(func.count()).select_from(AuditLog))
    dues(client)
    assert db_session.scalar(select(func.count()).select_from(AuditLog)) == before


# ---------- billing report ----------


def billing(who, **params):
    response = who.get(f"{API}/reports/billing", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def assert_billing_adds_up(body):
    """The owner reads billed = received + pending - overpaid, for the
    period and for every day."""
    for figures in (body, *body["by_day"]):
        billed, received, pending, overpaid = (
            Decimal(figures[k]) for k in ("billed", "received", "pending", "overpaid")
        )
        assert billed == received + pending - overpaid, figures
        assert pending >= 0 and overpaid >= 0, figures


def test_billing_today(client, make_customer, new_job, db_session):
    a = new_job("450.00")
    pay(client, a["id"], "200.00")
    b = new_job("300.00")
    pay(client, b["id"], "300.00")
    c = new_job("100.00")
    pay(client, c["id"], "100.00")
    set_fee(client, c["id"], "60.00")  # overpaid by 40
    d = new_job("250.00")
    voided = pay(client, d["id"], "250.00")
    client.post(f"{API}/payments/{voided['id']}/void", json={"reason": "Bounced"})
    cancelled = new_job("999.00")
    pay(client, cancelled["id"], "10.00")
    client.post(f"{API}/jobs/{cancelled['id']}/cancel", json={"reason": "Left"})
    completed = new_job("100.00")
    db_session.get(Job, completed["id"]).status = "completed"
    db_session.flush()

    body = billing(client)
    today = business_today(db_session).isoformat()
    assert (body["date_from"], body["date_to"]) == (today, today)
    # billed 450+300+60+250+100; received 200+300+100; pending 250+0+0+250+100
    assert (body["billed"], body["received"], body["pending"]) == (
        "1160.00",
        "600.00",
        "600.00",
    )
    assert (body["job_count"], body["jobs_with_balance"]) == (5, 3)
    assert body["by_day"] == [
        {
            "date": today,
            "billed": "1160.00",
            "received": "600.00",
            "pending": "600.00",
            "overpaid": "40.00",
            "job_count": 5,
        }
    ]
    assert body["overpaid"] == "40.00"
    assert_billing_adds_up(body)
    assert "Billed = received + pending \u2212 overpaid." in body["note"]
    assert "Later fee changes, payments or cancellations" in body["note"]
    assert "_" not in body["note"]


def test_billing_counts_overpaid_jobs_without_negative_pending(client, new_job):
    job = new_job("100.00")
    pay(client, job["id"], "100.00")
    set_fee(client, job["id"], "30.00")
    body = billing(client)
    assert (body["billed"], body["received"], body["pending"], body["overpaid"]) == (
        "30.00",
        "100.00",
        "0.00",
        "70.00",
    )
    assert body["jobs_with_balance"] == 0
    assert_billing_adds_up(body)


def test_billing_follows_job_creation_day_in_india(client, new_job, db_session):
    late, early = new_job("100.00"), new_job("200.00")
    # 18:29 UTC = 23:59 India (1 March); 18:30 UTC = 00:00 India (2 March).
    db_session.get(Job, late["id"]).created_at = datetime(
        2026, 3, 1, 18, 29, tzinfo=UTC
    )
    db_session.get(Job, early["id"]).created_at = datetime(
        2026, 3, 1, 18, 30, tzinfo=UTC
    )
    db_session.flush()
    # Paid today, long after the jobs were opened: still billed on their days.
    pay(client, late["id"], "40.00")

    first = billing(client, date_from="2026-03-01", date_to="2026-03-01")
    second = billing(client, date_from="2026-03-02", date_to="2026-03-02")
    both = billing(client, date_from="2026-03-01", date_to="2026-03-02")
    assert (first["billed"], first["received"], first["pending"]) == (
        "100.00",
        "40.00",
        "60.00",
    )
    assert (second["billed"], second["received"]) == ("200.00", "0.00")
    assert [(d["date"], d["billed"], d["received"]) for d in both["by_day"]] == [
        ("2026-03-01", "100.00", "40.00"),
        ("2026-03-02", "200.00", "0.00"),
    ]
    assert (both["job_count"], both["jobs_with_balance"]) == (2, 2)
    # Today's report has neither job, though the payment was made today.
    today = billing(client)
    assert (today["job_count"], today["received"], today["by_day"]) == (0, "0.00", [])


def test_billing_period_rules(client):
    def status(**params):
        return client.get(f"{API}/reports/billing", params=params).status_code

    assert status(date_from="2026-03-02", date_to="2026-03-01") == 422
    assert status(date_from="2025-01-01", date_to="2026-03-01") == 422
    assert status(date_from="1999-12-31", date_to="2000-01-02") == 422
    assert status(date_from="not-a-date") == 422
    assert status(date_from="2025-03-02", date_to="2026-03-01") == 200


def test_billing_is_admin_only(employee_client, anon_client):
    assert employee_client.get(f"{API}/reports/billing").status_code == 403
    assert anon_client.get(f"{API}/reports/billing").status_code == 401


def test_new_customer_fields_in_the_contract():
    from app.main import app

    schemas = app.openapi()["components"]["schemas"]
    assert "balance_due" in schemas["CustomerRead"]["properties"]
    assert "balance_due" in schemas["CustomerSummary"]["properties"]
    assert {"note", "overpaid"} <= set(schemas["BillingReport"]["required"])
    assert "overpaid" in schemas["BillingDay"]["required"]


def test_billing_adds_up_on_normal_and_overpaid_days(client, new_job, db_session):
    normal = [new_job("450.00"), new_job("300.00"), new_job("100.00")]
    pay(client, normal[0]["id"], "200.00")
    pay(client, normal[1]["id"], "300.00")
    over = [new_job("100.00"), new_job("250.00")]
    pay(client, over[0]["id"], "100.00")
    set_fee(client, over[0]["id"], "60.00")  # 40 above the fees
    pay(client, over[1]["id"], "100.00")
    for job, when in [
        *((j, datetime(2026, 3, 1, 6, 0, tzinfo=UTC)) for j in normal),
        *((j, datetime(2026, 3, 2, 6, 0, tzinfo=UTC)) for j in over),
    ]:
        db_session.get(Job, job["id"]).created_at = when
    db_session.flush()

    body = billing(client, date_from="2026-03-01", date_to="2026-03-02")
    assert [
        (d["date"], d["billed"], d["received"], d["pending"], d["overpaid"])
        for d in body["by_day"]
    ] == [
        ("2026-03-01", "850.00", "500.00", "350.00", "0.00"),
        ("2026-03-02", "310.00", "200.00", "150.00", "40.00"),
    ]
    assert (body["billed"], body["received"], body["pending"], body["overpaid"]) == (
        "1160.00",
        "700.00",
        "500.00",
        "40.00",
    )
    assert_billing_adds_up(body)
    empty = billing(client, date_from="2026-03-03", date_to="2026-03-03")
    assert (empty["billed"], empty["overpaid"]) == ("0.00", "0.00")
    assert_billing_adds_up(empty)


def test_billing_writes_no_audit_row(client, new_job, db_session):
    new_job("100.00")
    before = db_session.scalar(select(func.count()).select_from(AuditLog))
    billing(client)
    assert db_session.scalar(select(func.count()).select_from(AuditLog)) == before


# ---------- more access paths (review S-3) ----------


@pytest.fixture
def shared_customer(make_customer, new_job, make_user, make_client):
    """A customer owing 200 on an employee's job and 300 on someone else's."""
    employee = make_user("employee")
    desk = make_client(employee)
    customer = make_customer("Dup Person", phone="9811100000")
    new_job("200.00", customer=customer, who=desk)
    new_job("300.00", customer=customer)
    return customer, desk


def test_employee_duplicate_check_shows_only_their_dues(client, shared_customer):
    customer, desk = shared_customer
    body = {"name": "Another Person", "phone": "9811100000"}

    refused = desk.post(f"{API}/customers", json=body)
    assert refused.status_code == 409, refused.text
    [dup] = refused.json()["possible_duplicates"]
    assert (dup["id"], dup["balance_due"]) == (customer.id, "200.00")

    admin_refused = client.post(f"{API}/customers", json=body)
    assert admin_refused.json()["possible_duplicates"][0]["balance_due"] == "500.00"

    created = desk.post(f"{API}/customers", json={**body, "allow_duplicate": True})
    assert created.status_code == 201, created.text
    [dup] = created.json()["possible_duplicates"]
    assert (dup["id"], dup["balance_due"]) == (customer.id, "200.00")
    assert created.json()["customer"]["balance_due"] == "0.00"


def test_employee_patch_response_shows_only_their_dues(client, shared_customer):
    customer, desk = shared_customer
    response = desk.patch(
        f"{API}/customers/{customer.id}", json={"notes": "Prefers mornings"}
    )
    assert response.status_code == 200, response.text
    assert response.json()["balance_due"] == "200.00"
    response = client.patch(f"{API}/customers/{customer.id}", json={"notes": "Ok"})
    assert response.json()["balance_due"] == "500.00"


def test_dues_search_by_a_hidden_vehicle_does_not_leak(
    client, make_customer, new_job, make_user, make_client, db_session
):
    employee = make_user("employee")
    desk = make_client(employee)
    owner = make_customer("Hidden Owner")
    # The employee's job for this customer is completed: the due stays
    # theirs, but the customer's vehicle is not visible to them.
    job = new_job("200.00", customer=owner, who=desk)
    db_session.get(Job, job["id"]).status = "completed"
    db_session.flush()
    response = client.post(
        f"{API}/vehicles",
        json={
            "customer_id": owner.id,
            "registration_number": "GA 07 HD 4321",
            "category": "private_four_wheeler",
        },
    )
    assert response.status_code == 201, response.text
    assert desk.get(f"{API}/vehicles/{response.json()['id']}").status_code == 404

    assert [c["id"] for c in dues(client, search="GA07HD4321")["items"]] == [owner.id]
    hidden = dues(desk, search="GA07HD4321")
    assert (hidden["items"], hidden["customer_count"], hidden["total_due"]) == (
        [],
        0,
        "0.00",
    )
    # The employee still sees the due itself.
    assert [c["id"] for c in dues(desk)["items"]] == [owner.id]


def test_a_deleted_fee_is_not_owed(client, make_customer, new_job):
    customer = make_customer()
    job = new_job("100.00", customer=customer)
    [old] = client.get(f"{API}/jobs/{job['id']}/fees").json()["items"]
    response = client.post(
        f"{API}/jobs/{job['id']}/fees",
        json={"fee_type": "department", "description": "Stamp", "amount": "75.00"},
    )
    assert response.status_code == 201, response.text
    response = client.delete(
        f"{API}/jobs/{job['id']}/fees/{old['id']}", params={"reason": "Waived"}
    )
    assert response.status_code in (200, 204), response.text
    pay(client, job["id"], "25.00")

    [item] = dues(client)["items"]
    [due] = item["jobs"]
    assert (due["fees_total"], due["paid"], due["balance"]) == (
        "75.00",
        "25.00",
        "50.00",
    )
    money = summary(client, job["id"])
    assert (money["fees_total"], money["balance"]) == ("75.00", "50.00")
    assert balance_due(client, customer.id) == "50.00"
    assert billing(client)["billed"] == "75.00"
