"""Each request waits its turn before it takes anything (audit, 29 Dec 2026).

A signed-in request holds one database connection from the sign-in check to
its answer, and needs a thread for each step in between. When many came at
once (five people opening a page full of pictures), some held a connection
and waited for a thread while others held every thread and waited for a
connection: nothing moved for 30 seconds, then most failed.

So at most ``AT_ONCE`` requests are inside the app at a time (per process),
fewer than there are connections; the others wait here, holding nothing, and
start in the order they came. Requests take milliseconds, so nobody notices.

The answer is handed on only after the request has given its turn (and its
connection) back: someone on a slow line never keeps others waiting.

Health checks do not wait: they must answer when the app is busy.
"""

import asyncio
from weakref import WeakKeyDictionary

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.db.session import CONNECTIONS

# A few connections stay free for the health check.
AT_ONCE = CONNECTIONS - 3
# Only when the database itself is stuck: better an honest answer.
LONGEST_WAIT_SECONDS = 30.0
BUSY = b'{"detail":"The server is busy. Please try again in a moment."}'
HEALTH_PATHS = ("/health/", "/api/v1/health")


async def _send_busy(send: Send) -> None:
    await send(
        {
            "type": "http.response.start",
            "status": 503,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(BUSY)).encode()),
                (b"retry-after", b"5"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": BUSY})


class Places:
    """A number of places, taken in the order people came. One set for each
    event loop: an asyncio semaphore belongs to the loop it waits in."""

    def __init__(self, count: int) -> None:
        self.count = count
        self._by_loop: WeakKeyDictionary[
            asyncio.AbstractEventLoop, asyncio.Semaphore
        ] = WeakKeyDictionary()

    def here(self) -> asyncio.Semaphore:
        loop = asyncio.get_running_loop()
        places = self._by_loop.get(loop)
        if places is None:
            places = self._by_loop[loop] = asyncio.Semaphore(self.count)
        return places


class RequestTurns:
    def __init__(
        self,
        app: ASGIApp,
        at_once: int = AT_ONCE,
        longest_wait: float = LONGEST_WAIT_SECONDS,
    ) -> None:
        self.app = app
        self.places = Places(at_once)
        self.longest_wait = longest_wait

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"].startswith(HEALTH_PATHS):
            await self.app(scope, receive, send)
            return
        place = self.places.here()
        try:
            await asyncio.wait_for(place.acquire(), self.longest_wait)
        except TimeoutError:
            await _send_busy(send)
            return
        answer: list[Message] = []

        async def keep(message: Message) -> None:
            answer.append(message)

        try:
            await self.app(scope, receive, keep)
        finally:
            place.release()
        for message in answer:
            await send(message)
