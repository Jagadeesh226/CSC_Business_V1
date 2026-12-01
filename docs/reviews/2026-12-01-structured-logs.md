# Review: structured logs (Phase 6.7 step 7.1)

- Branch: `feat/backend-structured-logs`, commit `2645bfe` (one commit, backend only)
- Scope: `git diff origin/main..HEAD` (9 files, +643/-8)
- Reviewer: review agent, 2026-12-01

## Verdict

**Changes requested: one blocker.** The design is right and most of it works.
There is one request line per request with the request id, user id, path
without its query, status and duration. Task context reaches worker lines.
Existing log calls only write type names and ids. The safe 500 hides details
and carries the security headers and the request id. Tests pass.

The blocker: two of the masking regexes take quadratic time. `redact` runs
on the event loop, over the path the client sent, so **one anonymous request
with a long URL freezes the whole API for many seconds**. I confirmed this on
the real server. Fix it before merging; the fix is small (see B1).

## Findings

### B1. Blocker: quadratic masking regexes let one anonymous request freeze the API

- `backend/app/core/logging.py:39` (email): `[\w.+-]+@...` has no left anchor.
  On a long word with no `@`, every start position scans to the end of the word.
- `backend/app/core/logging.py:31-37` (secret key=value): `\b([\w-]*(?:password|...|session)[\w-]*)`.
  `\b` matches after every `-`, and the two unbounded `[\w-]*` backtrack.
- `backend/app/core/request_context.py:92-113`: the request line puts the
  client's raw path, at any length, into the message and the `path` field.
  Both go through `redact` synchronously inside the async middleware, on the
  event-loop thread.

Measured with `redact()` alone:

| Input | Time |
|---|---|
| `"a"*10_000` | 0.26 s |
| `"a"*100_000` | 25.8 s |
| `"a-"*10_000` (20 KB, key regex) | 10.7 s |
| typical request line | ~14 µs |

Measured on the real server (`uvicorn app.main:app --port 8765`, LOG_FORMAT=json,
test database): an anonymous `GET /aaaa…` with a 60 KB path got its 404 at
once. A `GET /health/live` sent 0.3 s later waited **18.3 s**, because the
event loop was blocked masking the log line. httptools 0.9.0 is installed and
is uvicorn's default parser. Caddy's default header limit is about 1 MB, so
paths this long reach the app. With a 16 KB path (the h11 limit), the
`a-a-a-` shape still costs several seconds for each request. A handful of
such requests takes the single-VM API offline, and the log is flooded with
the long path.

Fix, both parts:

1. Cap what gets masked. Truncate the path in `_log_request`, for example to
   256 characters plus `…`. Also cap every string before `redact`, for
   example 8 KB for a message or field and 32 KB for a traceback.
2. Make the regexes linear:
   - Email: `(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+`. Measured 0.001 s on 100 KB.
   - Key: `(?<![\w-])([\w-]{0,40}?(?:password|…|session)[\w-]{0,40}+)…`.
     Measured 0.001 s on `"x-csrf-"*20_000`; it still masks `csc_session=`,
     `X-CSRF-Token:` and `"password":`.

Add a test that a 100 KB path and a 100 KB `a-a-a` string mask in under
about 50 ms.

### S1. Should-fix: fontTools floods the log on every receipt print when RECEIPT_FONT_PATH is set

`backend/app/core/logging.py:153-167`. The API used to run with the root
logger at WARNING. It now runs at INFO, so fpdf2's font subsetting (fontTools)
writes about 42 INFO lines for each PDF. I reproduced this with
`configure_logging('text','INFO')` and an fpdf2 page in a TTF font: 42 lines
from `fontTools.subset`, such as "maxp pruned" and "glyf pruned".
Fix: `logging.getLogger("fontTools").setLevel(logging.WARNING)` in
`configure_logging`. Consider the same for other noisy libraries if they
appear.

### S2. Should-fix: tests would pass with the setup calls removed

These mutations survived the full `test_structured_logs.py` + `test_receipts.py` run:

- Deleting `configure_logging(...)` from the lifespan (`backend/app/main.py:28`).
  Nothing checks that the API actually installs the formatter.
- Deleting `configure_logging(...)` from the worker's `main()`.
- Replacing `if not state["started"]` with `if True` (`backend/app/core/request_context.py:65`).
  Nothing covers an error after the response has started.
- Logging 5xx at INFO instead of ERROR.

Add small tests: the lifespan, run via `with TestClient(app)`, leaves a
`JsonFormatter` or `TextFormatter` on the root logger; a streaming endpoint
that raises after the first chunk does not send a second `http.response.start`;
the level of a 500 request line is ERROR.

### M1. Minor: the safe 500 has no CORS headers

`backend/app/main.py:55`. `RequestContext` sits outside `CORSMiddleware`, so
its 500 skips CORS. Checked with `TestClient`, `Origin: http://localhost:5173`
and a raising route: the 500 had `x-request-id` but no
`access-control-allow-origin`, while a 404 had it. In production the site and
API share one origin, so this affects only the cross-origin dev setup, where
the browser hides the 500 and its reference. To fix, add `RequestContext`
before `CORSMiddleware`, i.e. inside it. It stays inside `SecurityHeaders`
either way.

### M2. Minor: misleading status and level on the request line in edge cases

`backend/app/core/request_context.py:48,63-69`.

- When no response is sent, the line says `500` at ERROR. Two cases:
  `UploadBodyLimit` returns early when the client goes away
  (`backend/app/core/body_limit.py:68`), and `CancelledError`. Both are client
  disconnects, not server errors.
- When an exception happens after the response started, for example a
  streamed file failing halfway, the line says the started status (200) at
  INFO. The traceback is logged just before it.

Suggest recording `state["error"] = True` in the `except` block and choosing
the level from that. Use a distinct status such as `499` or `0` for "no
response sent".

### M3. Minor: gaps in the masking patterns (nothing reaches them today)

I checked every existing log call in `app/`. All of them log ids, type names
or constraint names, never values. The worker stores and logs only
`type(exc).__name__` for unexpected errors. Sealed columns keep
Aadhaar/PAN/chassis/engine out of PostgreSQL error DETAIL lines, and
`hide_parameters` removes the parameter dumps. `RequestValidationError` is
answered without being logged. There are no HTTP providers yet (fake
OCR/lookup only). So the gaps below are defence-in-depth:

- PAN and VIN next to `_`, such as `scan_ABCDE1234F.pdf` or `chassis_MA1…`,
  are not masked, because `\b` does not split at `_`. Use
  `(?<![A-Za-z0-9])…(?![A-Za-z0-9])`, as the Aadhaar rule does. Original
  document filenames are the likely way these would show up.
- The VIN rule excludes I/O/Q, so an OCR misread such as `…3DO456789`
  escapes. Pre-2000 chassis numbers of other lengths are not caught either.
  Suggest `[A-Z0-9]{17}` with the "has a digit and a letter" lookaheads.
- `Authorization: Basic dXNlcjpwYXNz` becomes `Authorization: [redacted] dXNlcjpwYXNz`.
  The credential stays.
- Values with spaces are only partly masked: `password: 'hunter two words'`
  becomes `'[redacted] two words'`.
- Pydantic error text (`input_value='…'`) for a password field is not masked.
  It is not reachable now.
- Byte-tuple header reprs such as `(b'x-csrf-token', b'…')` are not masked.
- Mobiles written as `98765 432 10`, `987-654-3210` or `+91(98765)43210`, and
  Aadhaar as `2345.6789.0123`, are not masked.
- Engine numbers cannot be matched. The module docstring says so, and
  correctly: no code logs them today. Keep it that way in review.

False positives: any standalone 10-digit number starting 6–9 becomes
`[mobile]` (for example `amount 6000000000`), and any standalone 12-digit
number becomes `[aadhaar]`. This is acceptable for this app's log content.

### M4. Minor: uvicorn's first two lines are not structured

The lifespan runs after uvicorn writes `INFO: Started server process` and
`Waiting for application startup.`, so those two lines stay plain text. I saw
this on the real server. Everything from "Application startup complete"
onwards is JSON. Fully structured output needs `--log-config`, or configuring
logging at import time in `app/main.py`. This is cosmetic for Docker log
collection.

### M5. Minor: line injection in text format

In text format the decoded path is written raw, so `/%0Afake%20line` forges a
second log line. Production defaults to JSON, which escapes newlines. This
only affects development.

### O1. Owner decision: who may set X-Request-ID

`backend/app/core/request_context.py:25-34`. Any client, not only Caddy, can
choose its request id. The format check (`[A-Za-z0-9._-]{8,64}`) prevents
header injection, and I confirmed that junk is replaced. A client can still
reuse another request's id to confuse a support reference. The id field is
also exempt from masking, but the value is the client's own. For step 7.4,
either have Caddy always overwrite it
(`request_header X-Request-ID {http.request.uuid}`), or accept client ids
only from the proxy.

## Verified as correct

- **Context isolation.** `bind` creates a new dict for each request or task.
  Sync dependencies run in a copied context that shares the dict, so
  `add_context(user_id=…)` reaches the request line; the test covers this and
  the mutation was killed. Worker task threads start with an empty context,
  and `_execute` binds and unbinds in the same thread. The heartbeat thread
  has no context, which is correct.
- **Middleware order.** The stack is SecurityHeaders → RequestContext → CORS →
  UploadBodyLimit → app. 413 and preflight responses get request ids and
  lines.
- **Error logged once.** The exception is logged exactly once ("Unhandled
  error" plus the ERROR request line). It is swallowed, so Starlette's
  `ServerErrorMiddleware` and uvicorn do not log it again unmasked.
  `uvicorn.access` is disabled. `uvicorn` and `uvicorn.error` propagate to the
  masked root handler.
- **Real server output.** With LOG_FORMAT=json, a 401 line read
  `"path": "/api/v1/customers"` with no query (the query was
  `search=9876543210`), and the incoming `X-Request-ID: caddy-12345678` was
  kept. Health checks were at DEBUG.
- **SQLAlchemy at LOG_LEVEL=DEBUG.** SQLAlchemy sets its own logger to WARN,
  so neither rows nor SQL leak.
- **test_receipts.py change.** It is legitimate. The failed render is still
  asserted as not counted, and the 500 body is asserted not to contain the
  error text.

## What was run

| Command or check | Result |
|---|---|
| `cd backend && TEST_DATABASE_URL=…5433/csc_crm_test uv run pytest -q -x` | **962 passed**, exit 0 |
| `uv run ruff check app tests` | All checks passed, exit 0 |
| `uv run ruff format --check app tests` | 192 files already formatted, exit 0 |
| Redaction probe script (30 inputs, timing) | see M3 and B1 |
| Real server on port 8765 (test DB, LOG_FORMAT=json), 60 KB path plus concurrent health check | health check delayed 18.3 s (B1); server stopped afterwards; no rows created (only anonymous requests) |
| TestClient with a raising route and an Origin header | 500 without CORS headers (M1) |
| fpdf2 + TTF under `configure_logging('text','INFO')` | 42 fontTools INFO lines (S1) |

Mutation checks were run in place, each restored from an in-memory copy,
running `test_structured_logs.py` and `test_receipts.py`:

| Mutation | Result |
|---|---|
| `hide_parameters=False` | killed |
| `add_log_context` removed | killed |
| exception not redacted | killed |
| X-Request-ID header not added | killed |
| query string logged in path | killed |
| lifespan `configure_logging` removed | **survived** |
| worker `configure_logging` removed | **survived** |
| started-guard removed | **survived** |
| 5xx logged at INFO | **survived** |
| `unbind` skipped | survived (harmless: each request runs in its own task context) |

`git status --porcelain` after all checks showed only `?? .claude/`, before
this report was added.
