# Review: Customers Phase 2 (backend)

- Backend branch: `feat/backend-customers-phase2`, commit `5a45649` (on `origin/main` `0607b1d`)
- Contract: local branch `owner/customers-phase2-contract`, `docs/contracts/openapi.json`
- Owner rules checked against: 12 Dec 2026. Nothing is masked on screens, in the API or in exports (Aadhaar, PAN, chassis, engine, phone). Server logs stay masked. Unmasking itself is not a defect.
- Reviewer: independent review agent. I read the full diff (64 files) and ran the backend checks in a scratch worktree with the owner's contract copied in.

## Verdict

**Approve with follow-ups.** I found no blocking defect.

- Authorization on the new routes is correct. Every read and attach path goes through one guard (`_visible`): only the uploader or an admin, 404 for anyone else, and the denial is audited.
- Using a read is atomic. The row is locked `FOR UPDATE` with `populate_existing`, `consumed_at` is set in the same transaction as the customer, and cleanup skips locked rows.
- The greeting cannot be used for injection. It uses plain `str.replace`, not `str.format`, and the URL is encoded with `quote(..., safe='')`.
- Spreadsheet formula escaping still applies to the full values. The tests now expect `'+91 98765 43210`.
- No personal data goes into audit details or logs.
- The contract matches the code exactly.
- I found no leftover masking on screens, in the API or in exports.

Two substantive issues should be fixed before or soon after merge: the migration downgrade fails (S-1), and `visit_count`/`last_visit_at` tell employees about jobs they cannot see (S-2).

## Findings

### Blocking

None.

### Substantive

**S-1: Downgrade fails once any read has been attached after OCR finished** (`backend/migrations/versions/c7d8e9f0a1b2_customers_phase2.py:178`; `backend/app/services/document_read_service.py:319`; `backend/app/models/ocr.py:42-44`)

`attach()` copies `read.task_id` into `OcrResult.task_id`, so the customer's document's OCR result points at a `document_read_ocr` background task. `ocr_results.task_id` has a plain foreign key to `background_tasks.id` with no `ON DELETE` rule. The downgrade runs `DELETE FROM background_tasks WHERE task_type = 'document_read_ocr'`, which hits that row and fails with a foreign-key violation, so the downgrade aborts.

At runtime this is safe: the cleanup job already skips tasks that an OCR result names (`cleanup_service.py:85`). Only rollback breaks.

- Fix: in the downgrade, first run `UPDATE ocr_results SET task_id = NULL WHERE task_id IN (SELECT id FROM background_tasks WHERE task_type = 'document_read_ocr')`. Alternatively, do not copy `task_id` in `attach()`. The OCR result would then have no task, the same as a result written by a person.
- Add a test: upgrade, then attach a finished read, then downgrade.

**S-2: `visit_count` / `last_visit_at` count every job, including ones the viewer may not see** (`backend/app/repositories/customer_repository.py:12-27` and `:120`; `backend/app/services/customer_service.py:73`, `:96`, `:172`)

`balance_due` is limited to the viewer's jobs: all jobs for admins, actively assigned jobs for employees (`_balances`). The new visit numbers are not. They count all non-cancelled jobs, so an employee learns how many jobs a customer had in the last year and when the latest one was created, including jobs they are not on. The default "regular" sort also orders the employee's list by those hidden jobs.

This is a small leak: counts and timestamps only, no job details. But it breaks the record-level rule the balance column follows.

- Fix: either pass the viewer's job visibility (`job_repository.visible_to`) into `visits_subquery`, or get an owner decision that visit counts are customer-level facts that every staff member may see. Then record that decision in the schema comments and add a test.

### Notes

**N-1: The customer list scans every job on every page load** (`customer_repository.py:120`)

`visits_subquery()` is called without `customer_ids`, so each list request groups all non-cancelled jobs. The new `(customer_id, created_at)` index helps, but the `status != 'cancelled'` filter still reads the table rows. That is fine at one centre's volume. Revisit it if the jobs table grows past about 10^5 rows: options are a partial index on non-cancelled jobs, or a stored counter. There is no N+1: list, detail and duplicate summaries each use one query.

**N-2: Viewing vehicles and intake readings is no longer audited** (`vehicle_service.py:181-188`, `vehicle_intake.py:445-453`)

With masking gone, the `vehicle_identifiers_viewed`, `vehicle_intake_viewed_full` and `*_reveal_denied` audit entries were removed. The tests were updated to match (`test_vehicles.py`: the actions are now only `["vehicle_created"]`). OCR views are still audited (`ocr_viewed` / `ocr_sensitive_viewed`). This follows from the owner's decision, and the audit criteria do not require logging every vehicle view. It is still a drop in traceability for full chassis and engine numbers, and the owner should confirm it on purpose.

**N-3: The downgrade leaves unused reads' files behind, and the "daily file check" it mentions does not exist** (`c7d8e9f0a1b2_customers_phase2.py:166`)

The docstring says "the daily file check can find them". I found no storage orphan scan in `app/`, `scripts/` or `infra/`. After a downgrade, encrypted Aadhaar/PAN files would stay in storage with nothing pointing to them. Either delete them in the downgrade (list their `storage_key`s before dropping the table), or correct the comment.

**N-4: A finished read and a normal upload can end in different document statuses** (`document_read_service.py:331`)

After OCR, a normal upload always moves to `needs_review` (`ocr_handler.py`). An attached read that OCR had finished moves to `needs_review` only if `document_needs_check` is true. Otherwise it stays `uploaded` with a completed OCR result. With the shipped Aadhaar/PAN types, which need checking, the result is the same. The difference shows only if an admin turns off checking for those types. Then the OCR result cannot be reviewed or applied, because `ensure_needs_check` refuses with 422. That is arguably correct, but it is a difference from the normal flow.

**N-5: Uploads of reads are not limited** (`document_read_service.py:136`)

Any signed-in user can upload any number of reads. Each one is stored and sent to OCR, and cleanup removes only 100 per maintenance pass. This is low risk on an internal app. A per-user cap on pending, unused reads (for example 20) would stop a stuck client from filling the OCR queue.

**N-6: A failed denial rolls back the caller's session** (`document_read_service.py:200`)

`_visible` calls `db.rollback()` before it audits a denial. Inside `create_customer` nothing has been written by then, so no harm today. If a later change writes something before `lock_for_attach`, that work would be silently discarded. Keep `lock_for_attach` as the first statement, and add a comment that says so.

**N-7: The birthday notification is claimed for the day even when no customer has a birthday** (`birthday_service.py:176-180`)

`DailyRun` is inserted before counting. A customer created later that day with today's birthday gets no notification. They still appear in GET /customers/birthdays. This matches "once a day"; I note it only for the owner's awareness.

## Areas checked with no finding

- **Access to `/document-reads`:** POST is open to staff. GET and attach are for the uploader or an admin. Another user gets 404, and the denial is audited (`document_read_access_denied`). A missing id gets the same 404, so ids cannot be enumerated. A read past 24 hours gets 404 even for its owner. Tests: `test_only_the_uploader_or_an_admin_sees_a_read`, `test_another_persons_read_cannot_be_used`.
- **Using a read once, and races:**
  - Two creates with the same read: the second waits on the row lock, then sees `consumed_at` and gets 409.
  - A refused duplicate rolls back, which releases the lock and leaves the read unused (test present).
  - The worker saves its result under the same lock, and skips the read if it is used or no longer pending.
  - Cleanup uses `FOR UPDATE SKIP LOCKED` and deletes files only for unused reads. Attach checks expiry under the lock, so a read cannot be attached and deleted at the same time.
  - Upload deletes the stored file if its database write fails.
  - Storage keys are random per save, so no two rows share a file.
- **Encryption:** the OCR result is stored encrypted with the read's own context. When attached, it is decrypted and encrypted again with the document's `(id, 1, "extraction")` context. GET `/document-reads` returns only name, address, date of birth and gender; the Aadhaar number stays encrypted.
- **Worker:** temporary errors raise `TaskError` and are retried. Unsupported files raise `PermanentTaskError`. When retries run out, `on_final_failure` marks the read failed, and `recover_stuck` catches any read missed by that hook. The provider is called before the lock is taken. `CODES[read.document_type]` works because `DocumentReadType` is a `StrEnum`.
- **Birthdays:** "today" is `business_today` (Postgres, Asia/Kolkata). The notification is deduplicated by a `DailyRun` claim taken under an advisory lock, and by `uq_notifications_event` on `birthdays:<IST date>`. Birthdays on 29 Feb are listed on 28 Feb only in non-leap years. People born in the requested year are left out. Age is the year difference, which is correct on the birthday itself. Date-of-birth validation uses IST "today" and 1900-01-01 as the earliest date, and the database has a matching check.
- **WhatsApp link and greeting:** `greeting_for` uses `str.replace`, so `{0}`, `{name.__class__}` and the like stay as written. The link is `quote(message, safe='')`. Only Indian mobile numbers get a link. Only admins can change the greeting. The audit entry records the key and length, not the text.
- **Audit and logs:**
  - The customer audit records changed field names only, so date of birth and gender values are not logged.
  - Read audits carry type, content type, size, customer/document ids, missing field keys and the failure reason (taken from fixed messages).
  - The notification body is a count, with no names.
  - The new code writes one log line (`delete_expired`), and it holds only an id.
  - The logging masks in `app/core/logging.py` are unchanged.
- **Unmasking is complete:** no calls to `mask_phone`, `mask_identifier` or `mask_value` remain in response, export or PDF paths. `mask_value` is kept but unused. The `phone_masked`, `masked`, `identifiers_masked` and `values_masked` fields are kept for older clients, always full or false. Receipts issued before 12 Dec keep the masked phone frozen in their snapshot, which is correct for a reprint.
- **Formula escaping:** `FORMULA_STARTS` is unchanged and applies to the full values. Exported phone numbers starting with `+` become `'+91 …` (tests `test_vehicle_export.py`, `test_phase4_flows.py`).
- **Payments and idempotency:** the only change is the phone in the snapshot, plus the read-only `balance_after` and `service_name`. The idempotency key and replay path are untouched. `test_retry_at_the_counter_never_charges_twice` and the idempotency tests pass.
- **Migration:**
  - New columns are nullable and come with check constraints.
  - The `background_tasks` and `notifications` check constraints are dropped and recreated as supersets.
  - The downgrade deletes rows of the new kinds before restoring the narrower checks. The exception is S-1.
  - New indexes match the models.
- **Contract:** the backend's `app.openapi()` equals `owner/customers-phase2-contract:docs/contracts/openapi.json` (`True`; the check script's contract step also passed).
- **Tests (rule 10):** I compared every changed assertion with its old version. Each mask assertion was replaced by a full-value assertion, not removed. Four kinds of assertion were dropped on purpose because they asserted masking itself: "full number never in a cell", "full number not in the PDF", "a reveal returns 403", and "reveal is audited". The audit-log secrecy check in `test_phase3_flows.py` was kept and narrowed correctly: the phone and Aadhaar are still absent from the audit log, and the Aadhaar is still absent from snapshots. The permission matrix lists all five new routes. No tests were skipped or deleted.
- **Missing tests (non-blocking):**
  - Concurrent double attach, from two sessions.
  - The downgrade (see S-1).
  - Employee visibility of `visit_count` (see S-2).

## Checks run

In a detached scratch worktree of `5a45649`, with the owner's contract copied in:

`TEST_DATABASE_URL=postgresql+psycopg://csc_test:csc_test_only@localhost:5433/csc_crm_test bash scripts/check.sh backend`

| Step | Result |
|---|---|
| Dependency lock (`uv lock --check`) | PASS |
| Ruff lint | PASS |
| Ruff format | PASS |
| pytest | PASS: 1909 passed in 164.64 s |
| OpenAPI contract in sync | PASS |

The script printed "All required checks passed." and exited with code 0. No manual server was run against `csc_crm_test`. The scratch worktree was removed afterwards.

## Resolution (13 Dec 2026)

Fixed in e4541c1 on `feat/backend-customers-phase2`:

| Finding | Outcome |
|---|---|
| S-1 | Attached OCR results no longer name the read's task; the downgrade clears any such reference first. Downgrade/upgrade test added and run on the test DB. |
| S-2 | Owner decision: a visit counts whoever served the customer. Kept, with a code comment. |
| N-3 | Docstring corrected; the downgrade does not delete unused read files (stated plainly). |
| N-4 | An attached read ends exactly like a normal upload of that type. Test added. |
| N-7 | A day with no birthdays is not claimed. Test added. |
| N-2 | Owner decision: no masking, so viewing full vehicle numbers is not audited. |
| N-1, N-5, N-6 | Left as notes (N-6 got the suggested comment). |

Backend check after the fixes: 1913 passed, contract in sync.
