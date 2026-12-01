# Browser end-to-end test

One real-browser test of the counter flow (sign in, customer, job, upload, OCR,
review, payment, receipt, admin audit). Run it from `frontend/`:

```
npm run e2e
```

Extra arguments go to Playwright, for example `npm run e2e -- --headed`.

## Prerequisites

- Docker Compose services running: Postgres on `localhost:5433` and Redis on
  `localhost:6379`.
- The browser test's own database `csc_crm_e2e` (owner `csc_test`). Create it
  once on a fresh machine, from the project root (the runner prints this
  command if the database is missing):

  ```
  docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE csc_crm_e2e OWNER csc_test;"'
  ```
- `uv` and Node, with `npm ci` done in `frontend/` and `uv sync` in `backend/`.
- Chromium for Playwright, installed once:
  - on a developer machine: `npx playwright install chromium`
  - on a Linux server or CI: `npx playwright install --with-deps chromium`
    (also installs the system libraries Chromium needs)
- Free ports 8010 (backend) and 5180 (web). Linux and macOS only.

## What it does

`e2e/run.mjs` uses its **own database `csc_crm_e2e` only** and **Redis
database 14 only** (the backend tests use `csc_crm_test` and Redis 15, which it
never touches):

1. Refuses to start if the test database already has users.
2. Runs `alembic upgrade head`, creates the first admin, starts the backend,
   the worker and Vite, and seeds an employee, a service and a document type
   through the API. Passwords and the document key are random per run and live
   only in the process environment. Documents go to a temporary folder.
3. Runs the Playwright test.
4. Always stops what it started, empties every table of the test database
   (`TRUNCATE ... RESTART IDENTITY CASCADE`, except `alembic_version`), deletes
   the `csc:*` keys it created in Redis database 14, and removes the temporary
   folder. If the clean-up itself fails, it says so loudly and exits non-zero.

Ctrl-C and SIGTERM are handled the same way: everything is cleaned up before
the runner exits (with a non-zero code).

## Running next to the backend tests

It has its own database and Redis database, so it can run at the same time as
the backend tests. Two e2e runs at once are not supported (the ports and the
database are shared); the runner refuses if the database already has users.

## Output

Failures leave screenshots in `test-results/` (git-ignored). Traces are off on
purpose: they would record the run's passwords and the fake Aadhaar number.
There are no retries, so a flaky test shows as a failure.

## Not part of `npm test`

`npm test` (Vitest) excludes `e2e/`. The type check (`npm run build`) and
ESLint do cover these files.
