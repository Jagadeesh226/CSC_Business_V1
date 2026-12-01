"""Phase 6.7 step 7.1: structured logs, request ids, masking and the safe
500 answer."""

import json
import logging

import pytest
from pydantic import ValidationError

from app.core import logging as app_logging
from app.core.config import Settings
from app.core.logging import JsonFormatter, TextFormatter, configure_logging, redact

# ---------- masking ----------


@pytest.mark.parametrize(
    "raw,masked",
    [
        ("Aadhaar 234567890123 read", "Aadhaar [aadhaar] read"),
        ("Aadhaar 2345 6789 0123 read", "Aadhaar [aadhaar] read"),
        ("Aadhaar 2345-6789-0123 read", "Aadhaar [aadhaar] read"),
        ("PAN ABCDE1234F seen", "PAN [pan] seen"),
        ("pan abcde1234f seen", "pan [pan] seen"),
        ("call 9876543210 now", "call [mobile] now"),
        ("call +91 98765 43210 now", "call [mobile] now"),
        ("call 09876543210 now", "call [mobile] now"),
        ("mail ravi.k+crm@example.co.in now", "mail [email] now"),
        ("chassis MA1TA2BC3DE456789 ok", "chassis [chassis] ok"),
        ("password=hunter2-secret x", "password=[redacted] x"),
        ('{"password": "hunter2"}', '{"password": "[redacted]"}'),
        ("csc_session=abcDEF123; path=/", "csc_session=[redacted]; path=/"),
        ("Cookie: csc_csrf=xyz", "Cookie: [redacted]"),
        ("X-CSRF-Token: abc123", "X-CSRF-Token: [redacted]"),
        ("Authorization: Bearer abc.def-ghi", "Authorization: [redacted] [redacted]"),
        ("token abc.def-ghi Bearer xyz", "token abc.def-ghi Bearer [redacted]"),
        ("api_key: sk_live_123", "api_key: [redacted]"),
    ],
)
def test_sensitive_values_are_masked(raw, masked):
    assert redact(raw) == masked


@pytest.mark.parametrize(
    "text",
    [
        "Receipt RCP-2026-000001 printed",
        "Job CSC-2026-000123 moved to submitted",
        "Paid 1000.00 on 2026-12-01",
        "Task 4512 (ocr_document) succeeded.",
        "request a3f1c2d4e5b6478890abcdef01234567",
        "Vehicle GA01AB1234 looked up",
        "GET /api/v1/jobs/42 200",
        "ref 22d518393474659874a0bcf1c2d3e4f5",
    ],
)
def test_ordinary_text_is_left_alone(text):
    assert redact(text) == text


# ---------- formatters ----------


def record(msg, *args, exc_info=None, **extra):
    r = logging.LogRecord("app.test", logging.INFO, __file__, 1, msg, args, exc_info)
    for k, v in extra.items():
        setattr(r, k, v)
    return r


def test_json_lines_carry_context_extras_and_masked_exceptions():
    token = app_logging.bind(request_id="req-12345678")
    app_logging.add_context(user_id=7)
    try:
        try:
            raise ValueError("bad PAN ABCDE1234F")
        except ValueError:
            import sys

            line = JsonFormatter().format(
                record(
                    "Customer %s phone %s",
                    "Ravi",
                    "9876543210",
                    exc_info=sys.exc_info(),
                    status=500,
                    note="aadhaar 234567890123",
                )
            )
    finally:
        app_logging.unbind(token)

    entry = json.loads(line)
    assert entry["level"] == "INFO"
    assert entry["logger"] == "app.test"
    assert entry["message"] == "Customer Ravi phone [mobile]"
    assert entry["request_id"] == "req-12345678"
    assert entry["user_id"] == 7
    assert entry["status"] == 500
    assert entry["note"] == "aadhaar [aadhaar]"
    assert "ABCDE1234F" not in entry["exception"]
    assert "[pan]" in entry["exception"]
    assert entry["time"].endswith("+00:00")


def test_text_lines_are_masked_and_carry_context():
    token = app_logging.bind(task_id=9)
    try:
        line = TextFormatter().format(record("mail %s", "a@example.com", path="/x"))
    finally:
        app_logging.unbind(token)
    assert "a@example.com" not in line
    assert line.endswith("mail [email] task_id=9 path=/x")


def test_context_outside_a_request_is_empty():
    assert app_logging.current_context() == {}
    app_logging.add_context(user_id=1)  # no request: ignored
    assert app_logging.current_context() == {}


def test_configure_logging_sends_everything_through_one_formatter():
    root = logging.getLogger()
    saved = (root.handlers[:], root.level)
    access = logging.getLogger("uvicorn.access")
    try:
        configure_logging("json", "warning")
        assert isinstance(root.handlers[0].formatter, JsonFormatter)
        assert root.level == logging.WARNING
        assert access.disabled
        assert logging.getLogger("uvicorn.error").propagate
        configure_logging("text")
        assert isinstance(root.handlers[0].formatter, TextFormatter)
    finally:
        root.handlers, _ = saved[0], root.setLevel(saved[1])
        access.disabled = False


# ---------- settings ----------


def test_log_format_defaults_by_environment():
    assert Settings(app_env="production").effective_log_format == "json"
    assert Settings(app_env="development").effective_log_format == "text"
    assert (
        Settings(app_env="development", log_format="JSON").effective_log_format
        == "json"
    )


@pytest.mark.parametrize("field,value", [("log_format", "xml"), ("log_level", "loud")])
def test_unknown_log_settings_are_refused(field, value):
    with pytest.raises(ValidationError):
        Settings(**{field: value})


# ---------- requests ----------


def request_lines(caplog):
    return [r for r in caplog.records if r.name == "app.request"]


def test_every_response_carries_a_request_id(anon_client):
    first = anon_client.get("/api/v1/auth/me").headers["X-Request-ID"]
    second = anon_client.get("/api/v1/auth/me").headers["X-Request-ID"]
    assert len(first) == 32 and first != second


def test_a_proxy_request_id_is_kept_and_junk_is_replaced(anon_client):
    kept = anon_client.get("/api/v1/health", headers={"X-Request-ID": "caddy-abc12345"})
    assert kept.headers["X-Request-ID"] == "caddy-abc12345"
    junk = anon_client.get("/api/v1/health", headers={"X-Request-ID": "x y\nz"})
    assert junk.headers["X-Request-ID"] != "x y\nz"
    assert len(junk.headers["X-Request-ID"]) == 32


def test_request_line_has_path_status_user_and_no_query(client, admin_user, caplog):
    caplog.set_level(logging.INFO, logger="app.request")
    response = client.get("/api/v1/customers?search=9876543210")
    assert response.status_code == 200

    line = request_lines(caplog)[-1]
    assert line.path == "/api/v1/customers"
    assert line.method == "GET"
    assert line.status == 200
    assert line.duration_ms >= 0
    assert "9876543210" not in line.getMessage()
    entry = json.loads(JsonFormatter().format(line))
    assert "search" not in json.dumps(entry)


def test_signed_in_user_id_reaches_the_request_log(client, admin_user, caplog):
    seen = {}
    from app.core import request_context

    original = request_context.RequestContext._log_request

    def spy(scope, status, started, **kwargs):
        seen.update(app_logging.current_context())
        original(scope, status, started, **kwargs)

    caplog.set_level(logging.INFO, logger="app.request")
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(request_context.RequestContext, "_log_request", staticmethod(spy))
        client.get("/api/v1/dashboard")
    assert seen["user_id"] == admin_user.id
    assert len(seen["request_id"]) == 32


def test_health_checks_are_logged_quietly(anon_client, caplog):
    caplog.set_level(logging.INFO, logger="app.request")
    anon_client.get("/health/live")
    anon_client.get("/api/v1/health")
    assert request_lines(caplog) == []


def test_unexpected_errors_get_a_safe_answer_and_a_masked_log(
    client, monkeypatch, caplog
):
    from app.services import dashboard_service

    def boom(*_a, **_k):
        raise RuntimeError("failed for Aadhaar 2345 6789 0123")

    monkeypatch.setattr(dashboard_service, "summary", boom)
    caplog.set_level(logging.INFO)

    response = client.get("/api/v1/dashboard")

    assert response.status_code == 500
    reference = response.headers["X-Request-ID"]
    assert response.json() == {
        "detail": "Something went wrong on the server. Please try again; "
        f"if it keeps happening, quote reference {reference}."
    }
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert "2345" not in response.text
    errors = [r for r in caplog.records if r.getMessage() == "Unhandled error"]
    assert len(errors) == 1
    formatted = JsonFormatter().format(errors[0])
    assert "2345 6789 0123" not in formatted
    assert "[aadhaar]" in formatted
    assert request_lines(caplog)[-1].status == 500


# ---------- worker ----------


def test_task_log_lines_name_the_task(monkeypatch):
    from app.workers import worker as worker_module
    from app.workers.registry import TaskInfo

    seen = {}

    def fake_run(self, spec, info, timeout):
        seen.update(app_logging.current_context())

    monkeypatch.setattr(worker_module.Worker, "_run_handler", fake_run)
    w = worker_module.Worker.__new__(worker_module.Worker)
    w._execute(
        None, TaskInfo(id=41, task_type="report_export", payload={}, attempt=2), 60
    )

    assert seen == {"task_id": 41, "task_type": "report_export", "attempt": 2}
    assert app_logging.current_context() == {}


# ---------- database errors ----------


def test_database_errors_do_not_carry_the_values_sent(monkeypatch):
    from app.db import session

    monkeypatch.setenv(
        "DATABASE_URL",
        "postgresql+psycopg://csc_test:csc_test_only@localhost:5433/csc_crm_test",
    )
    engine = session.get_engine.__wrapped__()
    try:
        assert engine.hide_parameters is True
    finally:
        engine.dispose()


def test_own_id_fields_are_not_garbled_and_colour_codes_are_dropped():
    """Found with the real server: a request id with 12 digits in a row was
    masked as an Aadhaar number, and uvicorn's colour copy was written."""
    token = app_logging.bind(request_id="22d518393474659874a0bcf1c2d3e4f5")
    try:
        entry = json.loads(
            JsonFormatter().format(
                record("started", color_message="\x1b[1mstarted\x1b[0m", status=200)
            )
        )
    finally:
        app_logging.unbind(token)
    assert entry["request_id"] == "22d518393474659874a0bcf1c2d3e4f5"
    assert "color_message" not in entry
    assert entry["status"] == 200


def test_free_text_fields_are_still_masked_even_if_named_like_ids():
    entry = json.loads(JsonFormatter().format(record("x", path="/c/9876543210")))
    assert entry["path"] == "/c/[mobile]"


# ---------- review fixes (2026-12-01) ----------


@pytest.mark.parametrize(
    "text",
    ["a" * 100_000, "a-" * 50_000, "x@" * 50_000, "password" * 12_000, "1 " * 50_000],
)
def test_masking_stays_fast_on_hostile_input(text):
    """Review B1: these used to take 10-26 seconds and froze the server."""
    import time

    started = time.perf_counter()
    redact(text, limit=10**9)
    assert time.perf_counter() - started < 0.2


def test_long_texts_are_cut_before_masking():
    assert redact("a" * 9_000).endswith("…[cut]")
    assert len(redact("a" * 9_000)) == 8_000 + len("…[cut]")


@pytest.mark.parametrize(
    "raw,masked",
    [
        ("scan_ABCDE1234F.pdf", "scan_[pan].pdf"),
        ("vin_MA1TA2BC3DE45678O.txt", "vin_[chassis].txt"),
        ("Authorization: Basic dXNlcjpwYXNz", "Authorization: [redacted] [redacted]"),
        ("input_value='234567890123'", "input_value='[redacted]'"),
        ("98 7654 3210", "[mobile]"),
        ("98765 43210", "[mobile]"),
        ("23456789 0123", "[aadhaar]"),
    ],
)
def test_review_masking_gaps_are_closed(raw, masked):
    assert redact(raw) == masked


def test_a_newline_cannot_forge_a_text_log_line():
    line = TextFormatter().format(
        record("GET %s", "/x\nINFO fake.logger admin signed in", path="/x\r\ny")
    )
    assert "\n" not in line
    assert "\\n" in line


def test_long_paths_are_cut_in_the_request_log(anon_client, caplog):
    caplog.set_level(logging.INFO, logger="app.request")
    anon_client.get("/api/v1/" + "a" * 5_000)
    assert len(request_lines(caplog)[-1].path) == 256


def test_the_safe_500_is_an_error_line_with_cors_headers(client, monkeypatch, caplog):
    from app.services import dashboard_service

    monkeypatch.setattr(
        dashboard_service,
        "summary",
        lambda *a, **k: (_ for _ in ()).throw(RuntimeError()),
    )
    caplog.set_level(logging.INFO, logger="app.request")
    response = client.get(
        "/api/v1/dashboard", headers={"Origin": "http://localhost:5173"}
    )
    assert response.status_code == 500
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert request_lines(caplog)[-1].levelno == logging.ERROR


async def _drive(app, scope_path="/x"):
    sent = []

    async def receive():
        return {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "GET", "path": scope_path, "headers": []}
    await app(scope, receive, send)
    return sent


def test_an_error_after_the_answer_started_is_logged_but_not_answered_twice(caplog):
    import asyncio

    from app.core.request_context import RequestContext

    async def half_answer(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        raise RuntimeError("stream broke")

    caplog.set_level(logging.INFO)
    sent = asyncio.run(_drive(RequestContext(half_answer)))

    assert [m["type"] for m in sent] == ["http.response.start"]
    line = request_lines(caplog)[-1]
    assert line.status == 200 and line.levelno == logging.ERROR


def test_a_client_that_left_before_any_answer_is_logged_as_499(caplog):
    import asyncio

    from app.core.request_context import RequestContext

    async def no_answer(scope, receive, send):
        return None

    caplog.set_level(logging.INFO, logger="app.request")
    asyncio.run(_drive(RequestContext(no_answer)))
    line = request_lines(caplog)[-1]
    assert line.status == 499 and line.levelno == logging.INFO


def test_the_api_sets_up_logging_when_it_starts(monkeypatch):
    from fastapi.testclient import TestClient

    from app import main

    calls = []
    monkeypatch.setattr(main, "configure_logging", lambda *a: calls.append(a))
    with TestClient(main.app):
        pass
    assert calls == [("text", "INFO")]


def test_the_worker_sets_up_logging_when_it_starts(monkeypatch):
    from app.core import logging as log_module
    from app.db import session
    from app.workers import worker as worker_module

    calls = []
    monkeypatch.setattr(log_module, "configure_logging", lambda *a: calls.append(a))
    monkeypatch.setattr(session, "get_engine", lambda: None)
    monkeypatch.setattr(worker_module.Worker, "run_forever", lambda self: None)
    monkeypatch.setattr(worker_module.signal, "signal", lambda *a: None)
    worker_module.main()
    assert calls == [("text", "INFO")]


def test_font_library_chatter_is_kept_out():
    root = logging.getLogger()
    saved = root.handlers[:], root.level
    try:
        configure_logging("json")
        assert logging.getLogger("fontTools").level == logging.WARNING
    finally:
        root.handlers = saved[0]
        root.setLevel(saved[1])
        logging.getLogger("uvicorn.access").disabled = False
