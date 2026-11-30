# Review: sign-in lockout, security headers, CORS and start-up checks (Phase 6.7, step 7.0)

- Date: 2026-12-01
- Branch: `feat/backend-login-protection`, commit `1e2607b` (`git diff origin/main..HEAD`, backend only)
- Contract: `owner/contract-login-protection`
- Reviewer: review agent

## Verdict

**Approve after one should-fix (S1).** Fix S2 and S3 and get the owner's decisions (O1 to O4) before step 7.4 goes live.

The core lockout matches the owner's rules:
- 5 failures per email, or 30 per address, within 15 minutes.
- The password is not checked while locked.
- Unknown and inactive accounts get the same answers.
- 429 with Retry-After.
- Lockouts are audited, and an admin can unlock early.
- Parallel guesses for one email are serialised correctly.

The generated OpenAPI matches the owner's contract branch exactly. No blockers.

## Findings

### S1 (should-fix): a client address longer than 45 characters turns off the lockout and gives a password oracle

`app/services/login_guard.py:99`, `app/models/login_failure.py:24`, `app/api/v1/routes/auth.py:66`

`client_ip` is the raw `request.client.host`, and `client_ip` is `String(45)`. If the address is longer than 45 characters, the failure insert raises `DataError`. The handler in `app/main.py` turns that into a 422, and `get_db` rolls back, so no failure is recorded. The success path inserts nothing, so a correct password still returns 200.

The result is unlimited guessing: 422 means wrong, 200 means right, and the email never locks.

Verified: 8 wrong guesses through `auth_service.login` with `client_ip="x"*46` each raised `DataError`, and 0 `login_failures` rows were written.

This can only happen if `request.client.host` can carry a value the client controls. That is possible if X-Forwarded-For is trusted wrongly in step 7.4: `--forwarded-allow-ips="*"` with the API port reachable directly, or Caddy `trusted_proxies` set too widely. uvicorn 0.54 accepts any non-IP string from XFF as the client host.

Fix: normalise the address with `ipaddress.ip_address(...)`. If that fails, store a fixed marker or `None` and log it. Also unwrap IPv4-mapped forms (`::ffff:a.b.c.d`), which today count separately from the plain IPv4 address (verified: 29 + 5 failures from the two forms of one address did not lock). Add a test that uses a long or invalid client host.

### S2 (should-fix): address lockouts can go unaudited under parallel requests

`app/services/login_guard.py:116-117`

`record_failure` flags a lock only when the count is exactly 5 or 30. The address count is not serialised: the advisory lock is per email. Two transactions that each see 29 rows (28 committed plus their own) both report "not locked". The next one sees 31.

Verified with three sessions against the test database: flags were `False False False` at 29, 29 and 31 failures. That makes 31 failures from one address with no `login_locked` audit, and a spraying attack is exactly when this audit matters.

The same race lets the address limit be overshot by about the server's concurrency. The email limit is unaffected.

Fix: flag `count >= limit` but only when the count before this failure was below the limit, or have `check()` audit the first refusal it sees. Optionally serialise per address with a second advisory lock (`login-ip:<addr>`). Lock emails before addresses, always in the same order.

### S3 (should-fix): no way back if every admin is locked out

`app/cli.py` (only `create-admin`)

The only early unlock is `POST /users/{id}/unlock-login`, and it needs a signed-in admin. An attacker who knows the admin emails can keep them locked with 5 guesses per email every 15 minutes. One address covers 6 emails per window, and more addresses cover more.

Then nobody can unlock anyone, and password reset needs an admin too. Recovery is "wait" or hand-written SQL.

Fix: add `python -m app.cli unlock-login <email>` and `--address <ip>`. Both should be audited with the actor recorded as "cli".

### O1 (owner-decision): locking real staff (denial of service)

This follows from the approved rules, so it is a decision for the owner rather than a defect. Anyone who knows staff emails can lock all of them indefinitely. Unknown emails lock too, so the attacker does not need to know which emails are real. An admin unlock lasts only until the next 5 guesses.

Options:
- Count failures per (email, address), with a higher email-only ceiling.
- Let a browser that signed in successfully before bypass the email lock (a signed "known device" cookie).
- Accept the risk and rely on S3 plus watching `login_locked` audits.

### O2 (owner-decision): the address limit can lock the whole office, and an admin cannot clear it

`app/services/login_guard.py:80-86`

An address lock refuses correct passwords too, and admin unlock clears only email rows. Two cases:

- **Misconfigured proxy headers (must check in 7.4).** uvicorn's default `--forwarded-allow-ips` is `127.0.0.1`. If Caddy reaches the API from a Docker network address, XFF is ignored and every client appears as Caddy. Then 30 failures across all users lock everyone out for 15 minutes.
- **One office NAT address.** Every person in the office shares one address. 30 typos, or malware in the office, locks everyone, admins included.

Suggestions:
- Step 7.4 runbook: confirm that `login_failures.client_ip` shows real client addresses after a test failure from two networks.
- Allow address unlock through S3.
- Consider exempting the office address, or letting a correct password through the address limit. The email limit still protects each account.

### O3 (owner-decision): IPv6

Each address is counted separately, so an IPv6 client can rotate through a /64 and never hit the 30-per-address limit. If the VM has IPv6, count IPv6 by /64 (this fits naturally with the S1 normalisation). The email limit still holds.

### O4 (owner-decision): a mistyped APP_ENV skips every check

`app/core/config.py:50`

`APP_ENV=prod` or `prodution` silently skips every start-up check and shows `/docs`. Suggest accepting only `development`, `test` or `production` and refusing anything else.

### Minor

- **M1. Contract drift on this branch.** `scripts/check.sh backend` fails only on "contract drift" until `owner/contract-login-protection` is merged. The generated spec is identical to that branch.
- **M2. Gaps the tests miss** (mutations that survived):
  - Removing `db.commit()` in the 429 branch (`auth_service.py:64`). In production `get_db` would roll back, and a refused sign-in would no longer revoke the browser's previous session. No test signs in with a cookie and gets a 429.
  - `max(ends)` changed to `min(ends)`: Retry-After would be too short when the email and address are both locked. Untested.
  - Dropping `.limit(limit)` in `delete_older_than`: the batch size is untested.
- **M3. Database clock.** `func.now()` is the transaction start, which can be earlier than the advisory-lock wait. Retry-After can be overstated by that wait, which is milliseconds and harmless. After a lock ends, the window slides, so each further failure re-locks briefly and writes another `login_locked` audit. This is bounded, and is what the docstring describes.
- **M4. Clean-up query.** The clean-up `DELETE ... WHERE created_at < cutoff` has no `created_at`-leading index, so each 5000-row batch scans the whole table. That is fine at normal size but slow under a flood. An index on `created_at` is optional.
- **M5. Cross-Origin-Resource-Policy.** `same-origin` (`security_headers.py:22`) blocks `<img src=preview>` if the site and API are ever on different subdomains (CORS_ORIGINS set). Same-origin behind Caddy is fine. Use `same-site` if a split is planned.
- **M6. CSRF header name.** CORS `allow_headers` hard-codes `X-CSRF-Token` (`main.py:48`), while `csrf_header_name` is a setting. Derive it from the setting.
- **M7. Email lock key vs user lookup.** `locked_until_for` and unlock key on Python `lower(user.email)`, but the sign-in lookup uses PostgreSQL `lower()`. These differ only for non-ASCII upper-case letters in a stored email. Theoretical.

## Checked and found fine

- **Email variants.** All variants that match the user share one key: EmailStr normalises, the input is stripped, Python `lower()` gives the same value used to match PostgreSQL `lower(stored)`, and EmailStr caps the length below 320.
- **Account existence.** Unknown, inactive and wrong-password attempts give identical 401 messages and identical 429 bodies. The 429 path skips the hash for every email alike, so timing does not depend on whether the account exists.
- **Commit and lock ordering.**
  - 429: commit keeps the revoked previous session and releases the advisory lock.
  - Failure: the insert and audit are committed before the 401 is raised.
  - Error: `get_db` rolls back, which releases the transaction lock.
- **Parallel guesses.** The parallel test gives exactly 5 checked and 3 refused. It fails if the advisory lock is removed.
- **Admin view.** `login_locked_until` appears only on admin routes (all `AdminUser`). It is always null from `/auth/me` and the login response. The batch window query uses the `(email_key, created_at)` index.
- **Security headers:**
  - The document preview keeps its own CSP.
  - The frontend shows PDFs (documents and receipts) from `blob:` URLs, so the response's CSP and X-Frame-Options do not apply.
  - `<img>` is unaffected by X-Frame-Options and CSP.
  - Downloads and `.xlsx` exports are navigations or blobs.
  - Cache-Control `no-store` is fine. HSTS only when `COOKIE_SECURE` is on (browsers ignore it over HTTP).
- **CORS.** The frontend sends only Accept, Content-Type, X-CSRF-Token and Idempotency-Key. Multipart uses a safelisted content type. Content-Disposition and Retry-After are exposed. Dev runs same-origin through the Vite proxy.
- **Start-up checks.** Messages name settings, never values. DATABASE_URL is read the same way as `db/session.py`. The docs switch is read at import time, which is fine because the environment is set before the process starts.
- **Existing login page.** The page handles 429 safely before the frontend update. `api.ts` turns a 429 into `ApiError('http', 429, detail)` and `LoginPage` shows `error.message`, so staff see "Too many failed sign-in attempts. Please wait N minutes and try again." React Query mutations do not retry.

## What was run

| Check | Result |
|---|---|
| `cd backend && TEST_DATABASE_URL=...localhost:5433/csc_crm_test uv run pytest -q -x` | 898 passed, exit 0 |
| `bash scripts/check.sh backend` | pytest PASS. Exit 1, only on contract drift (M1) |
| Generated OpenAPI vs `owner/contract-login-protection` | identical |
| Mutation checks (14 in total, each restored byte-for-byte; 10 killed, 4 survived) | Killed: no check, no lower-casing, no advisory lock, address not checked, success does not clear, reset does not clear, headers overwrite the route, HSTS unconditional, no DATABASE_URL check, Retry-After header dropped. Survived: no commit on 429, `min` instead of `max`, no batch limit (M2), and lock-view end filter (equivalent mutation: it cannot change behaviour) |
| Temporary probe: long client host | 8 of 8 `DataError`, 0 rows (S1) |
| Temporary probe: IPv4-mapped form | counted separately, not locked (S1) |
| Temporary probe: concurrent address count | flags False/False/False at 29/29/31 (S2) |

The temporary probe file was deleted. `git status --porcelain` shows only `.claude/` (already untracked) and this report.
