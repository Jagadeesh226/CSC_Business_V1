"""Problems found in the audit of 29 Dec 2026: money of cancelled jobs, a UPI
transaction ID used twice, wrong years, damaged pictures, the department of
the Jobs list."""

import io
from datetime import timedelta

import pytest
from ocr_samples import card, jpeg, png
from PIL import Image
from sqlalchemy import func, select

from app.models import Payment
from app.repositories.readiness_repository import business_today
from app.services import file_validation

API = "/api/v1"
UPI = "401234567890"


def ok(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


@pytest.fixture
def customer(make_customer):
    return make_customer(name="Ravi Kumar", phone="9876543210")


@pytest.fixture
def new_job(client, make_customer, make_service):
    service = make_service(name="RC Renewal")

    def _make(**extra):
        body = {"title": "RC renewal", **extra}
        body.setdefault("customer_id", make_customer().id)
        body.setdefault("service_id", service.id)
        return ok(client.post(f"{API}/jobs", json=body), 201)

    return _make


@pytest.fixture
def pay():
    keys = iter(range(1, 1000))

    def _pay(client, job, amount="40.00", method="upi", ref=UPI, key=None, **extra):
        body = {"amount": amount, "method": method, **extra}
        if method == "upi":
            body["reference_number"] = ref
        return client.post(
            f"{API}/jobs/{job['id']}/payments",
            json=body,
            headers={"Idempotency-Key": key or f"audit-key-{next(keys):04d}"},
        )

    return _pay


# ---------- a paid job that is cancelled ----------


def to_give_back(client):
    listed = ok(client.get(f"{API}/jobs", params={"payment": "overpaid"}))
    waiting = ok(client.get(f"{API}/work-queue"))["jobs_overpaid"]
    assert waiting == listed["total"]
    return [j["id"] for j in listed["items"]]


def test_money_of_a_cancelled_job_waits_to_be_given_back(client, new_job, pay):
    job, unpaid, open_job = new_job(), new_job(), new_job()
    payment = ok(pay(client, job), 201)  # 40 of 100: not overpaid
    ok(pay(client, open_job, method="cash"), 201)
    assert to_give_back(client) == []
    for j in (job, unpaid):
        ok(client.post(f"{API}/jobs/{j['id']}/cancel", json={"reason": "Withdrawn"}))
    assert to_give_back(client) == [job["id"]]

    # Not in the other money lists: nothing is to be collected.
    for state in ("due", "paid"):
        listed = ok(client.get(f"{API}/jobs", params={"payment": state}))
        assert job["id"] not in [j["id"] for j in listed["items"]]

    void = f"{API}/payments/{payment['id']}/void"
    ok(client.post(void, json={"reason": "Money returned"}))
    assert to_give_back(client) == []


# ---------- the same UPI transaction ID twice ----------


def test_a_used_upi_id_is_refused_until_the_person_says_it_is_right(
    client, new_job, pay, db_session
):
    first, second = new_job(), new_job()
    receipt = ok(pay(client, first), 201)["receipt"]["receipt_number"]

    refused = pay(client, second, key="same-try-0001")
    assert refused.status_code == 409
    assert refused.json() == {
        "detail": (
            "This UPI transaction ID is already on another payment "
            f"(receipt {receipt}, job {first['job_number']})."
        ),
        "reference_used": True,
    }
    count = select(func.count()).select_from(Payment)
    assert db_session.scalar(count) == 1  # nothing recorded

    # The same try again, confirmed; sent twice it is still one payment.
    for status in (201, 200):
        again = pay(client, second, key="same-try-0001", allow_used_reference=True)
        assert again.status_code == status, again.text
    assert db_session.scalar(count) == 2


def test_a_retry_of_the_first_payment_is_not_a_used_id(client, new_job, pay):
    job = new_job()
    assert pay(client, job, key="first-try-001").status_code == 201
    assert pay(client, job, key="first-try-001").status_code == 200


def test_the_id_of_a_voided_payment_is_free(client, new_job, pay):
    job = new_job()
    payment = ok(pay(client, job), 201)
    void = f"{API}/payments/{payment['id']}/void"
    ok(client.post(void, json={"reason": "Wrong job"}))
    ok(pay(client, new_job()), 201)


def test_an_employee_is_not_told_whose_payment_it_is(
    client, employee_client, employee_user, new_job, pay
):
    theirs, other = new_job(), new_job()
    assign = f"{API}/jobs/{theirs['id']}/assignments"
    ok(client.post(assign, json={"user_id": employee_user.id}), 201)
    ok(pay(client, other), 201)
    refused = pay(employee_client, theirs)
    assert refused.status_code == 409
    assert refused.json()["detail"] == (
        "This UPI transaction ID is already on another payment."
    )


# ---------- wrong years ----------


@pytest.mark.parametrize("due", ["0026-01-15", "1999-12-31", "2100-01-01"])
def test_a_due_date_in_a_wrong_year_is_refused(client, new_job, due):
    job = new_job(due_date="2026-01-15")  # a past date stays possible
    wrong = client.patch(f"{API}/jobs/{job['id']}", json={"due_date": due})
    assert wrong.status_code == 422
    assert "Check the year of the due date." in wrong.text
    body = {
        "customer_id": job["customer"]["id"],
        "service_id": job["service"]["id"],
        "title": "Again",
        "due_date": due,
    }
    assert client.post(f"{API}/jobs", json=body).status_code == 422


def add_vehicle(client, customer, **extra):
    body = {
        "customer_id": customer.id,
        "registration_number": "GA 07 AB 1234",
        "category": "private_four_wheeler",
        **extra,
    }
    return client.post(f"{API}/vehicles", json=body)


def test_vehicle_dates_in_a_wrong_year_are_refused(client, customer, db_session):
    today = business_today(db_session)
    for wrong in ("0026-01-15", "1949-12-31", str(today + timedelta(days=1))):
        response = add_vehicle(client, customer, registration_date=wrong)
        assert response.status_code == 422, wrong
    for wrong in ("0026-01-15", "2100-01-01"):
        response = add_vehicle(client, customer, expiries={"insurance": wrong})
        assert response.status_code == 422, wrong

    expiries = {"insurance": "2027-01-15"}
    v = ok(
        add_vehicle(client, customer, registration_date=str(today), expiries=expiries),
        201,
    )
    url = f"{API}/vehicles/{v['id']}"
    future = str(today + timedelta(days=1))
    assert client.patch(url, json={"registration_date": future}).status_code == 422
    wrong = client.put(f"{url}/expiries/insurance", json={"valid_until": "0026-01-15"})
    assert wrong.status_code == 422
    assert "Check the year of the date." in wrong.text
    ok(client.put(f"{url}/expiries/insurance", json={"valid_until": "2028-01-15"}))


# ---------- damaged pictures ----------


def upload(client, customer, data):
    name = "scan.png" if data.startswith(b"\x89PNG") else "scan.jpg"
    return client.post(
        f"{API}/customers/{customer.id}/documents",
        files={"file": (name, data, "application/octet-stream")},
    )


@pytest.mark.parametrize("make", [jpeg, png])
def test_a_picture_that_stops_half_way_is_refused(client, customer, make):
    whole = make(card(["A made-up card", "Name: Nobody"]))
    ok(upload(client, customer, whole), 201)
    half = upload(client, customer, whole[: len(whole) // 2])
    assert half.status_code == 422
    assert half.json()["detail"] == file_validation.PICTURE_DAMAGED


@pytest.mark.parametrize("mode", ["1", "L", "P", "RGBA", "CMYK", "I;16"])
def test_every_kind_of_picture_is_still_accepted(client, customer, mode):
    out = io.BytesIO()
    picture = Image.new(mode, (300, 200))
    picture.save(out, format="JPEG" if mode == "CMYK" else "PNG")
    ok(upload(client, customer, out.getvalue()), 201)


def test_a_very_large_picture_is_left_to_the_next_steps(client, customer, monkeypatch):
    monkeypatch.setattr(file_validation, "MAX_PICTURE_PIXELS", 100)
    data = jpeg(card(["A made-up card"]))
    ok(upload(client, customer, data[: len(data) // 2]), 201)


# ---------- the Jobs list by department ----------


def test_jobs_by_department(
    client, employee_client, employee_user, new_job, db_session
):
    from app.models import Service, ServiceCategory

    category = ServiceCategory(name="Passport", code="AUDIT-PASS")
    db_session.add(category)
    db_session.flush()
    service = Service(
        category_id=category.id, name="Passport", code="AUDIT-P", fee_type="variable"
    )
    db_session.add(service)
    db_session.flush()
    passport, _other = new_job(service_id=service.id), new_job()

    def listed(who, **params):
        answer = ok(who.get(f"{API}/jobs", params=params))
        assert answer["total"] == len(answer["items"])
        return [j["id"] for j in answer["items"]]

    assert listed(client, category_id=category.id) == [passport["id"]]
    assert listed(client, category_id=category.id, status="completed") == []
    assert listed(client, category_id=999_999) == []
    assert len(listed(client)) == 2
    assert client.get(f"{API}/jobs", params={"category_id": 0}).status_code == 422
    # The filter shows an employee nothing more than their own jobs.
    assert listed(employee_client, category_id=category.id) == []
    url = f"{API}/jobs/{passport['id']}/assignments"
    ok(client.post(url, json={"user_id": employee_user.id}), 201)
    assert listed(employee_client, category_id=category.id) == [passport["id"]]
