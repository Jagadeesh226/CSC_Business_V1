# Review: sign-in lockout per email and address (owner decision 2026-12-01)

- Date: 2026-12-01
- Branch: `feat/backend-lockout-per-address`, commit `7a7e822` (`git diff origin/main..HEAD`, backend only)
- Files: `backend/app/services/login_guard.py`, `backend/app/services/auth_service.py`, `backend/app/core/config.py`, `backend/tests/test_login_protection.py`
- Previous review: `docs/reviews/2026-12-01-login-protection.md`
- Reviewer: review agent

## Verdict

**Approve after S1.** S2 and the two test gaps (T1, T2) should be fixed in the same branch. No blockers. No contract change (no route, field or status code changed).

The three locks work as the owner decided:
- 5 failures per email and address lock that email from that address only.
- 20 failures per email from all addresses lock the email everywhere.
- 100 failures per address lock that address for every email.

Retry-After is the latest end of all active locks. Unknown emails lock the same way, and the answers do not show whether an account exists. Counting is exact under the advisory locks.

## Findings

### S1 (should-fix): a staff member's successful sign-in lifts the attacker's lock

`backend/app/services/auth_service.py:106`, `backend/app/services/login_guard.py:164`

A successful sign-in calls `clear_email`, which blanks every failure for that email, including failures from other addresses. On `main` this did not matter, because nobody could sign in while the email was locked. Now the staff member can sign in at the office while an attacker's address is locked. Each sign-in gives the attacker 5 fresh guesses and resets the 20-per-email count.

Verified with a temporary test (since deleted). One address alternated guessing until locked with a correct sign-in from the office. Over 3 office sign-ins in one window, the address got 15 wrong guesses where the design allows 5. With 4 addresses the attacker never reaches the 20-per-email lock, provided staff sign in now and then.

Fix: on success, clear only that email's failures from the same address, using `email_key == key AND _same_address(client_ip)`. Keep the full `clear_email` for admin unlock, password reset and the CLI. Add a test: attacker locked, office signs in, attacker is still locked.

### S2 (should-fix): cleared-address rows join the "unknown address" group

`backend/app/services/login_guard.py:93`, `:174`, `:183`

`clear_address` (CLI `unlock-login --address`) sets `client_ip = NULL`. NULL is now also the per-pair key for requests whose host is not an IP address (`_same_address(None)` gives `IS NULL`). Window `PARTITION BY` treats NULLs as one partition too. As a result:

- The Users list still shows the email as locked after the address was cleared. This is wrong, because requests from real addresses are let in. In the probe, `login_locked_until` was not null after `clear_address`.
- A request with a non-IP host is refused for that email. In the probe, a correct password from the test client (non-IP host) got 429, while the cleared address got 200.
- Moving rows into the NULL group happens outside the email lock. The NULL pair count can jump past 5, so the `email_address` audit for that group can be skipped.

Fix: set a sentinel that no request ever gets (for example `client_ip = "-"`, which fits `String(45)` and that `address_key` never returns) instead of NULL. Alternatively, let `_same_address(None)` match nothing and leave unknown-host clients to the 20-per-email limit. The sentinel keeps today's behaviour for unknown hosts.

### N1 (note): unknown-host clients and the docstring

`backend/app/services/login_guard.py:24-25`

The NULL-address case (non-IP `request.client.host`) gives no bypass:
- Such a client gets 5 tries per email, shared with every other unknown-host client.
- The 20-per-email lock still applies.
- The per-address limit is skipped, as on `main`.

The only side effect is that unknown-host clients can lock each other per email. In production this happens only with a broken proxy setup, which is covered in the step 7.4 runbook from the previous review. Update the docstring, which still says non-addresses are "not counted per address", to mention the shared 5-try group.

### N2 (note, owner already decided): more guesses, cheaper denial of service

- Guessing per email rises from 5 to 20 per window, using 4 or more addresses.
- Locking a staff member out everywhere now needs 4 addresses instead of 1, because one address adds only 5 before its pair lock stops counting.

This is the accepted trade-off. Keep watching `login_locked` audits with scope `email`.

### Checked, no issue

- **Retry-After:** `max(ends)` at `login_guard.py:130`. Mutating it to `min` is caught by a test.
- **Ties at equal `created_at`:** the n-th newest `created_at` is the same value whatever order ties are broken in, for both `OFFSET` and `row_number()`. In production each sign-in is its own transaction, so timestamps differ anyway. Not a real-world issue.
- **Index use:** the pair and email queries use `ix_login_failures_email_key_created_at` and filter `client_ip` on the few rows found. The address query uses `ix_login_failures_client_ip_created_at`. Fine at these volumes.
- **Advisory locks:** the email lock covers the pair and email counts. The address lock in `record_failure` covers the address count. Each lock is reported once (`==` on an exact count). The only exception is the S2 jump.
- **Audit volume:** at most one `email_address` audit per (email, address) per window, bounded by the 100-per-address limit (20 per address per window). The `address` audit stores the normalised address, which is not personal customer data.
- **Account existence:** the same locks, codes and messages apply to unknown, inactive and real accounts. `known_account` is only in the internal audit.
- **Admin/CLI unlock by email:** blanks the key, so it clears the pair and email locks. Verified by `test_admin_list_shows_a_lock_from_one_address_too`.

## Tests that pass with the feature broken

Each mutation was applied to `login_guard.py` and restored from an in-memory copy (`git status` clean afterwards). Run on `tests/test_login_protection.py`, `tests/test_auth.py` and `tests/test_users_api.py` with `-x`:

| Mutation | Result |
|---|---|
| M1 drop the per-pair check | caught |
| M2 per-pair check ignores the address | caught |
| M3 NULL address never counted per pair | caught |
| **M4 NULL address matches every address in the pair check** | **survives (T1)** |
| M5 `min` instead of `max` for Retry-After | caught |
| **M6 Users list keeps the first lock found, not the latest end** | **survives (T2)** |
| M7 Users list ignores per-pair locks | caught |
| M8 Users list pair partition by email only | caught |
| M9 pair audit count ignores the address | caught |
| M10 no per-address check | caught |
| M11 per-email check uses the pair limit | caught |

- **T1:** add a test where 5 failures from a real address do not lock a non-IP-host client, and the reverse.
- **T2:** add a test where a per-pair lock and an email-everywhere lock both exist with different ends. `login_locked_until` must show the later end.

## What was run

- `uv run pytest -q tests/test_login_protection.py tests/test_auth.py` (test DB on :5433): **87 passed**.
- The mutation run above: 11 mutations, 9 caught, 2 survived.
- Two temporary probe tests (deleted afterwards) confirmed S1 (15 guesses across 3 office sign-ins) and S2 (list shows locked; non-IP host gets 429 after an address clear).
- `scripts/check.sh` was not run, because this is a review-only change.
