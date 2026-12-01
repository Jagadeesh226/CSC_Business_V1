"""Structured logs (Phase 6.7 step 7.1).

Every log line is one JSON object in production (LOG_FORMAT=json, the
default when APP_ENV=production) or one readable line in development. Lines
written while a request or a background task is being handled carry its
``request_id``, ``user_id`` or ``task_id``.

Everything written goes through ``redact`` first, the message, the
exception text and every extra field, so an Aadhaar or PAN number, a mobile
number, an email, a chassis (VIN) number or a password/token/cookie value
that slips into a log line is masked. Engine numbers have no fixed shape
and cannot be recognised: code must never log them (it does not today).
"""

import json
import logging
import re
import sys
from contextvars import ContextVar
from datetime import UTC, datetime

# The context is a dict shared by reference: FastAPI runs sync dependencies
# in a copied context, so they update the dict rather than set a new value.
_context: ContextVar[dict | None] = ContextVar("log_context", default=None)

_MASKS = [
    # Bearer tokens first: the key=value rule below would only mask "Bearer".
    (re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+"), "Bearer [redacted]"),
    # key=value / "key": "value" secrets, also inside longer names such as
    # csc_session or X-CSRF-Token
    (
        re.compile(
            r"(?i)\b([\w-]*(?:password|passwd|pwd|secret|token|cookie|csrf|"
            r"authorization|api[_-]?key|session)[\w-]*)"
            r"([\"']?\s*[:=]\s*[\"']?)[^\s,;&\"']+"
        ),
        r"\1\2[redacted]",
    ),
    (re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"), "[email]"),
    # Aadhaar: 12 digits, optionally grouped 4-4-4, standing on their own
    # (not a run of digits inside a longer id such as a request id)
    (
        re.compile(r"(?<![A-Za-z0-9])\d{4}[ -]?\d{4}[ -]?\d{4}(?![A-Za-z0-9])"),
        "[aadhaar]",
    ),
    # Indian mobile, optionally with +91 / 91 / 0
    (
        re.compile(
            r"(?<![A-Za-z0-9])(?:\+?91[ -]?|0)?[6-9]\d{4}[ -]?\d{5}(?![A-Za-z0-9])"
        ),
        "[mobile]",
    ),
    (re.compile(r"(?i)\b[A-Z]{5}\d{4}[A-Z]\b"), "[pan]"),
    # Chassis / VIN: 17 letters and digits with both kinds present
    (
        re.compile(r"(?i)\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-HJ-NPR-Z0-9]{17}\b"),
        "[chassis]",
    ),
]


def redact(text: str) -> str:
    for pattern, replacement in _MASKS:
        text = pattern.sub(replacement, text)
    return text


def bind(**values) -> object:
    """Start a fresh log context (a request or a task); returns a token for
    ``unbind``."""
    return _context.set(dict(values))


def unbind(token: object) -> None:
    _context.reset(token)  # type: ignore[arg-type]


def add_context(**values) -> None:
    """Add to the current context, e.g. the signed-in user's id."""
    current = _context.get()
    if current is not None:
        current.update(values)


def current_context() -> dict:
    return dict(_context.get() or {})


# Record attributes that are not extra fields; uvicorn's color_message is
# the message again with terminal colour codes.
_STANDARD = set(vars(logging.makeLogRecord({}))) | {
    "message",
    "asctime",
    "color_message",
}
# Fields this code fills with ids and numbers it made itself: masking them
# would only garble them (a request id can hold 12 digits in a row).
_OWN_FIELDS = {
    "request_id",
    "user_id",
    "task_id",
    "task_type",
    "attempt",
    "method",
    "status",
    "duration_ms",
}


def _extras(record: logging.LogRecord) -> dict:
    return {k: v for k, v in vars(record).items() if k not in _STANDARD}


def _clean(key: str, value):
    if key in _OWN_FIELDS and isinstance(value, (str, int, float)):
        return value
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    return redact(str(value))


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "time": datetime.fromtimestamp(record.created, UTC).isoformat(
                timespec="milliseconds"
            ),
            "level": record.levelname,
            "logger": record.name,
            "message": redact(record.getMessage()),
        }
        for key, value in {**current_context(), **_extras(record)}.items():
            entry[key] = _clean(key, value)
        if record.exc_info:
            entry["exception"] = redact(self.formatException(record.exc_info))
        return json.dumps(entry, ensure_ascii=False, default=str)


class TextFormatter(logging.Formatter):
    def __init__(self) -> None:
        super().__init__("%(asctime)s %(levelname)s %(name)s %(message)s")

    def format(self, record: logging.LogRecord) -> str:
        line = redact(super().format(record))
        fields = {**current_context(), **_extras(record)}
        if fields:
            line += " " + " ".join(f"{k}={_clean(k, v)}" for k, v in fields.items())
        return line


def configure_logging(log_format: str, level: str = "INFO") -> None:
    """Send every log line (ours, uvicorn's, SQLAlchemy's) to stdout in one
    format. uvicorn's access log is switched off: it would write query
    strings, which can hold names and phone numbers; the request log
    (app/core/request_context.py) replaces it."""
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter() if log_format == "json" else TextFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level.upper())
    for name in ("uvicorn", "uvicorn.error"):
        logger = logging.getLogger(name)
        logger.handlers = []
        logger.propagate = True
    logging.getLogger("uvicorn.access").disabled = True
