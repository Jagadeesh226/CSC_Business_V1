"""Phase 6.7 step 7.4: the production entrypoint."""

from app import serve


def test_defaults_are_safe_behind_the_proxy(monkeypatch):
    for name in ("HOST", "PORT", "WEB_CONCURRENCY", "FORWARDED_ALLOW_IPS"):
        monkeypatch.delenv(name, raising=False)
    opts = serve.options()
    assert opts["proxy_headers"] is True
    # Only the local machine is trusted to say who the client is.
    assert opts["forwarded_allow_ips"] == "127.0.0.1"
    assert opts["access_log"] is False
    assert opts["log_config"] is None
    assert opts["server_header"] is False
    assert (opts["host"], opts["port"], opts["workers"]) == ("0.0.0.0", 8000, 2)


def test_settings_come_from_the_environment(monkeypatch):
    monkeypatch.setenv("PORT", "9000")
    monkeypatch.setenv("WEB_CONCURRENCY", "3")
    monkeypatch.setenv("FORWARDED_ALLOW_IPS", "172.30.0.0/24")
    opts = serve.options()
    assert (opts["port"], opts["workers"]) == (9000, 3)
    assert opts["forwarded_allow_ips"] == "172.30.0.0/24"


def test_main_sets_up_logging_before_starting(monkeypatch):
    calls = []
    monkeypatch.setattr(serve, "configure_logging", lambda *a: calls.append(("log", a)))
    monkeypatch.setattr(
        serve.uvicorn, "run", lambda app, **kw: calls.append(("run", app, kw))
    )
    serve.main()
    assert calls[0][0] == "log"
    assert calls[1][:2] == ("run", "app.main:app")
    assert calls[1][2]["proxy_headers"] is True
