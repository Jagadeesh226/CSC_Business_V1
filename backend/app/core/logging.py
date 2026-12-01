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

# Every pattern is bounded and anchored so its cost grows linearly with the
# text (review 7.1 B1: a long URL used to freeze the server); texts are also
# cut before masking.
_B = r"(?<![A-Za-z0-9])"  # starts after a non-alphanumeric (or "_", "-", ...)
_E = r"(?![A-Za-z0-9])"
_MASKS = [
    # Bearer/Basic credentials first: the key=value rule would only mask the
    # scheme word.
    (
        re.compile(r"(?i)\b(Bearer|Basic)\s{1,5}[A-Za-z0-9._~+/=-]{1,4096}"),
        r"\1 [redacted]",
    ),
    # key=value / "key": "value" secrets, also inside longer names such as
    # csc_session or X-CSRF-Token, and pydantic's input_value=...
    (
        re.compile(
            r"(?i)(?<![\w-])([\w-]{0,40}?(?:password|passwd|pwd|secret|token|cookie|"
            r"csrf|authorization|api[_-]?key|session|input_value)[\w-]{0,40})"
            r"([\"']?\s{0,5}[:=]\s{0,5}[\"']?)[^\s,;&\"']{1,4096}"
        ),
        r"\1\2[redacted]",
    ),
    (
        re.compile(r"(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}"),
        "[email]",
    ),
    # Indian mobile, optionally with +91 / 91 / 0, any single-space grouping
    # (before Aadhaar: "+91 98765 43210" is also 12 digits)
    (re.compile(_B + r"(?:\+?91[ -]?|0)?[6-9](?:[ -]?\d){9}" + _E), "[mobile]"),
    # Aadhaar: 12 digits standing on their own, with or without single
    # spaces/dashes between them (4-4-4 or any other grouping)
    (re.compile(_B + r"\d(?:[ -]?\d){11}" + _E), "[aadhaar]"),
    (re.compile(r"(?i)" + _B + r"[A-Z]{5}\d{4}[A-Z]" + _E), "[pan]"),
    # Chassis / VIN: 17 letters and digits with both kinds present (I, O and
    # Q included: an OCR misread is still a chassis number)
    (
        re.compile(
            r"(?i)"
            + _B
            + r"(?=[A-Z0-9]{0,16}\d)(?=[A-Z0-9]{0,16}[A-Z])[A-Z0-9]{17}"
            + _E
        ),
        "[chassis]",
    ),
]
MAX_TEXT = 8_000
MAX_EXCEPTION = 32_000


def redact(text: str, limit: int = MAX_TEXT) -> str:
    if len(text) > limit:
        text = text[:limit] + "…[cut]"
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
            entry["exception"] = redact(
                self.formatException(record.exc_info), MAX_EXCEPTION
            )
        return json.dumps(entry, ensure_ascii=False, default=str)


class TextFormatter(logging.Formatter):
    def __init__(self) -> None:
        super().__init__("%(asctime)s %(levelname)s %(name)s %(message)s")

    def format(self, record: logging.LogRecord) -> str:
        line = redact(super().format(record), MAX_EXCEPTION)
        fields = {**current_context(), **_extras(record)}
        if fields:
            line += " " + " ".join(f"{k}={_clean(k, v)}" for k, v in fields.items())
        # One record, one line: a newline in a value cannot forge a second.
        head, _, tail = line.partition("\nTraceback")
        head = head.replace("\r", "\\r").replace("\n", "\\n")
        return head + ("\nTraceback" + tail if tail else "")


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
    # The receipt PDF's font library is chatty at INFO.
    logging.getLogger("fontTools").setLevel(logging.WARNING)
