"""Each request waits its turn (audit, 29 Dec 2026: five people opening a
page of pictures at the same time stopped the app for 30 seconds)."""

import asyncio
import time

import httpx
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from app.core import turns
from app.core.security import hash_password
from app.core.turns import AT_ONCE, RequestTurns
from app.db import session as dbs
from app.main import app
from app.models import User

OK = [
    {"type": "http.response.start", "status": 200, "headers": []},
    {"type": "http.response.body", "body": b"ok"},
]


async def nothing():
    return {"type": "http.request", "body": b"", "more_body": False}


def scope(path="/api/v1/jobs"):
    return {"type": "http", "method": "GET", "path": path, "headers": []}


class Work:
    """An app that is busy for a moment and counts who is inside."""

    def __init__(self, seconds=0.01):
        self.seconds = seconds
        self.inside = self.most = 0
        self.order = []

    async def __call__(self, scope, receive, send):
        self.order.append(scope.get("n"))
        self.inside += 1
        self.most = max(self.most, self.inside)
        await asyncio.sleep(self.seconds)
        self.inside -= 1
        for message in OK:
            await send(message)


async def ask(middleware, answers, **extra):
    got = []

    async def send(message):
        got.append(message)

    await middleware({**scope(), **extra}, nothing, send)
    answers.append(got)


def test_fewer_requests_than_connections_are_inside():
    assert 0 < AT_ONCE < dbs.CONNECTIONS


def test_only_so_many_are_inside_and_all_are_answered_in_order():
    work, answers = Work(), []
    middleware = RequestTurns(work, at_once=3)

    async def run():
        await asyncio.gather(*(ask(middleware, answers, n=n) for n in range(20)))

    asyncio.run(run())
    assert work.most == 3
    assert work.order == list(range(20))
    assert answers == [OK] * 20


def test_someone_on_a_slow_line_keeps_nobody_waiting():
    middleware = RequestTurns(Work(0), at_once=1)
    answers = []

    async def run():
        received = asyncio.Event()

        async def slow_line(message):
            await received.wait()  # takes the answer only much later

        slow = asyncio.create_task(middleware(scope(), nothing, slow_line))
        await asyncio.sleep(0.01)
        await asyncio.wait_for(ask(middleware, answers), 1)
        received.set()
        await slow

    asyncio.run(run())
    assert answers == [OK]


def test_a_failing_request_gives_its_turn_back():
    async def broken(scope, receive, send):
        raise RuntimeError("no")

    middleware = RequestTurns(broken, at_once=1)

    async def run():
        for _ in range(3):
            with pytest.raises(RuntimeError):
                await asyncio.wait_for(middleware(scope(), nothing, nothing), 1)

    asyncio.run(run())


def test_waiting_too_long_gets_an_honest_answer_and_health_never_waits():
    work, answers = Work(0.3), []
    middleware = RequestTurns(work, at_once=1, longest_wait=0.05)

    async def run():
        first = asyncio.create_task(ask(middleware, []))
        await asyncio.sleep(0.01)
        await ask(middleware, answers)
        # Inside although the only place is taken.
        for path in ("/health/ready", "/api/v1/health"):
            await ask(middleware, answers, path=path)
        await first

    asyncio.run(run())
    assert work.most == 2  # a health check beside the first request
    busy, *healthy = answers
    assert busy[0]["status"] == 503
    assert dict(busy[0]["headers"])[b"retry-after"] == b"5"
    assert busy[1]["body"] == turns.BUSY
    assert healthy == [OK, OK]


@pytest.fixture
def signed_in_user(test_engine, monkeypatch):
    """A saved user, and the app on its own small set of connections."""

    def clean():
        with test_engine.begin() as conn:
            conn.execute(
                text(
                    "TRUNCATE audit_logs, user_sessions, users RESTART IDENTITY CASCADE"
                )
            )

    clean()
    with Session(test_engine) as session:
        session.add(
            User(
                name="Busy Admin",
                email="busy@example.com",
                password_hash=hash_password("correct-horse-battery"),
                role="admin",
            )
        )
        session.commit()
    engine = create_engine(
        test_engine.url,
        pool_size=dbs.POOL_SIZE,
        max_overflow=dbs.MAX_OVERFLOW,
        pool_timeout=5,
    )
    monkeypatch.setattr(dbs, "get_engine", lambda: engine)
    try:
        yield "busy@example.com"
    finally:
        engine.dispose()
        clean()


def test_a_rush_of_signed_in_requests_is_answered_quickly(signed_in_user):
    """The real app and database: this took 5 s (30 s on the server) and
    mostly failed when requests did not wait their turn."""

    async def run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test", timeout=60
        ) as client:
            signed_in = await client.post(
                "/api/v1/auth/login",
                json={"email": signed_in_user, "password": "correct-horse-battery"},
            )
            assert signed_in.status_code == 200, signed_in.text
            start = time.monotonic()
            answers = await asyncio.gather(
                *(client.get("/api/v1/customers") for _ in range(150))
            )
            return [a.status_code for a in answers], time.monotonic() - start

    statuses, seconds = asyncio.run(run())
    assert statuses == [200] * 150
    assert seconds < 5
