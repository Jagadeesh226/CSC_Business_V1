"""One log line per request, a request id, and a safe answer when
something breaks (Phase 6.7 step 7.1).

- The request id comes from an incoming X-Request-ID when it looks like an
  id (the HTTPS proxy may set one), otherwise a new one; it is sent back as
  X-Request-ID and attached to every log line written for the request.
- The request line has the method, the path without its query string (a
  search can hold a name or a phone number), the status, the duration and
  the signed-in user's id.
- An unexpected error is logged with its traceback (masked) and answered
  with a plain 500 that quotes the request id, so staff can report it.
"""

import json
import logging
import re
import time
import uuid

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core import logging as app_logging

log = logging.getLogger("app.request")
_VALID_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")
QUIET_PATHS = ("/health/live", "/api/v1/health")


def _incoming_id(scope: Scope) -> str | None:
    for name, value in scope.get("headers", []):
        if name == b"x-request-id":
            text = value.decode("latin-1")
            return text if _VALID_ID.match(text) else None
    return None


class RequestContext:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request_id = _incoming_id(scope) or uuid.uuid4().hex
        token = app_logging.bind(request_id=request_id)
        started = time.perf_counter()
        state = {"status": 500, "started": False}

        async def send_with_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                state["status"] = message["status"]
                state["started"] = True
                message.setdefault("headers", [])
                message["headers"] = [
                    *message["headers"],
                    (b"x-request-id", request_id.encode()),
                ]
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        except Exception:
            log.exception("Unhandled error")
            if not state["started"]:
                await self._server_error(send_with_id, request_id)
        finally:
            self._log_request(scope, state["status"], started)
            app_logging.unbind(token)

    @staticmethod
    async def _server_error(send: Send, request_id: str) -> None:
        body = json.dumps(
            {
                "detail": "Something went wrong on the server. "
                f"Please try again; if it keeps happening, quote reference {request_id}."
            }
        ).encode()
        await send(
            {
                "type": "http.response.start",
                "status": 500,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})

    @staticmethod
    def _log_request(scope: Scope, status: int, started: float) -> None:
        path = scope.get("path", "")
        level = (
            logging.ERROR
            if status >= 500
            else logging.DEBUG
            if path in QUIET_PATHS or path.startswith("/api/v1/health")
            else logging.INFO
        )
        log.log(
            level,
            "%s %s %s",
            scope.get("method", ""),
            path,
            status,
            extra={
                "method": scope.get("method", ""),
                "path": path,
                "status": status,
                "duration_ms": round((time.perf_counter() - started) * 1000, 1),
            },
        )
