import json

import pytest
from sqlalchemy import func, select

from app.core.masking import mask_phone
from app.models import AuditLog, Customer

CUSTOMERS = "/api/v1/customers"
RAVI = {
    "name": "Ravi Kumar",
    "phone": "+91 98765 43210",
    "email": "Ravi@Example.com",
    "address": "12 MG Road",
}


def test_mask_phone():
    assert mask_phone("+91 98765 43210") == "********3210"
    assert mask_phone("98765") == "*8765"
    assert mask_phone("123") == "****"
    assert mask_phone(None) is None


# ---------- create ----------


def test_create_customer(client, admin_user, db_session):
    response = client.post(CUSTOMERS, json=RAVI)

    assert response.status_code == 201
    body = response.json()
    customer = body["customer"]
    assert customer["name"] == "Ravi Kumar"
    assert customer["phone"] == "+91 98765 43210"
    assert customer["email"] == "ravi@example.com"
    assert body["possible_duplicates"] == []
    entry = db_session.scalar(
        select(AuditLog).where(AuditLog.action == "customer_created")
    )
    assert entry.entity_id == customer["id"]
    assert entry.user_id == admin_user.id
    assert entry.details is None  # no personal data in the audit log


def test_employees_can_create_customers(employee_client):
    assert employee_client.post(CUSTOMERS, json={"name": "Asha"}).status_code == 201


def count_customers(db_session) -> int:
    return db_session.scalar(select(func.count()).select_from(Customer))


def test_a_possible_duplicate_is_not_created(client, db_session):
    """Owner decision (2026-11-29): check first, create nothing."""
    first = client.post(CUSTOMERS, json=RAVI).json()["customer"]
    before = count_customers(db_session)
    # Same number written differently: still caught.
    same_phone = client.post(
        CUSTOMERS, json={"name": "Sita Kumar", "phone": "9876543210"}
    )
    assert same_phone.status_code == 409
    body = same_phone.json()
    assert body["detail"].startswith("This customer may already exist.")
    assert [d["id"] for d in body["possible_duplicates"]] == [first["id"]]
    # Owner decision (12 Dec 2026): nothing masked.
    assert body["possible_duplicates"][0]["phone_masked"] == "+91 98765 43210"
    assert body["possible_duplicates"][0]["phone"] == "+91 98765 43210"

    same_name = client.post(CUSTOMERS, json={"name": "ravi kumar"})
    assert same_name.status_code == 409
    assert [d["id"] for d in same_name.json()["possible_duplicates"]] == [first["id"]]
    assert count_customers(db_session) == before

    unrelated = client.post(CUSTOMERS, json={"name": "Meena", "phone": "9000000000"})
    assert unrelated.status_code == 201
    assert unrelated.json()["possible_duplicates"] == []


def test_staff_can_create_a_different_person_anyway(client, db_session):
    first = client.post(CUSTOMERS, json=RAVI).json()["customer"]
    # A family member sharing the phone: staff confirm it is someone else.
    created = client.post(
        CUSTOMERS,
        json={"name": "Sita Kumar", "phone": RAVI["phone"], "allow_duplicate": True},
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["customer"]["name"] == "Sita Kumar"
    assert [d["id"] for d in body["possible_duplicates"]] == [first["id"]]
    # Without a possible duplicate, allow_duplicate changes nothing.
    plain = client.post(
        CUSTOMERS,
        json={"name": "Meena", "phone": "9000000001", "allow_duplicate": True},
    )
    assert (plain.status_code, plain.json()["possible_duplicates"]) == (201, [])


def test_duplicates_are_audited_by_id_only(client, db_session):
    first = client.post(CUSTOMERS, json=RAVI).json()["customer"]
    refused = client.post(CUSTOMERS, json={"name": "Other", "phone": RAVI["phone"]})
    assert refused.status_code == 409
    client.post(
        CUSTOMERS,
        json={"name": "Other", "phone": RAVI["phone"], "allow_duplicate": True},
    )
    entries = db_session.scalars(
        select(AuditLog)
        .where(AuditLog.action == "customer_created")
        .order_by(AuditLog.id)
    ).all()
    # The refused attempt created nothing and left no entry.
    assert len(entries) == 2
    assert json.loads(entries[-1].details) == {
        "confirmed_despite_duplicates": [first["id"]]
    }


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 201},
        {"name": "A", "phone": "12345"},
        {"name": "A", "phone": "98765abc10"},
        {"name": "A", "phone": "1" * 14},
        {"name": "A", "email": "not-an-email"},
        {"name": "A", "id": 5},
    ],
)
def test_create_customer_validation(client, body):
    assert client.post(CUSTOMERS, json=body).status_code == 422


# ---------- read and search ----------


def test_get_customer_shows_full_details(client):
    created = client.post(CUSTOMERS, json=RAVI).json()["customer"]
    response = client.get(f"{CUSTOMERS}/{created['id']}")
    assert response.status_code == 200
    assert response.json() == created


def test_get_customer_not_found(client):
    assert client.get(f"{CUSTOMERS}/999999").status_code == 404
    assert client.get(f"{CUSTOMERS}/{2**31}").status_code == 422


def test_list_shows_full_phone_numbers(client):
    """Owner decision (12 Dec 2026): nothing is masked. ``phone_masked`` keeps
    its name for older clients and holds the full number, like ``phone``."""
    client.post(CUSTOMERS, json=RAVI)
    item = client.get(CUSTOMERS).json()["items"][0]
    assert item["phone_masked"] == "+91 98765 43210"
    assert item["phone"] == "+91 98765 43210"


def test_search_by_name_and_phone_digits(client):
    ravi = client.post(CUSTOMERS, json=RAVI).json()["customer"]
    client.post(CUSTOMERS, json={"name": "Meena", "phone": "9000011111"})

    def ids(search):
        return [
            c["id"]
            for c in client.get(CUSTOMERS, params={"search": search}).json()["items"]
        ]

    assert ids("ravi") == [ravi["id"]]
    assert ids("KUMAR") == [ravi["id"]]
    assert ids("43210") == [ravi["id"]]  # part of the number
    assert ids("98765 43210") == [ravi["id"]]  # spacing ignored
    assert ids("123") == []  # too few digits for a phone search
    assert ids("%") == []  # wildcards are literal


def test_list_pagination(client):
    for i in range(5):
        client.post(CUSTOMERS, json={"name": f"Customer {i}"})
    page = client.get(CUSTOMERS, params={"page": 2, "page_size": 2}).json()
    assert page["total"] == 5
    assert page["total_pages"] == 3
    assert [c["name"] for c in page["items"]] == ["Customer 2", "Customer 3"]


@pytest.mark.parametrize("params", [{"page": 0}, {"page_size": 101}])
def test_list_validation(client, params):
    assert client.get(CUSTOMERS, params=params).status_code == 422


# ---------- update ----------


def test_update_customer(client, employee_client, db_session):
    created = client.post(CUSTOMERS, json=RAVI).json()["customer"]

    response = employee_client.patch(
        f"{CUSTOMERS}/{created['id']}",
        json={"address": "45 Brigade Road", "email": None},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["address"] == "45 Brigade Road"
    assert body["email"] is None
    assert body["name"] == "Ravi Kumar"
    entry = db_session.scalar(
        select(AuditLog).where(AuditLog.action == "customer_updated")
    )
    assert json.loads(entry.details) == {"fields": ["address", "email"]}
    assert "Brigade" not in entry.details


@pytest.mark.parametrize(
    "body", [{"name": None}, {"phone": "12"}, {"created_at": "2020-01-01"}]
)
def test_update_customer_validation(client, body):
    created = client.post(CUSTOMERS, json=RAVI).json()["customer"]
    assert client.patch(f"{CUSTOMERS}/{created['id']}", json=body).status_code == 422


def test_update_customer_not_found(client):
    assert client.patch(f"{CUSTOMERS}/999999", json={"name": "X"}).status_code == 404


# ---------- access ----------


def test_customers_require_sign_in(anon_client):
    assert anon_client.get(CUSTOMERS).status_code == 401
    assert anon_client.post(CUSTOMERS, json=RAVI).status_code == 401
    assert anon_client.get(f"{CUSTOMERS}/1").status_code == 401
    assert anon_client.patch(f"{CUSTOMERS}/1", json={"name": "x"}).status_code == 401


def test_customer_write_requires_csrf(client):
    del client.headers["X-CSRF-Token"]
    assert client.post(CUSTOMERS, json=RAVI).status_code == 403


# ---------- review fixes ----------


@pytest.mark.parametrize(
    "query", ["+91 98765 43210", "098765 43210", "9876543210", "919876543210", "43210"]
)
def test_phone_search_handles_country_code_and_formatting(client, query):
    """Review L-5."""
    stored = client.post(
        CUSTOMERS, json={"name": "Dashes", "phone": "98765-43210"}
    ).json()["customer"]
    found = client.get(CUSTOMERS, params={"search": query}).json()["items"]
    assert [c["id"] for c in found] == [stored["id"]]


def test_name_search_does_not_match_phone_digits(client):
    """Review L-5: 'Ravi 98765' is a name search, not 'any phone with 98765'."""
    client.post(CUSTOMERS, json={"name": "Someone Else", "phone": "9876500000"})
    assert client.get(CUSTOMERS, params={"search": "Ravi 98765"}).json()["total"] == 0


def test_nul_in_search_is_rejected(client):
    """Review L-8."""
    assert client.get(CUSTOMERS, params={"search": "a\u0000b"}).status_code == 422


@pytest.mark.parametrize(
    "first,second",
    [
        # The same person typed twice.
        (("Same Person", "9811122233"), ("Same Person", "9811122233")),
        # Different names, same phone (review F6).
        (("Asha Rao", "9811122233"), ("Kiran Rao", "+91 98111 22233")),
        # Same name in another case, no phone (review F6).
        (("Leela Das", None), ("LEELA  das", None)),
    ],
)
def test_two_counters_entering_the_same_person_at_once(
    test_engine, monkeypatch, first, second
):
    """The check and the insert are serialised: only one gets created, even
    when both counters check before either has saved."""
    import threading
    import time

    from app.repositories import customer_repository

    real_find = customer_repository.find_possible_duplicates

    def slow_find(*args, **kwargs):
        found = real_find(*args, **kwargs)
        time.sleep(0.3)  # both counters have checked before either saves
        return found

    monkeypatch.setattr(customer_repository, "find_possible_duplicates", slow_find)

    from sqlalchemy import delete, text
    from sqlalchemy.orm import Session

    from app.schemas.customer import CustomerCreate
    from app.services import customer_service
    from app.services.errors import ConflictError

    results: list[str] = []
    barrier = threading.Barrier(2)

    def enter(name, phone_):
        with Session(test_engine) as db:
            actor = db.merge(admin_user, load=False)
            barrier.wait()
            try:
                customer_service.create_customer(
                    db, CustomerCreate(name=name, phone=phone_), actor
                )
                results.append("created")
            except ConflictError:
                results.append("refused")

    # The admin user lives in the test's own transaction; make a committed
    # copy for the two sessions and remove everything afterwards.
    with test_engine.begin() as conn:
        actor_id = conn.execute(
            text(
                "INSERT INTO users (name, email, password_hash, role, is_active, "
                "must_change_password) VALUES ('Race Admin', "
                "'race.admin@example.com', 'x', 'admin', true, false) RETURNING id"
            )
        ).scalar_one()
    admin_user = None
    try:
        from app.models import User

        with Session(test_engine) as db:
            admin_user = db.get(User, actor_id)
            db.expunge(admin_user)
        threads = [
            threading.Thread(target=enter, args=person) for person in (first, second)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=20)
        assert sorted(results) == ["created", "refused"]
    finally:
        with test_engine.begin() as conn:
            ids = (
                conn.execute(
                    text("SELECT id FROM customers WHERE name = ANY(:n)"),
                    {"n": [first[0], second[0]]},
                )
                .scalars()
                .all()
            )
            conn.execute(
                text("DELETE FROM audit_logs WHERE user_id = :u"), {"u": actor_id}
            )
            if ids:
                conn.execute(delete(Customer).where(Customer.id.in_(ids)))
            conn.execute(
                text("DELETE FROM user_sessions WHERE user_id = :u"), {"u": actor_id}
            )
            conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": actor_id})


@pytest.mark.parametrize("variant", ["Ravi  Kumar", " ravi kumar ", "Ravi\tKumar"])
def test_spacing_and_case_do_not_hide_a_duplicate(client, variant):
    """Review F2."""
    client.post(CUSTOMERS, json=RAVI)
    assert client.post(CUSTOMERS, json={"name": variant}).status_code == 409


def test_more_than_ten_matches_are_noted(client, db_session):
    """Review F7: ten are listed; the audit notes there were more."""
    for _ in range(12):
        client.post(CUSTOMERS, json={"name": "Common Name", "allow_duplicate": True})
    refused = client.post(CUSTOMERS, json={"name": "Common Name"})
    assert len(refused.json()["possible_duplicates"]) == 10
    last = db_session.scalar(
        select(AuditLog)
        .where(AuditLog.action == "customer_created")
        .order_by(AuditLog.id.desc())
    )
    details = json.loads(last.details)
    assert len(details["confirmed_despite_duplicates"]) == 10
    assert details["more_not_listed"] is True
