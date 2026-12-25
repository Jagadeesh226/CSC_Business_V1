"""Phase 6.7 hardening: sign-in lockout, admin unlock, security headers,
CORS from settings and the production start-up checks."""

import json
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select, update

from app.core.config import Settings, get_settings
from app.core.startup_checks import UnsafeConfiguration, check_production, problems
from app.main import app
from app.models import AuditLog, DailyRun, LoginFailure
from app.services import cleanup_service
from tests.conftest import TEST_PASSWORD

LOGIN = "/api/v1/auth/login"
WRONG = "wrong-password-123"


def login(c, email, password=WRONG):
    return c.post(LOGIN, json={"email": email, "password": password})


def client_from(make_client, address: str) -> TestClient:
    make_client()  # installs the shared test database session
    return TestClient(app, client=(address, 50000))


def actions(db_session, action):
    return list(db_session.scalars(select(AuditLog).where(AuditLog.action == action)))


def age_failures(db_session, minutes: int) -> None:
    db_session.execute(
        update(LoginFailure).values(
            created_at=LoginFailure.created_at - timedelta(minutes=minutes)
        )
    )
    db_session.flush()


# ---------- per-email lockout ----------


def test_five_failures_lock_the_email_even_for_the_right_password(
    anon_client, employee_user, db_session
):
    for _ in range(5):
        assert login(anon_client, employee_user.email).status_code == 401

    blocked = login(anon_client, employee_user.email, TEST_PASSWORD)

    assert blocked.status_code == 429
    assert blocked.json() == {
        "detail": "Too many failed sign-in attempts. "
        "Please wait 15 minutes and try again."
    }
    assert 1 <= int(blocked.headers["Retry-After"]) <= 15 * 60
    assert "csc_session" not in blocked.cookies


def test_four_failures_do_not_lock(anon_client, employee_user):
    for _ in range(4):
        login(anon_client, employee_user.email)
    assert login(anon_client, employee_user.email, TEST_PASSWORD).status_code == 200


def test_success_clears_the_count(anon_client, employee_user):
    for _ in range(4):
        login(anon_client, employee_user.email)
    assert login(anon_client, employee_user.email, TEST_PASSWORD).status_code == 200
    for _ in range(4):
        assert login(anon_client, employee_user.email).status_code == 401
    assert login(anon_client, employee_user.email, TEST_PASSWORD).status_code == 200


def test_email_is_matched_case_and_space_insensitively(anon_client, employee_user):
    for i in range(5):
        email = f"  {employee_user.email.upper()} " if i % 2 else employee_user.email
        login(anon_client, email.strip() if i == 0 else email)
    assert login(anon_client, employee_user.email, TEST_PASSWORD).status_code == 429


def test_unknown_email_locks_the_same_way(anon_client, employee_user):
    """The answer never shows whether an account exists."""
    for _ in range(5):
        login(anon_client, "nobody@example.com")
        login(anon_client, employee_user.email)
    unknown = login(anon_client, "nobody@example.com")
    known = login(anon_client, employee_user.email)
    assert unknown.status_code == known.status_code == 429
    assert unknown.json() == known.json()


def test_refused_attempts_do_not_extend_the_lock(
    anon_client, employee_user, db_session
):
    for _ in range(5):
        login(anon_client, employee_user.email)
    for _ in range(10):
        assert login(anon_client, employee_user.email).status_code == 429
    assert db_session.scalar(select(func.count()).select_from(LoginFailure)) == 5

    age_failures(db_session, 16)
    assert login(anon_client, employee_user.email, TEST_PASSWORD).status_code == 200


def test_lock_ends_when_the_oldest_counted_failure_leaves_the_window(
    anon_client, employee_user, db_session
):
    for _ in range(5):
        login(anon_client, employee_user.email)
    age_failures(db_session, 14)
    still = login(anon_client, employee_user.email, TEST_PASSWORD)
    assert still.status_code == 429
    assert int(still.headers["Retry-After"]) <= 60
    assert still.json()["detail"].endswith("wait 1 minute and try again.")

    age_failures(db_session, 1)
    assert login(anon_client, employee_user.email, TEST_PASSWORD).status_code == 200


def test_lockout_is_audited_once(anon_client, employee_user, db_session):
    for _ in range(7):
        login(anon_client, employee_user.email)
    locked = actions(db_session, "login_locked")
    assert len(locked) == 1
    assert locked[0].entity_id == employee_user.id
    assert json.loads(locked[0].details) == {
        "scope": "email_address",
        "known_account": True,
        "address": None,
    }
    assert len(actions(db_session, "login_failed")) == 5


def test_inactive_account_failures_count_too(anon_client, make_user, db_session):
    user = make_user("employee", is_active=False)
    for _ in range(5):
        assert login(anon_client, user.email, TEST_PASSWORD).status_code == 401
    assert login(anon_client, user.email, TEST_PASSWORD).status_code == 429


# ---------- per-address limit ----------


def test_one_address_is_refused_after_a_hundred_failures(
    make_client, employee_user, db_session
):
    """Owner decision 2026-12-01: 100, so an office sharing one address is
    not locked out by ordinary typing mistakes."""
    attacker = client_from(make_client, "203.0.113.7")
    for i in range(99):
        assert login(attacker, f"guess{i}@example.com").status_code == 401
    assert login(attacker, employee_user.email, TEST_PASSWORD).status_code == 200
    assert login(attacker, "guess-last@example.com").status_code == 401  # 100th

    assert login(attacker, employee_user.email, TEST_PASSWORD).status_code == 429
    office = client_from(make_client, "198.51.100.2")
    assert login(office, employee_user.email, TEST_PASSWORD).status_code == 200

    locked = actions(db_session, "login_locked")
    assert [json.loads(a.details) for a in locked] == [
        {"scope": "address", "address": "203.0.113.7"}
    ]


def test_address_limit_follows_the_setting(make_client, employee_user, monkeypatch):
    monkeypatch.setattr(get_settings(), "login_max_failures_per_ip", 6)
    attacker = client_from(make_client, "203.0.113.8")
    for i in range(6):
        login(attacker, f"guess{i}@example.com")
    assert login(attacker, employee_user.email, TEST_PASSWORD).status_code == 429


# ---------- admin unlock and reset ----------


def test_admin_sees_the_lock_and_can_end_it(
    client, make_client, employee_user, db_session
):
    anon = make_client()
    for _ in range(5):
        login(anon, employee_user.email)

    listed = client.get("/api/v1/users").json()["items"]
    row = next(u for u in listed if u["id"] == employee_user.id)
    assert row["login_locked_until"] is not None
    one = client.get(f"/api/v1/users/{employee_user.id}").json()
    assert one["login_locked_until"] == row["login_locked_until"]
    others = [u for u in listed if u["id"] != employee_user.id]
    assert all(u["login_locked_until"] is None for u in others)

    unlocked = client.post(f"/api/v1/users/{employee_user.id}/unlock-login")

    assert unlocked.status_code == 200
    assert unlocked.json()["login_locked_until"] is None
    assert login(anon, employee_user.email, TEST_PASSWORD).status_code == 200
    audit = actions(db_session, "login_unlocked")
    assert len(audit) == 1
    assert audit[0].entity_id == employee_user.id
    assert json.loads(audit[0].details) == {"failures_cleared": 5}


def test_unlock_is_admin_only(employee_client, admin_user):
    response = employee_client.post(f"/api/v1/users/{admin_user.id}/unlock-login")
    assert response.status_code == 403


def test_unlock_unknown_user_is_404(client):
    assert client.post("/api/v1/users/999999/unlock-login").status_code == 404


def test_password_reset_ends_the_lock(client, make_client, employee_user):
    anon = make_client()
    for _ in range(5):
        login(anon, employee_user.email)
    new_password = "Temporary-Pass-42"
    client.post(
        f"/api/v1/users/{employee_user.id}/reset-password",
        json={"temporary_password": new_password},
    )
    assert login(anon, employee_user.email, new_password).status_code == 200


def test_me_never_carries_a_lock_field_value(employee_client):
    assert employee_client.get("/api/v1/auth/me").json()["login_locked_until"] is None


# ---------- clean-up ----------


@pytest.fixture
def no_cleanup_today(db_session):
    """It runs once a day: not yet today, whatever ran before this test."""
    db_session.execute(
        delete(DailyRun).where(DailyRun.name == cleanup_service.DAILY_JOB)
    )
    db_session.flush()


def test_daily_cleanup_removes_day_old_failures(
    anon_client, db_session, admin_user, no_cleanup_today
):
    for _ in range(3):
        login(anon_client, "nobody@example.com")
    login(anon_client, "recent@example.com")
    db_session.execute(
        update(LoginFailure)
        .where(LoginFailure.email_key == "nobody@example.com")
        .values(created_at=func.now() - timedelta(days=2))
    )
    db_session.flush()

    cleanup_service.run_daily(db_session)
    db_session.flush()

    left = db_session.scalars(select(LoginFailure.email_key)).all()
    assert left == ["recent@example.com"]
    audit = actions(db_session, "data_cleanup")[-1]
    assert json.loads(audit.details)["login_failures"] == 3


# ---------- security headers ----------


@pytest.mark.parametrize(
    "path,expected",
    [("/api/v1/health", 200), ("/api/v1/auth/me", 401), ("/api/v1/nope", 404)],
)
def test_security_headers_on_every_response(anon_client, path, expected):
    response = anon_client.get(path)
    assert response.status_code == expected
    h = response.headers
    assert h["X-Content-Type-Options"] == "nosniff"
    assert h["X-Frame-Options"] == "DENY"
    assert h["Referrer-Policy"] == "no-referrer"
    assert h["Content-Security-Policy"] == "default-src 'none'; frame-ancestors 'none'"
    assert h["Cache-Control"] == "no-store"
    assert "camera=()" in h["Permissions-Policy"]
    assert h["Cross-Origin-Opener-Policy"] == "same-origin"


def test_hsts_only_when_cookies_are_https_only(anon_client, monkeypatch):
    # The test settings use COOKIE_SECURE=false (plain HTTP).
    assert "Strict-Transport-Security" not in anon_client.get("/api/v1/health").headers
    monkeypatch.setattr(get_settings(), "cookie_secure", True)
    response = anon_client.get("/api/v1/health")
    assert response.headers["Strict-Transport-Security"] == "max-age=31536000"


def test_a_routes_own_content_policy_is_kept(
    client, employee_user, make_customer, db_session
):
    from tests.test_documents import upload

    customer = make_customer()
    document = upload(client, customer.id)
    assert document.status_code == 201, document.text
    response = client.get(f"/api/v1/documents/{document.json()['id']}/download")
    assert response.status_code == 200
    assert "sandbox" in response.headers["Content-Security-Policy"]
    assert response.headers["X-Content-Type-Options"] == "nosniff"


def test_validation_error_does_not_echo_and_has_headers(anon_client):
    response = anon_client.post(LOGIN, json={"email": "x", "password": "y"})
    assert response.status_code == 422
    assert response.headers["X-Frame-Options"] == "DENY"


# ---------- CORS ----------


def test_cors_allows_only_configured_origins(anon_client):
    allowed = anon_client.options(
        LOGIN,
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-csrf-token",
        },
    )
    assert allowed.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert allowed.headers["access-control-allow-credentials"] == "true"

    other = anon_client.options(
        LOGIN,
        headers={
            "Origin": "https://evil.example",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert "access-control-allow-origin" not in other.headers


def test_cors_origin_list_parsing():
    s = Settings(cors_origins=" https://crm.example.in , ,https://b.example.in ")
    assert s.cors_origin_list == ["https://crm.example.in", "https://b.example.in"]
    assert Settings(cors_origins="").cors_origin_list == []


# ---------- production start-up checks ----------


def prod(**overrides) -> Settings:
    values = {"app_env": "production", "cookie_secure": True, "cors_origins": ""}
    values.update(overrides)
    return Settings(**values)


def test_production_settings_that_are_safe_pass(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg://u:p@db/crm")
    assert problems(prod()) == []
    assert problems(prod(cors_origins="https://crm.example.in")) == []
    check_production(prod())


@pytest.mark.parametrize(
    "overrides,message",
    [
        ({"cookie_secure": False}, "COOKIE_SECURE must be true"),
        ({"cors_origins": "http://crm.example.in"}, "only list https://"),
        ({"cors_origins": "https://localhost:5173"}, "must not list localhost"),
    ],
)
def test_unsafe_production_settings_are_refused(monkeypatch, overrides, message):
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg://u:p@db/crm")
    with pytest.raises(UnsafeConfiguration, match=message):
        check_production(prod(**overrides))


def test_missing_storage_key_is_refused_without_showing_values(monkeypatch):
    monkeypatch.setenv(
        "DATABASE_URL", "postgresql+psycopg://secret-user:secret-pw@db/x"
    )
    monkeypatch.delenv("DOCUMENT_ENCRYPTION_KEY")
    with pytest.raises(UnsafeConfiguration) as raised:
        check_production(prod())
    assert "DOCUMENT_ENCRYPTION_KEY must be set." in str(raised.value)
    assert "secret" not in str(raised.value)


def test_missing_database_url_is_refused(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(UnsafeConfiguration, match="DATABASE_URL must be set"):
        check_production(prod())


def test_development_skips_the_checks():
    check_production(Settings(app_env="development", cookie_secure=False))


def test_production_hides_the_interactive_docs(monkeypatch):
    """The docs switch is read when the app module loads, so check the
    rule directly as well as the development default."""
    assert TestClient(app).get("/docs").status_code == 200
    assert Settings(app_env=" Production ").is_production


# ---------- parallel guesses ----------


def test_parallel_guesses_cannot_overshoot_the_limit(test_engine, monkeypatch):
    """Sign-ins for one email are serialised, so eight guesses sent at once
    give exactly five checked passwords and three refusals."""
    import threading
    import time

    from sqlalchemy import text
    from sqlalchemy.orm import Session

    from app.services import auth_service
    from app.services.errors import AuthenticationError, TooManyAttemptsError

    real_verify = auth_service.verify_password

    def slow_verify(*args, **kwargs):
        time.sleep(0.1)  # every guess is in flight before the first is counted
        return real_verify(*args, **kwargs)

    monkeypatch.setattr(auth_service, "verify_password", slow_verify)
    email = "parallel.guess@example.com"
    with test_engine.begin() as conn:
        first_audit = conn.execute(
            text("SELECT coalesce(max(id), 0) FROM audit_logs")
        ).scalar_one()
    results: list[str] = []
    barrier = threading.Barrier(8)

    def guess():
        with Session(test_engine, autoflush=False) as db:
            barrier.wait()
            try:
                auth_service.login(db, email, WRONG, client_ip="192.0.2.50")
            except AuthenticationError:
                results.append("checked")
            except TooManyAttemptsError:
                results.append("refused")

    try:
        threads = [threading.Thread(target=guess) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)
        assert sorted(results) == ["checked"] * 5 + ["refused"] * 3
    finally:
        with test_engine.begin() as conn:
            conn.execute(
                text("DELETE FROM login_failures WHERE email_key = :e"), {"e": email}
            )
            conn.execute(
                text("DELETE FROM audit_logs WHERE id > :i"), {"i": first_audit}
            )


# ---------- review fixes (2026-12-01) ----------


@pytest.mark.parametrize(
    "host,key",
    [
        ("203.0.113.7", "203.0.113.7"),
        (" 203.0.113.7 ", "203.0.113.7"),
        ("::ffff:203.0.113.7", "203.0.113.7"),
        ("2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"),
        ("2001:db8:1:2:bbbb::9", "2001:db8:1:2::/64"),
        ("testclient", None),
        ("x" * 300, None),
        ("", None),
        (None, None),
    ],
)
def test_addresses_are_normalised(host, key):
    from app.services.login_guard import address_key

    assert address_key(host) == key


def test_a_junk_address_cannot_switch_the_lockout_off(make_client, employee_user):
    """Review S1: an over-long proxy-supplied address used to fail the
    insert, so nothing was counted."""
    junk = client_from(make_client, "x" * 300)
    for _ in range(5):
        assert login(junk, employee_user.email).status_code == 401
    assert login(junk, employee_user.email, TEST_PASSWORD).status_code == 429


def test_ipv4_written_as_ipv6_counts_as_the_same_address(
    make_client, employee_user, monkeypatch
):
    monkeypatch.setattr(get_settings(), "login_max_failures_per_ip", 6)
    plain = client_from(make_client, "203.0.113.9")
    mapped = client_from(make_client, "::ffff:203.0.113.9")
    for i in range(3):
        login(plain, f"a{i}@example.com")
        login(mapped, f"b{i}@example.com")
    assert login(plain, employee_user.email, TEST_PASSWORD).status_code == 429


def test_ipv6_addresses_count_per_64(make_client, employee_user, monkeypatch):
    """Review O3: one connection usually holds a whole /64."""
    monkeypatch.setattr(get_settings(), "login_max_failures_per_ip", 6)
    for i in range(6):
        rotating = client_from(make_client, f"2001:db8:1:2::{i + 1:x}")
        login(rotating, f"guess{i}@example.com")
    again = client_from(make_client, "2001:db8:1:2::ffff")
    assert login(again, employee_user.email, TEST_PASSWORD).status_code == 429
    other_net = client_from(make_client, "2001:db8:1:3::1")
    assert login(other_net, employee_user.email, TEST_PASSWORD).status_code == 200


def test_retry_after_is_the_later_of_both_locks(
    make_client, employee_user, db_session, monkeypatch
):
    """The address lock ends in ~5 minutes, the email-everywhere lock in
    ~15: wait for the later one."""
    monkeypatch.setattr(get_settings(), "login_max_failures_per_ip", 6)
    monkeypatch.setattr(get_settings(), "login_max_failures_per_email", 5)
    attacker = client_from(make_client, "203.0.113.10")
    for i in range(6):
        login(attacker, f"guess{i}@example.com")
    age_failures(db_session, 10)
    for address, tries in (("198.51.100.3", 3), ("198.51.100.4", 2)):
        other = client_from(make_client, address)
        for _ in range(tries):
            login(other, employee_user.email)

    refused = login(attacker, employee_user.email, TEST_PASSWORD)

    assert refused.status_code == 429
    assert int(refused.headers["Retry-After"]) > 14 * 60


# ---------- owner decision 2026-12-01: per email and address ----------


def test_guessing_from_elsewhere_does_not_lock_the_staff_member_out(
    make_client, employee_user, db_session
):
    attacker = client_from(make_client, "203.0.113.20")
    for _ in range(5):
        login(attacker, employee_user.email)
    assert login(attacker, employee_user.email, TEST_PASSWORD).status_code == 429

    office = client_from(make_client, "198.51.100.20")
    assert login(office, employee_user.email, TEST_PASSWORD).status_code == 200
    locked = actions(db_session, "login_locked")
    assert [json.loads(a.details)["address"] for a in locked] == ["203.0.113.20"]


def test_twenty_failures_from_many_addresses_lock_the_email_everywhere(
    make_client, employee_user, db_session
):
    for n in range(5):
        guesser = client_from(make_client, f"203.0.113.{30 + n}")
        for _ in range(4):
            assert login(guesser, employee_user.email).status_code == 401

    office = client_from(make_client, "198.51.100.30")
    assert login(office, employee_user.email, TEST_PASSWORD).status_code == 429
    scopes = [
        json.loads(a.details)["scope"] for a in actions(db_session, "login_locked")
    ]
    assert scopes == ["email"]


def test_admin_list_shows_a_lock_from_one_address_too(
    client, make_client, employee_user
):
    """The employee may be the one mistyping at the centre."""
    desk = client_from(make_client, "198.51.100.40")
    for _ in range(5):
        login(desk, employee_user.email)
    row = client.get(f"/api/v1/users/{employee_user.id}").json()
    assert row["login_locked_until"] is not None
    client.post(f"/api/v1/users/{employee_user.id}/unlock-login")
    assert login(desk, employee_user.email, TEST_PASSWORD).status_code == 200


def test_default_limits_are_the_owners():
    settings = Settings()
    assert (
        settings.login_max_failures_per_email_address,
        settings.login_max_failures_per_email,
        settings.login_max_failures_per_ip,
        settings.login_window_minutes,
    ) == (5, 20, 100, 15)


def test_previous_session_stays_revoked_when_the_sign_in_is_refused(
    make_client, employee_user, db_session
):
    """Signing in on a shared PC ends the earlier session first, even when
    the new sign-in is then refused as locked."""
    from app.services import auth_service
    from app.services.errors import TooManyAttemptsError

    signed_in = make_client(employee_user)
    token = signed_in.cookies["csc_session"]
    for _ in range(5):
        login(make_client(), employee_user.email)

    with pytest.raises(TooManyAttemptsError):
        auth_service.login(db_session, employee_user.email, WRONG, previous_token=token)
    db_session.rollback()  # what get_db does after an error

    assert signed_in.get("/api/v1/auth/me").status_code == 401


def test_cleanup_stops_at_a_batch_and_carries_on(
    anon_client, db_session, monkeypatch, no_cleanup_today
):
    for i in range(3):
        login(anon_client, f"old{i}@example.com")
    db_session.execute(
        update(LoginFailure).values(created_at=func.now() - timedelta(days=2))
    )
    db_session.flush()
    monkeypatch.setattr(cleanup_service, "BATCH", 2)

    cleanup_service.run_daily(db_session)
    db_session.flush()

    assert db_session.scalar(select(func.count()).select_from(LoginFailure)) == 1
    audit = json.loads(actions(db_session, "data_cleanup")[-1].details)
    assert audit["login_failures"] == 2
    assert audit["finished"] is False


def test_cli_unlocks_an_email_and_an_address(
    anon_client, make_client, employee_user, db_session, monkeypatch
):
    """Review S3: a way back in when every admin is locked out."""
    from contextlib import contextmanager

    from app import cli

    @contextmanager
    def same_session(*_args, **_kwargs):
        yield db_session

    monkeypatch.setattr(cli, "SessionLocal", same_session)
    monkeypatch.setattr(cli, "get_engine", lambda: None)
    monkeypatch.setattr(get_settings(), "login_max_failures_per_ip", 6)
    attacker = client_from(make_client, "203.0.113.11")
    for _ in range(5):
        login(attacker, employee_user.email)  # locks the email
    login(attacker, "someone.else@example.com")  # sixth: locks the address
    assert login(attacker, employee_user.email, TEST_PASSWORD).status_code == 429

    assert cli.main(["unlock-login", "--email", employee_user.email.upper()]) == 0
    assert login(attacker, employee_user.email, TEST_PASSWORD).status_code == 429
    assert cli.main(["unlock-login", "--address", "::ffff:203.0.113.11"]) == 0
    assert login(attacker, employee_user.email, TEST_PASSWORD).status_code == 200

    audits = [json.loads(a.details) for a in actions(db_session, "login_unlocked")]
    assert audits[0]["via"] == "cli" and audits[0]["failures_cleared"] == 5
    assert audits[1]["address"] == "203.0.113.11"


def test_cli_unlock_needs_a_target_and_a_real_address(capsys):
    from app import cli

    assert cli.main(["unlock-login"]) == 1
    assert cli.main(["unlock-login", "--address", "not-an-ip"]) == 1


@pytest.mark.parametrize("value", ["prod", "staging", ""])
def test_unknown_app_env_is_refused(value):
    """Review O4: a typo must not quietly skip the production checks."""
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="APP_ENV must be one of"):
        Settings(app_env=value)


def test_known_app_env_values():
    assert Settings(app_env="Test").app_env == "test"
    assert not Settings(app_env="development").is_production


def test_failures_spread_over_addresses_are_not_shown_as_a_lock(
    client, make_client, employee_user
):
    """Five failures from two addresses lock neither address (under 5
    each) nor the email (under 20): the Users list must not say locked."""
    for address, tries in (("198.51.100.50", 3), ("198.51.100.51", 2)):
        other = client_from(make_client, address)
        for _ in range(tries):
            login(other, employee_user.email)
    row = client.get(f"/api/v1/users/{employee_user.id}").json()
    assert row["login_locked_until"] is None
    office = client_from(make_client, "198.51.100.52")
    assert login(office, employee_user.email, TEST_PASSWORD).status_code == 200


# ---------- review of the per-address change (2026-12-01) ----------


def test_staff_signing_in_does_not_reset_the_attackers_count(
    make_client, employee_user
):
    """Review S1: a success used to clear the email's failures everywhere,
    giving a locked-out attacker five fresh guesses each time."""
    attacker = client_from(make_client, "203.0.113.60")
    office = client_from(make_client, "198.51.100.60")
    for _ in range(4):
        login(attacker, employee_user.email)
    assert login(office, employee_user.email, TEST_PASSWORD).status_code == 200
    assert login(attacker, employee_user.email).status_code == 401  # fifth
    assert login(attacker, employee_user.email, TEST_PASSWORD).status_code == 429
    assert login(office, employee_user.email, TEST_PASSWORD).status_code == 200
    assert login(attacker, employee_user.email, TEST_PASSWORD).status_code == 429


def test_own_mistakes_are_forgotten_after_signing_in(make_client, employee_user):
    desk = client_from(make_client, "198.51.100.61")
    for _ in range(4):
        login(desk, employee_user.email)
    assert login(desk, employee_user.email, TEST_PASSWORD).status_code == 200
    for _ in range(4):
        assert login(desk, employee_user.email).status_code == 401
    assert login(desk, employee_user.email, TEST_PASSWORD).status_code == 200


def test_an_address_unlock_leaves_no_false_locks(
    client, make_client, employee_user, db_session, monkeypatch
):
    """Review S2: cleared addresses used to join the 'no address' group."""
    from contextlib import contextmanager

    from app import cli

    @contextmanager
    def same_session(*_a, **_k):
        yield db_session

    monkeypatch.setattr(cli, "SessionLocal", same_session)
    monkeypatch.setattr(cli, "get_engine", lambda: None)
    desk = client_from(make_client, "198.51.100.62")
    for _ in range(5):
        login(desk, employee_user.email)
    assert cli.main(["unlock-login", "--address", "198.51.100.62"]) == 0

    row = client.get(f"/api/v1/users/{employee_user.id}").json()
    assert row["login_locked_until"] is None
    no_address = make_client()  # the test client's host is not an IP
    assert login(no_address, employee_user.email, TEST_PASSWORD).status_code == 200


def test_the_no_address_group_and_real_addresses_are_separate(
    make_client, employee_user
):
    """Review T1."""
    real = client_from(make_client, "198.51.100.63")
    no_address = make_client()
    for _ in range(5):
        login(real, employee_user.email)
    assert login(no_address, employee_user.email, TEST_PASSWORD).status_code == 200
    for _ in range(5):
        login(no_address, employee_user.email)
    other_real = client_from(make_client, "198.51.100.64")
    assert login(other_real, employee_user.email, TEST_PASSWORD).status_code == 200


def test_users_list_shows_the_later_of_two_locks(
    client, employee_user, db_session, monkeypatch
):
    """Review T2: a pair lock ending in ~5 minutes and an email-wide lock
    ending in ~15: the list shows the later end. Rows are written directly:
    through sign-ins, the first lock would stop the rest being counted."""
    from datetime import datetime

    from sqlalchemy import insert

    monkeypatch.setattr(get_settings(), "login_max_failures_per_email", 8)
    key = employee_user.email.lower()
    now = db_session.scalar(select(func.now()))
    rows = [
        {
            "email_key": key,
            "client_ip": "198.51.100.65",
            "created_at": now - timedelta(minutes=10),
        }
        for _ in range(5)
    ] + [
        {"email_key": key, "client_ip": address, "created_at": now}
        for address, tries in (
            ("198.51.100.66", 3),
            ("198.51.100.67", 3),
            ("198.51.100.68", 2),
        )
        for _ in range(tries)
    ]
    db_session.execute(insert(LoginFailure), rows)
    db_session.flush()

    shown = client.get(f"/api/v1/users/{employee_user.id}").json()["login_locked_until"]

    remaining = datetime.fromisoformat(shown) - now
    assert remaining > timedelta(minutes=14)
