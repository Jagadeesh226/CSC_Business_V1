"""Phase 6.7 step 7.2: every API route's access level, checked against the
running app.

Each route in the published API must be listed in MATRIX with who may reach
it; a route added without an entry fails the test, so every new route gets
a deliberate decision. The levels follow docs/contracts/permissions.md:

- PUBLIC: no sign-in (health checks and signing in).
- SIGNED_IN: any signed-in user, even one who must still change the
  temporary password (who am I, change password, sign out).
- STAFF: admins and employees who have set their own password. Record-level
  rules (employees see only their jobs, vehicles, documents...) are checked
  in each feature's own tests.
- ADMIN: admins only.

Every write also needs the CSRF token from sign-in.
"""

import re

import pytest

from app.main import app

PUBLIC, SIGNED_IN, STAFF, ADMIN = "public", "signed_in", "staff", "admin"

MATRIX = {
    ("GET", "/api/v1/audit-logs"): ADMIN,
    ("POST", "/api/v1/auth/change-password"): SIGNED_IN,
    ("POST", "/api/v1/auth/login"): PUBLIC,
    ("POST", "/api/v1/auth/logout"): SIGNED_IN,
    ("GET", "/api/v1/auth/me"): SIGNED_IN,
    ("POST", "/api/v1/costs"): ADMIN,
    ("PUT", "/api/v1/costs/{cost_id}"): ADMIN,
    ("DELETE", "/api/v1/costs/{cost_id}"): ADMIN,
    ("GET", "/api/v1/customers"): STAFF,
    ("POST", "/api/v1/customers"): STAFF,
    ("GET", "/api/v1/customers/birthdays"): STAFF,
    ("GET", "/api/v1/customers/{customer_id}"): STAFF,
    ("PATCH", "/api/v1/customers/{customer_id}"): STAFF,
    ("GET", "/api/v1/customers/{customer_id}/photo"): STAFF,
    ("PUT", "/api/v1/customers/{customer_id}/photo"): STAFF,
    ("DELETE", "/api/v1/customers/{customer_id}/photo"): STAFF,
    ("GET", "/api/v1/customers/{customer_id}/documents"): STAFF,
    ("POST", "/api/v1/customers/{customer_id}/documents"): STAFF,
    ("GET", "/api/v1/dashboard"): STAFF,
    ("POST", "/api/v1/document-reads"): STAFF,
    ("GET", "/api/v1/document-reads/{read_id}"): STAFF,
    ("GET", "/api/v1/document-types"): STAFF,
    ("GET", "/api/v1/dues"): STAFF,
    ("POST", "/api/v1/document-types"): ADMIN,
    ("PATCH", "/api/v1/document-types/{type_id}"): ADMIN,
    ("GET", "/api/v1/documents/{document_id}"): STAFF,
    ("POST", "/api/v1/documents/{document_id}/archive"): ADMIN,
    ("GET", "/api/v1/documents/{document_id}/download"): STAFF,
    ("GET", "/api/v1/documents/{document_id}/ocr"): STAFF,
    ("POST", "/api/v1/documents/{document_id}/ocr/retry"): STAFF,
    ("POST", "/api/v1/documents/{document_id}/ocr/review"): STAFF,
    ("POST", "/api/v1/documents/{document_id}/pages"): STAFF,
    ("GET", "/api/v1/documents/{document_id}/preview"): STAFF,
    ("POST", "/api/v1/documents/{document_id}/reject"): STAFF,
    ("GET", "/api/v1/documents/{document_id}/vehicle-intake"): STAFF,
    ("POST", "/api/v1/documents/{document_id}/vehicle-intake/resolve"): STAFF,
    ("POST", "/api/v1/documents/{document_id}/verify"): STAFF,
    ("POST", "/api/v1/documents/{document_id}/versions"): STAFF,
    ("GET", "/api/v1/electricity-bills"): STAFF,
    ("POST", "/api/v1/electricity-bills/lookups"): STAFF,
    ("GET", "/api/v1/electricity-bills/lookups/{lookup_id}"): STAFF,
    ("GET", "/api/v1/electricity-bills/{bill_id}"): STAFF,
    ("PATCH", "/api/v1/electricity-bills/{bill_id}"): STAFF,
    ("DELETE", "/api/v1/electricity-bills/{bill_id}"): STAFF,
    ("GET", "/api/v1/exports"): STAFF,
    ("POST", "/api/v1/exports"): STAFF,
    ("GET", "/api/v1/exports/{export_id}"): STAFF,
    ("GET", "/api/v1/exports/{export_id}/file"): STAFF,
    ("GET", "/api/v1/health"): PUBLIC,
    ("GET", "/api/v1/health/ready"): PUBLIC,
    ("GET", "/api/v1/jobs"): STAFF,
    ("POST", "/api/v1/jobs"): STAFF,
    ("GET", "/api/v1/jobs/{job_id}"): STAFF,
    ("PATCH", "/api/v1/jobs/{job_id}"): STAFF,
    ("GET", "/api/v1/jobs/{job_id}/assignments"): STAFF,
    ("POST", "/api/v1/jobs/{job_id}/assignments"): ADMIN,
    ("DELETE", "/api/v1/jobs/{job_id}/assignments/{user_id}"): ADMIN,
    ("POST", "/api/v1/jobs/{job_id}/cancel"): ADMIN,
    ("GET", "/api/v1/jobs/{job_id}/checklist"): STAFF,
    ("POST", "/api/v1/jobs/{job_id}/checklist/{item_id}/documents"): STAFF,
    (
        "DELETE",
        "/api/v1/jobs/{job_id}/checklist/{item_id}/documents/{document_id}",
    ): STAFF,
    ("GET", "/api/v1/jobs/{job_id}/fees"): STAFF,
    ("POST", "/api/v1/jobs/{job_id}/fees"): STAFF,
    ("DELETE", "/api/v1/jobs/{job_id}/fees/{fee_id}"): ADMIN,
    ("PATCH", "/api/v1/jobs/{job_id}/fees/{fee_id}"): ADMIN,
    ("GET", "/api/v1/jobs/{job_id}/payments"): STAFF,
    ("POST", "/api/v1/jobs/{job_id}/payments"): STAFF,
    ("POST", "/api/v1/jobs/{job_id}/status"): STAFF,
    ("GET", "/api/v1/jobs/{job_id}/status-history"): STAFF,
    # Remarks and follow-ups: assigned employees and admins (record-level).
    ("GET", "/api/v1/jobs/{job_id}/updates"): STAFF,
    ("POST", "/api/v1/jobs/{job_id}/updates"): STAFF,
    ("GET", "/api/v1/notifications"): STAFF,
    ("GET", "/api/v1/settings/birthday-greeting"): STAFF,
    ("PUT", "/api/v1/settings/birthday-greeting"): ADMIN,
    ("POST", "/api/v1/notifications/read-all"): STAFF,
    ("POST", "/api/v1/notifications/{notification_id}/read"): STAFF,
    ("POST", "/api/v1/payments/{payment_id}/void"): ADMIN,
    # The leaderboard is for all staff. An employee's own page: them or an
    # admin (record-level, checked in test_performance_boards).
    ("POST", "/api/v1/performance/bonuses/{bonus_id}/cancel"): ADMIN,
    ("GET", "/api/v1/performance/employees"): ADMIN,
    ("GET", "/api/v1/performance/employees/{user_id}"): STAFF,
    ("POST", "/api/v1/performance/employees/{user_id}/bonus"): ADMIN,
    ("GET", "/api/v1/performance/employees/{user_id}/jobs"): STAFF,
    ("POST", "/api/v1/performance/employees/{user_id}/pay"): ADMIN,
    ("PUT", "/api/v1/performance/employees/{user_id}/salary"): ADMIN,
    ("GET", "/api/v1/performance/leaderboard"): STAFF,
    ("GET", "/api/v1/performance/me"): STAFF,
    ("POST", "/api/v1/performance/pays/{pay_id}/cancel"): ADMIN,
    ("GET", "/api/v1/performance/targets"): STAFF,
    ("PUT", "/api/v1/performance/targets"): ADMIN,
    ("GET", "/api/v1/receipts"): STAFF,
    ("GET", "/api/v1/receipts/{receipt_id}"): STAFF,
    ("POST", "/api/v1/receipts/{receipt_id}/print"): STAFF,
    ("GET", "/api/v1/reminders"): STAFF,
    ("POST", "/api/v1/reminders/{reminder_id}/dismiss"): STAFF,
    ("POST", "/api/v1/reminders/{reminder_id}/done"): STAFF,
    ("GET", "/api/v1/reports/billing"): ADMIN,
    ("GET", "/api/v1/reports/collections"): ADMIN,
    ("GET", "/api/v1/reports/electricity-bills.xlsx"): STAFF,
    ("GET", "/api/v1/reports/profit"): ADMIN,
    ("GET", "/api/v1/reports/vehicles.xlsx"): STAFF,
    ("GET", "/api/v1/review-queue"): STAFF,
    ("GET", "/api/v1/service-categories"): STAFF,
    ("POST", "/api/v1/service-categories"): ADMIN,
    ("PATCH", "/api/v1/service-categories/{category_id}"): ADMIN,
    ("GET", "/api/v1/service-categories/{category_id}/logo"): STAFF,
    ("PUT", "/api/v1/service-categories/{category_id}/logo"): ADMIN,
    ("DELETE", "/api/v1/service-categories/{category_id}/logo"): ADMIN,
    ("GET", "/api/v1/services"): STAFF,
    ("POST", "/api/v1/services"): ADMIN,
    ("GET", "/api/v1/services/{service_id}"): STAFF,
    ("PATCH", "/api/v1/services/{service_id}"): ADMIN,
    ("GET", "/api/v1/services/{service_id}/logo"): STAFF,
    ("PUT", "/api/v1/services/{service_id}/logo"): ADMIN,
    ("DELETE", "/api/v1/services/{service_id}/logo"): ADMIN,
    ("GET", "/api/v1/services/{service_id}/document-requirements"): STAFF,
    ("POST", "/api/v1/services/{service_id}/document-requirements"): ADMIN,
    (
        "PATCH",
        "/api/v1/services/{service_id}/document-requirements/{requirement_id}",
    ): ADMIN,
    ("GET", "/api/v1/tasks"): ADMIN,
    ("GET", "/api/v1/tasks/overview"): ADMIN,
    ("GET", "/api/v1/tasks/{task_id}"): ADMIN,
    ("POST", "/api/v1/tasks/{task_id}/retry"): ADMIN,
    ("GET", "/api/v1/users"): ADMIN,
    ("POST", "/api/v1/users"): ADMIN,
    ("GET", "/api/v1/users/{user_id}"): ADMIN,
    ("PATCH", "/api/v1/users/{user_id}"): ADMIN,
    ("POST", "/api/v1/users/{user_id}/deactivate"): ADMIN,
    ("POST", "/api/v1/users/{user_id}/reactivate"): ADMIN,
    ("POST", "/api/v1/users/{user_id}/reset-password"): ADMIN,
    ("POST", "/api/v1/users/{user_id}/unlock-login"): ADMIN,
    ("GET", "/api/v1/vehicle-expiries"): STAFF,
    ("GET", "/api/v1/vehicles"): STAFF,
    ("GET", "/api/v1/vehicles/{vehicle_id}/challan-checks"): STAFF,
    ("POST", "/api/v1/vehicles/{vehicle_id}/challan-checks"): STAFF,
    ("GET", "/api/v1/challan-checks/{check_id}"): STAFF,
    ("POST", "/api/v1/challan-checks/{check_id}/answer"): STAFF,
    ("GET", "/api/v1/challan-checks/{check_id}/captcha"): STAFF,
    ("POST", "/api/v1/challan-checks/{check_id}/new-captcha"): STAFF,
    ("GET", "/api/v1/challan-checks/{check_id}/items/{item_id}/pictures/{n}"): STAFF,
    ("GET", "/api/v1/challan-checks/{check_id}/items/{item_id}/payment"): STAFF,
    ("POST", "/api/v1/challan-checks/{check_id}/items/{item_id}/payment"): STAFF,
    ("POST", "/api/v1/vehicles"): STAFF,
    ("GET", "/api/v1/vehicles/{vehicle_id}"): STAFF,
    ("PATCH", "/api/v1/vehicles/{vehicle_id}"): STAFF,
    ("PUT", "/api/v1/vehicles/{vehicle_id}/expiries/{expiry_type}"): STAFF,
    ("GET", "/api/v1/vehicles/{vehicle_id}/expiries/{expiry_type}/history"): STAFF,
    ("GET", "/api/v1/work-queue"): STAFF,
    ("GET", "/health/live"): PUBLIC,
}

MUST_CHANGE = "You must change your password first."
ADMIN_ONLY = "Admin access required."
CSRF = "Missing or invalid CSRF token."
WRITES = {"POST", "PUT", "PATCH", "DELETE"}


def published_routes() -> set[tuple[str, str]]:
    return {
        (method.upper(), path)
        for path, operations in app.openapi()["paths"].items()
        for method in operations
    }


def call(client, method: str, path: str):
    url = re.sub(r"\{[^}]+\}", "1", path)
    body = {"json": {}} if method in ("POST", "PUT", "PATCH") else {}
    return client.request(method, url, **body)


def detail(response) -> str:
    try:
        value = response.json()
    except ValueError:
        return ""
    return value.get("detail", "") if isinstance(value, dict) else ""


# Signing out ends the session the other checks use, so it is checked alone.
CHECKED = sorted(
    (route for route in MATRIX if route != ("POST", "/api/v1/auth/logout")),
    key=lambda r: (r[1], r[0]),
)


def test_every_published_route_has_a_decision():
    assert published_routes() - set(MATRIX) == set(), "add new routes to MATRIX"
    assert set(MATRIX) - published_routes() == set(), "remove gone routes"


def test_only_health_checks_and_sign_in_are_public():
    assert sorted(r for r, level in MATRIX.items() if level == PUBLIC) == [
        ("GET", "/api/v1/health"),
        ("GET", "/api/v1/health/ready"),
        ("GET", "/health/live"),
        ("POST", "/api/v1/auth/login"),
    ]


@pytest.mark.parametrize("route", CHECKED, ids=lambda r: f"{r[0]} {r[1]}")
def test_strangers_are_turned_away(anon_client, route):
    response = call(anon_client, *route)
    if MATRIX[route] == PUBLIC:
        assert response.status_code != 401
    else:
        assert response.status_code == 401, response.text


@pytest.mark.parametrize("route", CHECKED, ids=lambda r: f"{r[0]} {r[1]}")
def test_a_temporary_password_opens_only_the_sign_in_routes(
    make_client, make_user, route
):
    fresh = make_client(make_user("employee", must_change_password=True))
    response = call(fresh, *route)
    if MATRIX[route] in (STAFF, ADMIN):
        assert response.status_code == 403
        assert detail(response) == MUST_CHANGE
    else:
        assert detail(response) != MUST_CHANGE


@pytest.mark.parametrize("route", CHECKED, ids=lambda r: f"{r[0]} {r[1]}")
def test_employees_are_kept_out_of_admin_routes(employee_client, route):
    response = call(employee_client, *route)
    if MATRIX[route] == ADMIN:
        assert response.status_code == 403
        assert detail(response) == ADMIN_ONLY
    else:
        assert detail(response) not in (ADMIN_ONLY, MUST_CHANGE)
        assert response.status_code != 401


@pytest.mark.parametrize("route", CHECKED, ids=lambda r: f"{r[0]} {r[1]}")
def test_admins_reach_every_route(client, route):
    response = call(client, *route)
    assert response.status_code not in (401, 403), response.text


@pytest.mark.parametrize(
    "route",
    [r for r in CHECKED if r[0] in WRITES and MATRIX[r] != PUBLIC],
    ids=lambda r: f"{r[0]} {r[1]}",
)
def test_every_write_needs_the_csrf_token(client, route):
    client.headers.pop("X-CSRF-Token")
    response = call(client, *route)
    assert response.status_code == 403
    assert detail(response) == CSRF


def test_sign_out_needs_a_session_and_the_csrf_token(anon_client, client):
    assert anon_client.post("/api/v1/auth/logout").status_code == 401
    token = client.headers.pop("X-CSRF-Token")
    assert detail(client.post("/api/v1/auth/logout")) == CSRF
    client.headers["X-CSRF-Token"] = token
    assert client.post("/api/v1/auth/logout").status_code == 204
    assert client.get("/api/v1/auth/me").status_code == 401


def test_the_matrix_matches_the_owners_permission_rules():
    """Spot checks against docs/contracts/permissions.md, so a careless
    edit of MATRIX is noticed."""
    admin_only = {r for r, level in MATRIX.items() if level == ADMIN}
    must_be_admin = [
        ("GET", "/api/v1/users"),  # manage users
        ("POST", "/api/v1/users"),  # create employee accounts
        ("POST", "/api/v1/users/{user_id}/deactivate"),
        ("POST", "/api/v1/users/{user_id}/reset-password"),
        ("GET", "/api/v1/audit-logs"),  # view audit logs
        ("POST", "/api/v1/services"),  # create services
        ("PATCH", "/api/v1/services/{service_id}"),
        ("POST", "/api/v1/jobs/{job_id}/assignments"),  # assign employees
        ("POST", "/api/v1/jobs/{job_id}/cancel"),  # cancel jobs
        ("PATCH", "/api/v1/jobs/{job_id}/fees/{fee_id}"),  # edit fees
        ("DELETE", "/api/v1/jobs/{job_id}/fees/{fee_id}"),
        ("POST", "/api/v1/payments/{payment_id}/void"),
        ("GET", "/api/v1/reports/collections"),
        ("GET", "/api/v1/reports/billing"),
        ("GET", "/api/v1/reports/profit"),
        ("POST", "/api/v1/costs"),
        ("POST", "/api/v1/documents/{document_id}/archive"),
        ("GET", "/api/v1/performance/employees"),  # everybody's status
        ("POST", "/api/v1/performance/employees/{user_id}/bonus"),
        ("POST", "/api/v1/performance/bonuses/{bonus_id}/cancel"),
        ("PUT", "/api/v1/performance/employees/{user_id}/salary"),
        ("POST", "/api/v1/performance/employees/{user_id}/pay"),
        ("POST", "/api/v1/performance/pays/{pay_id}/cancel"),
        ("PUT", "/api/v1/performance/targets"),
    ]
    assert set(must_be_admin) <= admin_only
    staff = {r for r, level in MATRIX.items() if level == STAFF}
    must_be_open_to_employees = [
        ("GET", "/api/v1/services"),  # view services: read
        ("POST", "/api/v1/customers"),  # create customers
        ("POST", "/api/v1/jobs"),  # create jobs
        ("POST", "/api/v1/jobs/{job_id}/status"),  # change status (assigned)
        ("POST", "/api/v1/jobs/{job_id}/updates"),  # remarks (assigned)
        ("POST", "/api/v1/jobs/{job_id}/fees"),  # add fees until paid
        ("POST", "/api/v1/jobs/{job_id}/payments"),
        ("POST", "/api/v1/vehicles"),  # create vehicles
        ("POST", "/api/v1/reminders/{reminder_id}/done"),
        ("POST", "/api/v1/exports"),
        ("GET", "/api/v1/dues"),  # dues on their own jobs
        ("GET", "/api/v1/performance/leaderboard"),
        ("GET", "/api/v1/performance/me"),
    ]
    assert set(must_be_open_to_employees) <= staff
