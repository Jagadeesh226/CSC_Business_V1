"""Customer list: open job count and latest active vehicle per customer
(owner decision, Dec 2026 redesign). Fake data only."""

import pytest
from sqlalchemy import update

from app.models import Job

API = "/api/v1"
CUSTOMERS = f"{API}/customers"


@pytest.fixture
def service(make_service):
    return make_service()


def new_job(client, customer_id, service_id, db_session, status=None):
    response = client.post(
        f"{API}/jobs",
        json={"customer_id": customer_id, "service_id": service_id, "title": "T"},
    )
    assert response.status_code == 201, response.text
    job_id = response.json()["id"]
    if status:
        db_session.execute(update(Job).where(Job.id == job_id).values(status=status))
        db_session.flush()
    return job_id


def new_vehicle(client, customer_id, registration):
    response = client.post(
        f"{API}/vehicles",
        json={
            "customer_id": customer_id,
            "registration_number": registration,
            "category": "private_four_wheeler",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def listed(client, **params):
    response = client.get(CUSTOMERS, params={"page_size": 100, **params})
    assert response.status_code == 200, response.text
    return {i["name"]: i for i in response.json()["items"]}


def test_open_jobs_are_counted(client, make_customer, service, db_session):
    busy = make_customer(name="Busy Testcase")
    idle = make_customer(name="Idle Testcase")
    for _ in range(2):
        new_job(client, busy.id, service.id, db_session)
    new_job(client, busy.id, service.id, db_session, status="completed")
    new_job(client, busy.id, service.id, db_session, status="cancelled")
    new_job(client, idle.id, service.id, db_session, status="completed")

    items = listed(client)
    assert items["Busy Testcase"]["open_job_count"] == 2
    assert items["Idle Testcase"]["open_job_count"] == 0


def test_no_jobs_and_no_vehicle(client, make_customer):
    make_customer(name="New Testcase")
    item = listed(client)["New Testcase"]
    assert (item["open_job_count"], item["vehicle_registration"]) == (0, None)


def test_latest_active_vehicle_is_shown(client, make_customer):
    owner = make_customer(name="Owner Testcase")
    new_vehicle(client, owner.id, "GA 01 AA 1111")
    latest = new_vehicle(client, owner.id, "GA 01 BB 2222")
    # Shown as entered, not masked (owner decision, 12 Dec 2026).
    assert listed(client)["Owner Testcase"]["vehicle_registration"] == "GA 01 BB 2222"

    # An inactive vehicle is ignored: the earlier one is shown instead.
    response = client.patch(f"{API}/vehicles/{latest}", json={"is_active": False})
    assert response.status_code == 200, response.text
    assert listed(client)["Owner Testcase"]["vehicle_registration"] == "GA 01 AA 1111"


def test_only_inactive_vehicles_means_none(client, make_customer):
    owner = make_customer(name="Former Testcase")
    v = new_vehicle(client, owner.id, "GA 02 CC 3333")
    client.patch(f"{API}/vehicles/{v}", json={"is_active": False})
    assert listed(client)["Former Testcase"]["vehicle_registration"] is None


def test_employees_see_their_own_jobs_and_vehicles(
    client, make_user, make_client, make_customer, service, db_session
):
    priya = make_user("employee", name="Priya Counter")
    desk = make_client(priya)
    shared = make_customer(name="Shared Testcase")
    # The admin's job and vehicle are nobody's: not Priya's to see.
    new_job(client, shared.id, service.id, db_session)
    new_vehicle(client, shared.id, "GA 03 DD 4444")

    item = listed(desk)["Shared Testcase"]
    assert (item["open_job_count"], item["vehicle_registration"]) == (0, None)
    admin_item = listed(client)["Shared Testcase"]
    assert (admin_item["open_job_count"], admin_item["vehicle_registration"]) == (
        1,
        "GA 03 DD 4444",
    )

    # Priya's own job (she is assigned when she creates it) is counted, and
    # with an open job for the customer she may see their vehicles.
    new_job(desk, shared.id, service.id, db_session)
    item = listed(desk)["Shared Testcase"]
    assert (item["open_job_count"], item["vehicle_registration"]) == (
        1,
        "GA 03 DD 4444",
    )
    assert listed(client)["Shared Testcase"]["open_job_count"] == 2


def test_search_results_carry_the_fields(client, make_customer, service, db_session):
    owner = make_customer(name="Searchable Testcase")
    new_vehicle(client, owner.id, "GA 04 EE 5555")
    new_job(client, owner.id, service.id, db_session)
    item = listed(client, search="GA04EE5555")["Searchable Testcase"]
    assert (item["open_job_count"], item["vehicle_registration"]) == (
        1,
        "GA 04 EE 5555",
    )


@pytest.mark.parametrize("sort", ["regular", "name", "recent"])
def test_every_sort_carries_the_fields(client, make_customer, sort):
    owner = make_customer(name="Sorted Testcase")
    new_vehicle(client, owner.id, "GA 05 FF 6666")
    item = listed(client, sort=sort)["Sorted Testcase"]
    assert item["vehicle_registration"] == "GA 05 FF 6666"
