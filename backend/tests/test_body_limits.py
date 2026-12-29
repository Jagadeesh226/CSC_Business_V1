"""No request may be larger than it needs to be, signed in or not (audit,
29 Dec 2026: strangers could send files of any size to some addresses)."""

import asyncio
import re

import pytest

from app.core import body_limit
from app.core.body_limit import MAX_BODY, MAX_LOGO_BODY, MAX_UPLOAD_BODY
from app.main import app

FILES = [
    ("POST", "/api/v1/customers/1/documents"),
    ("POST", "/api/v1/documents/1/versions"),
    ("POST", "/api/v1/documents/1/pages"),
    ("POST", "/api/v1/document-reads"),
    ("PUT", "/api/v1/customers/1/photo"),
]
LOGOS = [
    ("PUT", "/api/v1/services/1/logo"),
    ("PUT", "/api/v1/service-categories/1/logo"),
]
JSON = [
    ("POST", "/api/v1/auth/login"),
    ("POST", "/api/v1/customers"),
    ("PATCH", "/api/v1/customers/1"),
    ("PUT", "/api/v1/birthdays/greeting"),
    ("DELETE", "/api/v1/customers/1/photo"),
    ("POST", "/no/such/page"),
]


def ask(method, path, chunks, *, headers=(), quiet=60.0):
    """What the app received (None: never reached) and the refusal."""
    reached, sent = [], []

    async def inner(scope, receive, send):
        reached.append((await receive())["body"])

    async def send(message):
        sent.append(message)

    left = iter(chunks)

    async def receive():
        chunk = next(left, None)
        if chunk is None:
            await asyncio.sleep(60)  # a sender that has gone quiet
        body, more = chunk
        return {"type": "http.request", "body": body, "more_body": more}

    scope = {"type": "http", "method": method, "path": path, "headers": list(headers)}
    limit = body_limit.UploadBodyLimit(inner, quiet=quiet)
    asyncio.run(limit(scope, receive, send))
    return (reached or [None])[0], sent[0]["status"] if sent else None


@pytest.mark.parametrize(
    "method, path, most",
    [(*r, MAX_UPLOAD_BODY) for r in FILES]
    + [(*r, MAX_LOGO_BODY) for r in LOGOS]
    + [(*r, MAX_BODY) for r in JSON],
)
def test_every_address_has_a_limit(method, path, most):
    exactly = [(b"a" * most, False)]
    assert ask(method, path, exactly) == (b"a" * most, None)
    # Counted as it arrives, whatever the sender says about the size.
    too_much = [(b"a" * most, True), (b"b", False)]
    assert ask(method, path, too_much) == (None, 413)
    # Said beforehand: refused before anything is received.
    declared = [(b"content-length", str(most + 1).encode())]
    assert ask(method, path, [], headers=declared) == (None, 413)


def test_a_sender_that_goes_quiet_is_let_go():
    half = [(b"half of a file", True)]
    assert ask(*FILES[0], half, quiet=0.05) == (None, 408)


def test_a_slow_stranger_never_holds_up_the_others():
    async def story():
        reached = []

        async def inner(scope, receive, send):
            reached.append(scope["client"][0])

        async def send(message):
            raise AssertionError(message)

        async def drip():
            await asyncio.sleep(60)

        async def whole():
            return {"type": "http.request", "body": b"scan", "more_body": False}

        limit = body_limit.UploadBodyLimit(inner)

        def upload(address, receive):
            method, path = FILES[0]
            scope = {"type": "http", "method": method, "path": path, "headers": []}
            return limit({**scope, "client": (address, 1)}, receive, send)

        slow = [
            asyncio.create_task(upload("203.0.113.9", drip))
            for _ in range(body_limit.FILES_AT_ONCE)
        ]
        await asyncio.sleep(0)
        # Everybody else sends as if nothing was going on.
        await asyncio.wait_for(upload("198.51.100.7", whole), 1)
        # One more from the slow address waits, and gets its turn.
        waiting = asyncio.create_task(upload("203.0.113.9", whole))
        await asyncio.sleep(0.01)
        assert reached == ["198.51.100.7"]
        slow[0].cancel()
        await asyncio.wait_for(waiting, 1)
        assert reached == ["198.51.100.7", "203.0.113.9"]
        for task in slow:
            task.cancel()
        await asyncio.gather(*slow, return_exceptions=True)
        # Nothing is remembered about anyone who has left.
        assert list(limit.files._by_loop.values()) == [{}]

    asyncio.run(story())


def test_a_sender_who_leaves_reaches_nothing():
    sent = []

    async def inner(scope, receive, send):
        raise AssertionError("reached")

    async def receive():
        return {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": FILES[0][1], "headers": []}
    asyncio.run(body_limit.UploadBodyLimit(inner)(scope, receive, send))
    assert sent == []


def test_no_route_that_takes_files_is_forgotten():
    """A new upload route must be added to body_limit.py: it would refuse
    anything over 1 MB there."""
    taking_files = {
        (method.upper(), re.sub(r"\{\w+\}", "1", path))
        for path, methods in app.openapi()["paths"].items()
        for method, operation in methods.items()
        if "multipart/form-data" in operation.get("requestBody", {}).get("content", {})
    }
    assert taking_files == set(FILES + LOGOS)


def test_strangers_cannot_send_large_bodies(anon_client):
    big = b"a" * (MAX_UPLOAD_BODY + 1)
    for method, path in FILES + LOGOS + JSON:
        assert anon_client.request(method, path, content=big).status_code == 413, path
