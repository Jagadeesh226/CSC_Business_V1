"""Cap the size of every request before anything else reads it.

FastAPI reads the whole body (spooling files to disk) before it runs the
sign-in dependency, so without this an anonymous client could make the
server receive and store a body of any size. This ASGI middleware rejects a
declared Content-Length over the limit at once, and otherwise reads the body
with a running count, answering 413 as soon as the limit is crossed.
Accepted bodies are replayed to the app unchanged.

- Files (documents, document reads, added pages, customers' pictures): 10 MB.
- Catalogue logos (PUT .../logo): 2 MB.
- Everything else, i.e. ordinary JSON: 1 MB (audit, 29 Dec 2026: only some of
  the file routes were covered, and no JSON). A new route that takes files
  must be added here; a test checks that none is forgotten.

Bodies wait in memory, so only a few files are received from one address at
the same time, and a sender that goes quiet is let go. The count is for each
address: a stranger who sends slowly on purpose never holds up the shop.

The web server has a limit too (infra/Caddyfile), for requests that never
get this far.
"""

import asyncio
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from weakref import WeakKeyDictionary

from starlette.types import ASGIApp, Message, Receive, Scope, Send

UPLOAD_PATHS = re.compile(
    r"^/api/v1/(customers/\d+/documents|documents/\d+/(versions|pages)"
    r"|document-reads)/?$"
)
# The 10 MB file limit plus room for multipart headers and form fields.
MAX_UPLOAD_BODY = 10 * 1024 * 1024 + 256 * 1024
UPLOAD_TOO_LARGE = b'{"detail":"Files can be at most 10 MB."}'

PHOTO_PATHS = re.compile(r"^/api/v1/customers/\d+/photo/?$")
PHOTO_TOO_LARGE = b'{"detail":"Pictures can be at most 10 MB."}'

# Catalogue logos (PUT, admin only): 2 MB plus room for multipart headers.
LOGO_PATHS = re.compile(r"^/api/v1/(service-categories|services)/\d+/logo/?$")
MAX_LOGO_BODY = 2 * 1024 * 1024 + 64 * 1024
LOGO_TOO_LARGE = b'{"detail":"Logos can be at most 2 MB."}'

# Ordinary requests: the longest text fields together are far below this.
MAX_BODY = 1024 * 1024
BODY_TOO_LARGE = b'{"detail":"That is too much to send at once."}'
WITH_A_BODY = frozenset({"POST", "PUT", "PATCH", "DELETE"})

FILES_AT_ONCE = 10
QUIET_SECONDS = 60.0
WENT_QUIET = b'{"detail":"The connection was too slow. Please try again."}'


class PlacesByAddress:
    """A number of places for each address, kept only while in use. One set
    for each event loop, as an asyncio semaphore belongs to its loop."""

    def __init__(self, count: int) -> None:
        self.count = count
        self._by_loop: WeakKeyDictionary[
            asyncio.AbstractEventLoop, dict[str, tuple[asyncio.Semaphore, list]]
        ] = WeakKeyDictionary()

    @asynccontextmanager
    async def take(self, address: str) -> AsyncIterator[None]:
        here = self._by_loop.setdefault(asyncio.get_running_loop(), {})
        places, people = here.setdefault(address, (asyncio.Semaphore(self.count), []))
        people.append(None)
        try:
            async with places:
                yield
        finally:
            people.pop()
            if not people:
                del here[address]


async def _refuse(send: Send, body: bytes, status: int = 413) -> None:
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
                (b"connection", b"close"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


class UploadBodyLimit:
    def __init__(
        self,
        app: ASGIApp,
        max_body: int = MAX_UPLOAD_BODY,
        quiet: float = QUIET_SECONDS,
    ) -> None:
        self.app = app
        self.max_body = max_body
        self.quiet = quiet
        self.files = PlacesByAddress(FILES_AT_ONCE)

    def _limit(self, scope: Scope) -> tuple[int, bytes] | None:
        if scope["type"] != "http" or scope["method"] not in WITH_A_BODY:
            return None
        if scope["method"] == "POST" and UPLOAD_PATHS.match(scope["path"]):
            return self.max_body, UPLOAD_TOO_LARGE
        if scope["method"] == "PUT" and LOGO_PATHS.match(scope["path"]):
            return MAX_LOGO_BODY, LOGO_TOO_LARGE
        if scope["method"] == "PUT" and PHOTO_PATHS.match(scope["path"]):
            return self.max_body, PHOTO_TOO_LARGE
        return MAX_BODY, BODY_TOO_LARGE

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        limit = self._limit(scope)
        if limit is None:
            await self.app(scope, receive, send)
            return
        max_body, too_large = limit

        for name, value in scope["headers"]:
            if name == b"content-length":
                try:
                    if int(value) > max_body:
                        await _refuse(send, too_large)
                        return
                except ValueError:
                    pass

        if max_body > MAX_BODY:
            # The proxy's word for who is asking (see app/serve.py).
            client = scope.get("client")
            async with self.files.take(client[0] if client else ""):
                body = await self._read(receive, send, max_body, too_large)
        else:
            body = await self._read(receive, send, max_body, too_large)
        if body is None:
            return

        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if not replayed:
                replayed = True
                return {
                    "type": "http.request",
                    "body": body,
                    "more_body": False,
                }
            return await receive()

        await self.app(scope, replay, send)

    async def _read(
        self, receive: Receive, send: Send, max_body: int, too_large: bytes
    ) -> bytes | None:
        """The whole body; None when it was refused or the client went away."""
        chunks: list[bytes] = []
        total = 0
        while True:
            try:
                message = await asyncio.wait_for(receive(), self.quiet)
            except TimeoutError:
                await _refuse(send, WENT_QUIET, status=408)
                return None
            if message["type"] != "http.request":
                return None  # client went away
            chunk = message.get("body", b"")
            total += len(chunk)
            if total > max_body:
                await _refuse(send, too_large)
                return None
            chunks.append(chunk)
            if not message.get("more_body", False):
                return b"".join(chunks)
