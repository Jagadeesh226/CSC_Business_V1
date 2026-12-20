# Review: e-Challan "View challan" (2026-12-20)

Reviewed:
- `feat/backend-challan-check` at `d6ed244` (diff `origin/main...d6ed244`, 24 files)
- `owner/challan-contract`: `976d79a` (contract), `f8a586d` (trial script + deploy doc)

Verdict: **one blocking finding (B-1)**. The design is sound: database hand-off,
SKIP LOCKED claims, leases, an advisory-locked cap, and access checks that
follow the vehicle. The weak points are the runner's liveness (a hung page
keeps its lease forever) and a few ways the page reader can misread the real
site.

## Checks actually run

A clean export of `d6ed244` (`git archive`, because worktree-isolated git
could not create a second worktree), with `docs/contracts/openapi.json`
replaced by `976d79a`'s copy. `pgrep -fl pytest` showed no other pytest
running. Then:

```
TEST_DATABASE_URL=postgresql+psycopg://csc_test:csc_test_only@localhost:5433/csc_crm_test bash scripts/check.sh backend
```

| Check | Result |
|---|---|
| uv lock --check | PASS |
| Ruff lint | PASS |
| Ruff format | PASS |
| pytest | PASS: 2305 passed, 0 skipped, 1 warning (283 s) |
| OpenAPI contract in sync | PASS |

`tests/test_challan_site.py -rs`: 11 passed, 0 skipped. The real Playwright
provider did run against the fixtures on this Mac, because Chromium for Python
Playwright is installed here. CI does not install it (S-7). The export was
deleted afterwards.

Contract: I compared the two JSON files key by key. Nothing was removed or
changed. Added: 6 paths and the schemas `ChallanAnswer`, `ChallanCheckRead`,
`ChallanCheckStatus`, `ChallanCheckSummary` and `ChallanItemRead`. The git
diff of +5882/-4925 lines is only line noise from new schemas inserted in
alphabetical order. **The contract is additive only.**

## Blocking

### B-1: A hung page call keeps its lease forever, so the check never ends and the cap fills up

- `backend/app/workers/challan_runner.py:347-353`: the heartbeat thread
  renews every owned lease every 20 s, whether or not the runner thread is
  making progress.
- `backend/app/repositories/challan_repository.py:103-148`: `end_overdue`
  ends `checking` and claimed `starting` checks only when their lease runs
  out. They have no absolute deadline.
- `backend/app/services/integration/challan_site.py:319` (`page.evaluate(_ROWS_JS)`),
  `:288`/`:350` (`handle.json_value()`), `:284` (`page.evaluate(_BASELINE_JS)`):
  Playwright's `page.evaluate` and `json_value` take **no timeout**. The
  context's default timeout does not apply to them.

Scenario: during `submit()` the government page's renderer hangs. Causes
include a busy-looping Angular page, a frozen tab under memory pressure next
to OCR in a 3 GB container, or a stuck decryption script. `page.evaluate`
never returns. The runner thread is stuck, but the heartbeat thread keeps
renewing the lease. The check stays in `checking` forever, and every other
check owned by this runner stays stuck too: CAPTCHAs already shown expire,
while answered ones and claimed starts hang. All of them count toward
`CHALLAN_MAX_OPEN`. After three, every new "View challan" gets 429 until
someone restarts the worker. The worker heartbeat stays green, so the admin
overview shows nothing wrong.

Suggested fix (small):
1. Add a watchdog. The runner records `self._last_progress = time.monotonic()`
   at the start of every `step()` and after each page action. `_heartbeats`
   renews only while `monotonic() - _last_progress < e.g. 5 min`. Without
   renewals the lease runs out and `end_overdue` fails the checks as
   "interrupted". If possible, also close the browser from the heartbeat
   thread via `browser.close()`: Playwright objects are not thread-safe, so
   safer is to set a flag and let the process be restarted.
2. Add an absolute deadline as a backstop in `end_overdue`. Fail `checking`
   whose `updated_at` is older than ~10 min, and claimed `starting` older than
   ~5 min, with their own message.
3. Wrap the evaluate calls in timed waits where possible
   (`page.wait_for_function(..., timeout=...)` returns a value too). Add a
   test that freezes a fake session's `submit` and checks that the check ends.

## Should fix

### S-1: One runner thread does everything, and a check's duration is unbounded

`challan_site.py:318-338, 340-367`; `challan_runner.py:153-176`.
Each row with an eye button can take up to 10 × `PICTURE_TIMEOUT_MS` (30 s)
when the viewer misbehaves. The number of rows has no limit: the results page
is a *fleet* table, so a transport operator's vehicle can have dozens of
challans. With 20 rows and a slow image API, one `submit()` can block the
runner for 10 minutes or more. Meanwhile other employees' answers sit in
`checking`, "new CAPTCHA" requests wait, and claimed `starting` checks wait.
The waiting CAPTCHAs keep ageing toward the 5-minute expiry.
Fix: give each check a total picture budget (for example 60 s and/or 30
pictures, after which the item gets `picture_count` without pictures). Make
`_work` handle answers before picture fetching, or fetch pictures in a second
pass. Answered checks would then show amounts quickly, and pictures could be
read after the result is saved.

### S-2: A picture can be stored under the wrong challan

`challan_site.py:162-179` (`_VIEWER_STATE_JS`), `:345-350`.
For each row the first wait uses `prev=None`. So any *visible* `img.viewer-img`
with any `src` is accepted at once as picture 1 of the new row. Two cases on
the real Angular site:
1. The modal component is reused and keeps the previous row's `[src]` until
   the encrypted image answer for the new row arrives.
2. `_close_viewer` failed. Its errors are swallowed at `:369-378`, so the
   viewer stays open.

In both cases row N+1 is given row N's picture. Employees could show a
customer the wrong evidence photo. The fixture hides this: its close button
removes `src` (`challan.html:95-98`), and every row's first picture is the
same "Picture 1" image, so the test at `test_challan_site.py:74-76` cannot
tell which row a picture came from.
Fix: pass the last `src` read for the previous row as `prev` for the next
row's first wait. Check that the viewer is hidden before clicking the next eye
button, and skip pictures for the row if it is not. In the fixture, keep the
old `src` on close and draw a picture per row (for example
"GA…789 #1"), then assert it.

### S-3: Messages already on the page are taken as the outcome of a submit

`challan_site.py:63-78, 281-296`.
Only the body-text counts (no records / wrong captcha) are compared against a
baseline. A *visible* `.alert-warning`, `.alert-danger`, `[role="alert"]` or
toast that was **already on the page** ends the wait on the first poll. Two
ways this goes wrong:
- A permanent notice banner, such as a common government "beware of fake
  sites" alert, makes every submit `failed` with the banner text. If the text
  contains "not found", the result is a false `no_records`.
- The "Invalid captcha" toast from the previous try is still showing because
  toastr timeouts are often 5-10 s, and the employee re-types quickly. The
  stale toast is read again, classified `wrong_captcha` and costs a try,
  possibly the third, which ends the check.

The same applies to a SweetAlert that `_dismiss_popup` could not close
(`:298-307` only logs).
Fix: in `_BASELINE_JS`, record the set of visible message elements and their
texts before clicking, and in `_OUTCOME_JS` ignore elements that were present
with the same text. Before submitting, wait until no `.swal2-popup` is
visible, or fail clearly.

### S-4: Results are read as soon as "Total" appears, so a slow render can give a false "no records"

`challan_site.py:59-61, 334-336`.
`_OUTCOME_JS` returns `results` once `.results-table-for-fleet` contains the
word "total". The element's visibility and rows are not checked. If the site
renders the summary line before the per-state tables (two Angular change
cycles, or rows filled after a second decrypt), `_read_results` sees zero
rows. With `Total : 0` it returns **`no_records`**, which is wrong. Otherwise
it raises `PAGE_CHANGED`. It is equally possible that the template is in the
DOM, hidden, before any search. The results page has been seen only once, so
neither case can be ruled out.
Fix: require the container to be visible. Wait until the row count equals the
parsed total, or is stable over two polls of ~500 ms, before reading. Treat
`total==0` as no records only when the site also says so.

### S-5: Unseen site answers give the "failed unexpectedly" message after a 60 s wait

`challan_site.py:287`; `challan_runner.py:171-175`.
Wrong-CAPTCHA and no-records messages on the real site have not been seen
yet. If the site just redraws the CAPTCHA after a wrong answer (a common
pattern), or shows the message in an element the selector list misses,
`wait_for_function` times out after 60 s. The Playwright `TimeoutError` is not
a `ChallanSiteError`, so the check fails with the generic message, and the
log has only `TimeoutError`. Slow internet ends the same way, with no "site
did not respond" wording.
Fix:
- Also end the wait when the CAPTCHA `src` changes without results. Treat that
  as `wrong_captcha` after ~2 s of quiet.
- Map a `TimeoutError` during submit to `ChallanSiteError(NOT_REACHABLE)`.
- On an unclassified outcome, log the matched selector name (not the text) so
  the next mapping session can see what happened.

### S-6: Answering while a new CAPTCHA is being fetched types the old answer into the new CAPTCHA

`challan_service.py:248-265, 268-276`; `challan_runner.py:168-170, 202-218`.
Sequence:
1. The employee presses "new CAPTCHA", which sets `refresh_requested`. The old
   picture is still served (`captcha_waiting` stays true).
2. The employee answers the old picture: status `checking`.
3. The runner has already read the to-do list. It clicks refresh on the page,
   then `_save_captcha(from_status="waiting_captcha")` returns False without
   any other action.
4. Next step: the runner types the answer for the old picture into the new
   CAPTCHA. The answer is wrong and a try is lost.

The same happens whenever the screen answers an older `captcha_version`.
Fix: `answer()` returns 409 while `refresh_requested` is true, or
`captcha_waiting` is false while a refresh is pending. Better: accept an
optional `captcha_version` in `ChallanAnswer` and return 409 on a mismatch.
That is an additive contract change, so it needs owner review.

### S-7: CI never runs the real-provider tests

`backend/tests/test_challan_site.py:30-37` skips when Chromium is missing.
The backend CI job (`.github/workflows/ci.yml:164-178`) runs `uv sync` and
`pytest` but never `playwright install`. So in CI the 4 browser tests skip
silently, and only the fake provider is tested. They passed locally (above).
`.github/**` belongs to the project owner, so this is a **request to the
owner**: add `uv run playwright install --with-deps --only-shell chromium`
before "Test backend". Then either make the skip fail when `CI=true`, or set an
env var that turns the skip into a failure.

### S-8: The browser can reach the private `data` network, and `CHALLAN_ENTRY_URL` is not checked

`challan_site.py:421-430`; `config.py:61-63`; `infra/compose.prod.yaml:101-114`.
Chromium runs in the worker on the `data` network with Postgres, Redis and the
API. Any script the government page loads (third-party analytics, an ad, or a
compromised CDN) can send requests from inside that network to
`http://api:8000`, `http://redis:6379` and `postgres:5432`. Redis 7 drops
HTTP-looking commands and the API requires a session, but no layer is needed
there at all. The entry URL also accepts any scheme, including `file://`,
which the tests use.
Fix:
1. `context.route("**/*", ...)` that aborts requests whose host is not
   `*.parivahan.nic.in` / `*.parivahan.gov.in` (plus the CDNs seen in the
   mapping) or that resolve to private, loopback or link-local addresses.
2. A settings validator: in production, `challan_entry_url` must be `https://`
   on an allowed host. `file:` is allowed only when `APP_ENV=test`.

## Nice to have

- **N-1** `challan_site.py:398-409`: if the Playwright driver process dies,
  `self._playwright` stays set and every later `launch` fails. Every check then
  fails "browser not installed" until the worker restarts. On a launch
  failure, call `self.shutdown()` so the next try starts fresh.
- **N-2** `challan_site.py:266-270`; `routes/challans.py:87-89`: CAPTCHA bytes
  from the site are neither size-capped nor type-checked, and are always served
  as `image/png`. A JPEG, SVG or huge data URI would be stored and served as
  is. `nosniff` + `sandbox` CSP make this safe, but the employee would see a
  broken picture. Check the PNG/JPEG magic and a size limit (~200 KB). Fall back
  to the element screenshot, which is always PNG.
- **N-3** `challan_site.py:357`: pictures are capped at 5 MB each and 10 per
  challan, but not per check. 50 rows × 10 × 5 MB can be held in memory (the
  base64 string in the JS bridge as well) in a 3 GB container shared with OCR.
  Add a per-check byte budget, which pairs with S-1.
- **N-4** `challan_service.py:249-253`: `answer()` locks row X FOR UPDATE and
  then runs `end_overdue`, which updates other overdue rows. The runner's
  `end_overdue` at `challan_runner.py:98` may hold one of those rows and wait
  on X. That is a possible deadlock when two CAPTCHAs expire together. It is
  rare, and Postgres aborts one side, but the API then returns 500. Run
  `end_overdue` before taking the row lock, or catch `DeadlockDetected` and
  retry once.
- **N-5** `challan_runner.py:342`; `worker.py:484-486`: the error back-off
  `time.sleep` (up to 30 s) cannot be interrupted, and `join(timeout=15)` can
  expire before the runner's `finally: shutdown()` runs. The checks are then
  cleaned up only by lease expiry (90 s). Use a stop `Event.wait()` in place
  of `time.sleep`.
- **N-6** `schemas/challan.py:65-69`: the answer allows at most 6 characters.
  That fits the CAPTCHAs seen so far, but if the site lengthens them, every
  answer gets 422. 8 would give headroom (the DB column is `String(6)`, so a
  migration is needed). Tolerating spaces between characters would also help.
- **N-7** `challan_site.py:431-438`: every failure in `start()` is reported as
  "did not respond", including a missing `#RC` or placeholder, which means the
  page changed. Say `PAGE_CHANGED` when the page loaded but a selector was
  missing.
- **N-8** Dockerfile `:34-36, :50`: `--with-deps` runs apt in the final stage
  as root and adds the Chromium system libraries and fonts to the single image,
  the API included (roughly a few hundred MB). The non-root `crm` user can read
  `/opt/ms-playwright` (created 755 by root), and `PLAYWRIGHT_BROWSERS_PATH`
  stays set at run time, so lookup is fine. Still, `HOME=/app` cannot be
  written by `crm`. Please smoke-test once:
  `docker compose -f infra/compose.prod.yaml run --rm worker python -c "from playwright.sync_api import sync_playwright as s; p=s().start(); b=p.chromium.launch(); print(b.version); b.close(); p.stop()"`.
  A separate worker image later would keep the API image small.
- **N-9** Tests: no concurrency tests (two runners claiming the same
  `starting` row, or parallel starts racing the cap; the code looks right).
  The fixture renders results synchronously, so S-4 is not covered, and its
  viewer clears `src` on close, so S-2 is not covered.
- **N-10** `challan_service.py:146`: every `GET /challan-checks/{id}` poll on
  an open check runs three table-wide UPDATEs and a commit. This is fine at a
  single centre's scale. If polling becomes frequent, an `updated_at`-guarded
  query is cheaper.
- **N-11** Trial script (`f8a586d`, `scripts/trial/trial.sh`): `use_real_challan`
  appends **two** lines, a comment and `CHALLAN_PROVIDER=echallan`, not one.
  It does so only when `grep -q '^CHALLAN_PROVIDER='` finds no such line, so
  it runs once and never changes an existing value. It does not read or print
  any value from the env file: `grep -q` prints nothing, and the echo is a
  fixed sentence. This is acceptable and matches the existing
  `use_local_ocr`. It is noted only because the brief said "one line".

## Checked and found fine

- **Authorization and record-level access**: every route goes through
  `CurrentUser`. Check, CAPTCHA, answer, new-captcha and picture all resolve
  `_visible_check` → `vehicle_service.get_visible`, and give 404 (not 403) for
  vehicles the user cannot see. The picture route also requires
  `item.check_id == check_id` (`challan_repository.py:87-100`). Permission
  matrix entries were added and pass.
- **CSRF**: the POST routes use the existing `get_current_user` CSRF check, and
  `test_post_needs_csrf` covers it.
- **No caching or sniffing** of private images: `Cache-Control: no-store`,
  `nosniff`, and `CSP default-src 'none'; sandbox` on the CAPTCHA and
  pictures. Picture bytes must start with JPEG/PNG magic before they are stored
  (`challan_runner.py:59-64, 270-271`). The DB also enforces a 5 MB check
  constraint.
- **Audit**: starting a check and every picture view are audited with ids
  only.
- **Logging**: no registration numbers, CAPTCHA answers, site texts or
  pictures are logged. Only check ids, outcomes and exception type names.
- **Personal data**: the masked violator-name column is never read.
- **Idempotent start**: `pg_advisory_xact_lock` serializes starts. Under READ
  COMMITTED, the later `count_open` / `open_for_vehicle` see the previous
  holder's commit, so the cap and one-open-check-per-vehicle hold under races.
  A repeat start returns the open check.
- **Claims**: `FOR UPDATE SKIP LOCKED` with a unique `runner_id`
  (hostname:pid:random) per process, so two workers never share a check. A
  restarted container with PID 1 still gets a new id. `_save_captcha` and
  `_finish` re-lock the row and check owner and status, so API-side expiry or
  "interrupted" wins cleanly. Pages of ended checks are closed on the next
  step.
- **Threads**: Playwright objects are created lazily and used only on the
  runner thread (`make_provider` only builds the object). `shutdown` runs in
  that thread's `finally`. The heartbeat thread touches only the DB, and every
  DB use opens its own short Session. No ORM objects cross sessions: the
  runner copies them to tuples.
- **Browser resources**: one browser per worker and one context per check
  (no shared cookies, downloads off, service workers blocked). The context is
  closed on every end path. The browser shuts down after 5 idle minutes.
  `--disable-dev-shm-usage` is set, and `shm_size: 512m` is already set.
- **Integer ids** everywhere; no UUIDs.
- **Migration** `a7b8c9d0e1f3`: revises the current head `d2e3f4a5b6c7`.
  Upgrade creates 3 tables, indexes, check constraints and cascades.
  Downgrade drops everything in reverse order, including the partial index.
- **Clean-up**: pictures are deleted after 7 days in batches, and leftover
  CAPTCHA images are cleared. `challan_pictures` is in the `unfinished`
  re-run list. Summaries and items are kept, as documented.
- **Test quality**: no existing test was weakened. The only edits to existing
  tests add the two new clean-up counters and the permission-matrix rows.
  `test_challan_checks.py` drives the real `ChallanRunner` with the fake
  provider and the real DB, covering expiry, interrupted, never claimed,
  ownership, idempotency, cap, access, CSRF, clean-up and `run_forever`.
  `test_challan_site.py` drives the real `EChallanProvider` against
  `file://` fixtures, never the internet.
- **Contract**: additive only (see above).
- **Dependency**: `playwright>=1.65,<1.66` is justified (headless browser for
  the DOM-only site). It is pinned through `uv.lock`, and the browser build is
  fixed by that version.

## Resolution (owner, 20 Dec 2026)

Fixed in `feat/backend-challan-check` commit 2d0ca08 (on d6ed244); no contract change.

- B-1: leases renew only while the runner makes progress (4 min); after 10 min stuck the worker stops and Docker restarts it. Absolute deadlines: claimed start 3 min, checking 6 min after the answer, any open check 20 min. Every page call goes through `wait_for_function` with a timeout. Tested (a hung answer frees its cap slot).
- S-1: per-check picture budget (45 s, 5 MB, 30 pictures); other checks' answers are served between rows. Tested.
- S-2: a row's first picture must differ from the last one read; the viewer must close before the next row. Fixture now keeps the old picture while loading and draws per-row pictures; test compares stored bytes per row.
- S-3: messages visible before submit are ignored. S-4: rows are read when they match "Total : N" or stop changing for 1 s; zero rows are "no records" only when the site says so.
- S-5: timeouts give "The e-Challan site did not respond. Try again."; a silent CAPTCHA redraw counts as a wrong answer.
- S-6: answering while a new CAPTCHA loads → 409.
- S-7: owner branch `owner/challan-contract` 6d5e49e installs headless Chromium in the backend CI job when Playwright is present.
- S-8: all browser requests go through `context.route`: only http/https to `CHALLAN_ALLOWED_HOSTS` (default parivahan.nic.in, parivahan.gov.in) that resolve to public addresses, plus data:/blob:; production requires an https entry URL on those hosts. Watch the worker log for "blocked a request to …" on the first real lookup.
- N-1, N-2, N-4, N-5, N-7, N-10 fixed. N-3 (covered by S-1), N-6, N-8 (container smoke test was run by hand: Chromium launches as the `crm` user), N-9, N-11 not done.
- Docker: `libatomic1` added (the arm64 build failed without it). The backend image grows from about 0.5 GB to about 2 GB on disk; splitting a worker-only image is left to the owner.

Checks on the combined build (main + owner/challan-contract + both feature branches + feat/frontend-multipage-upload): backend 2332 passed, frontend 914 passed, e2e passed.
