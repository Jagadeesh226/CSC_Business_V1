# Browser end-to-end test

One real-browser test of the counter flow (sign in, customer, job, upload, OCR,
review, payment, receipt, admin audit). Run it from `frontend/`:

```
npm run e2e
```

Extra arguments go to Playwright, for example `npm run e2e -- --headed`.

## Prerequisites

- Docker Compose services running: Postgres on `localhost:5433` (database
  `csc_crm_test`, user `csc_test`) and Redis on `localhost:6379`.
- `uv` and Node, with `npm ci` done in `frontend/` and `uv sync` in `backend/`.
- Chromium for Playwright, installed once:
  - on a developer machine: `npx playwright install chromium`
  - on a Linux server or CI: `npx playwright install --with-deps chromium`
    (also installs the system libraries Chromium needs)
- Free ports 8010 (backend) and 5180 (web). Linux and macOS only.

## What it does

`e2e/run.mjs` uses the **test database only** (`csc_crm_test`) and **Redis
database 15 only**:

1. Refuses to start if the test database already has users.
2. Runs `alembic upgrade head`, creates the first admin, starts the backend,
   the worker and Vite, and seeds an employee, a service and a document type
   through the API. Passwords and the document key are random per run and live
   only in the process environment. Documents go to a temporary folder.
3. Runs the Playwright test.
4. Always stops what it started, empties every table of the test database
   (`TRUNCATE ... RESTART IDENTITY CASCADE`, except `alembic_version`), deletes
   the `csc:*` keys it created in Redis database 15, and removes the temporary
   folder. If the clean-up itself fails, it says so loudly and exits non-zero.

Ctrl-C and SIGTERM are handled the same way: everything is cleaned up before
the runner exits (with a non-zero code).

## Do not run it at the same time as the backend tests

Both use the same test database. The runner empties it, which would break a
running backend test run (and the other way round). Run one at a time.

## Output

Failures leave screenshots in `test-results/` (git-ignored). Traces are off on
purpose: they would record the run's passwords and the fake Aadhaar number.
There are no retries, so a flaky test shows as a failure.

## Not part of `npm test`

`npm test` (Vitest) excludes `e2e/`. The type check (`npm run build`) and
ESLint do cover these files.
