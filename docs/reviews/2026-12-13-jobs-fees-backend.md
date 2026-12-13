# Review: three job states, remarks and follow-ups, two fee types (backend)

- Backend branch: `feat/backend-jobs-fees`, commit `6e55099` (on `origin/main` `96c59fb`)
- Contract: local branch `owner/jobs-fees-contract` (`eca6144`), `docs/contracts/openapi.json`
- Owner decisions treated as approved, not defects (12 Dec 2026):
  - JobStatus is pending/completed/cancelled, and old open states migrate to pending.
  - Cancel is admin-only.
  - There is no submit step and no document gate on completion.
  - FeeType is expense/department (service and third_party become expense).
  - The breaking contract changes in `eca6144`.
  - Defaults: the follow-up is 10:00 IST on the due date, else now + 24 h. The reminder goes to the first active assignee, else the creator. An `end_service` remark is allowed on a completed job. `override_document_check` is kept and ignored. Queued pre-migration exports with old filters may fail.
- Reviewer: independent review agent. I read the full app and migration diff (30 files) and the test diff (18 files). I grepped the whole backend for removed statuses and fee types, and ran the backend checks in a scratch worktree with the owner's contract copied in.

## Verdict

**Approve with follow-ups.** I found no blocking defect. Three should-fix items (S-1 to S-3) concern dashboard counts after a reopen and reminder delivery edge cases. None of them corrupts data.

What I checked and found correct:

- **The data migration is correct.**
  - Jobs in `in_progress`, `waiting_for_documents` and `submitted` get one history row each (`old -> pending`, `changed_by` NULL, fixed reason), and then become `pending`. This happens before `ck_jobs_status` is narrowed, which is valid because `pending` was already allowed. Earlier history is not rewritten. `ck_job_status_history_status_changed` holds, because old ≠ `pending` for every inserted row.
  - Fees: the constraint is dropped first, `service`/`third_party` become `expense`, and the constraint is then recreated. Amounts are untouched, so per-job totals and the money invariant (billed = received + pending − overpaid) are unchanged. Only the per-type split merges. `FeeTotals` is built from the `FeeType` enum, so `expense` = old service + third_party.
  - Receipt snapshots are not touched. `SnapshotFee.fee_type` is a free `str` and `label` is optional, so old snapshots still validate. They reprint through `LEGACY_FEE_LABELS` with their original labels. New snapshots freeze `label`.
  - Constraint and index names are explicit and match the models: `ck_jobs_status`, `ck_job_fees_fee_type`, `ck_notifications_kind`, `ck_job_updates_outcome`, `ck_job_updates_follow_up_at`, `fk_job_updates_*`, `ix_job_updates_job_id_id`, `ix_jobs_follow_up_pending`. The partial index predicate is identical in the model and the migration. The revision chains on `d1e2f3a4b5c7`.
  - The models' `NOTIFICATION_KINDS` was missing `birthdays` (a pre-existing drift). It is now fixed, and the migration's OLD/NEW kind lists include it.
- **The downgrade is safe and documented as lossy.**
  - Every job is pending, completed or cancelled, which was valid before.
  - `expense` becomes `service`, so former third_party fees come back as service.
  - `follow_up_due` notifications are deleted before the kind constraint is narrowed.
  - `job_updates` and `follow_up_at` are dropped, so remarks are lost on downgrade. This is stated in the docstring.
  - Reopen history rows (`completed -> pending`) are valid for the old code.
  - `test_migration_downgrade_is_reversible` runs downgrade → upgrade for real.
- **Removed values have no other references.** A grep of `backend/app` and the migration env for `in_progress|waiting_for_documents|submitted|third_party|ready_to_resume|'service'` (including SQL strings) finds them only in `JobHistoryStatus`, comments and `LEGACY_FEE_LABELS`. Exports (`JOB_STATUS_LABELS`), the PDF, workers, the dashboard, the work queue and readiness are all updated. No CLI references them.
- **Locking is safe.** `add_update` takes the job row lock (`get_job_for_update`) before reading status. Status changes, cancel and payments take the same lock first, so an update, a status change and a payment serialise. The `_record_received` checklist read stays under the job lock, as before.
- **Permissions are correct.**
  - Both new routes use `CurrentUser`, so inactive users are refused at sign-in or session level.
  - `ensure_job_access` returns 404 to an employee who is not actively assigned (tests cover a never-assigned employee and one taken off the job).
  - Admins can act on any job.
  - Cancelled jobs return 409 on POST; GET still lists their updates.
  - The routes are in the permission matrix, and CSRF is enforced on POST (tested).
- **Timezones are handled correctly.** The request uses `AwareDatetime`, so naive datetimes get 422 (tested). The default is `datetime.combine(due_date, 10:00, ZoneInfo("Asia/Kolkata"))`, which is tz-aware. "Now" is UTC-aware everywhere. The DB columns are `timestamptz`. The export renders in IST. The reminder event key is built from `timezone('UTC', follow_up_at)` with microseconds, so it is stable whatever the session timezone is.
- **Reminders are sent once.** The worker takes a `pg_try_advisory_xact_lock` (a second worker returns 0) and uses an anti-join on (job, event key). The insert uses `ON CONFLICT DO NOTHING` on `uq_notifications_event (user_id, event_key)`. A new follow-up time gives a new key. An update, completing or cancelling settles open `follow_up_due` notes for everyone. Rows with no recipient are filtered in SQL, so they never use up the batch.
- **No personal data reaches logs.** The audit record keeps `remark_length` only, never the text (tested). The remark is not logged. Notification text uses the job title and customer name, as `job_assigned` already does.
- **Exports escape remarks.** The new export columns go through `_cell`/`safe_text`, so a remark starting with `=` is written as text (tested with `"=Call back"`).
- **The contract matches.** See the checks below for the contract-drift result.
- **No tests were weakened (rule 10).** I compared every removed or rewritten test:
  - The removed tests (`submit_blocked…`, `admin_override_needs_reason…`, `override_submit_also_records…`, `submit_refused_with_missing_photo`, `unverified_aadhaar_still_blocks_submit`, `closed_job_cannot_change_status`) cover behaviour the owner removed.
  - Each has a replacement asserting the new rule: completion is not blocked, the override is ignored and not audited, received items are still recorded on completion, and cancelled jobs cannot change status.
  - `test_reject_and_submit_race` became `test_reject_and_complete_race`. It still asserts the lock wait (`blocked`), and now asserts the outcome (completed, document rejected) instead of the old 422.
  - The lifecycle, allowed-move, validation, audit and dashboard tests are mechanically retargeted. Their assertions are as strict as before.

## Findings

### Blocking

None.

### Should fix

**S-1. Dashboard completion counts double-count reopened jobs and keep counting reopened ones.**
`backend/app/repositories/dashboard_repository.py:55-65` (`completed_today`, `completed_this_month`) and `:81-91` (`workload` "completed this month").

- These count `job_status_history` rows with `new_status = 'completed'`. That was correct while completed was final.
- Now a job can go `completed → pending → completed`, through `/status` or a `follow_up` then `end_service` update. Each cycle adds another completion row.
- Scenario: an employee completes a job, the customer comes back the same day, and the employee posts a `follow_up` then `end_service`. `completed_today` shows 2 for one job.
- A job completed and then reopened (now pending) still counts as completed this month, and also counts as open.
- Fix: count distinct `job_id` and require the job's current status to be `completed`. Use `count(distinct JobStatusHistory.job_id)` with a filter `Job.status == 'completed'`, or count only each job's latest completion row. Add a test that reopens and re-completes a job.

**S-2. A reminder can land on a job that was just completed or cancelled, and is then never settled.**
`backend/app/services/follow_up_service.py:61-86`.

- The worker reads due jobs in one statement without locking them, then inserts notifications in later statements.
- Under READ COMMITTED this can happen:
  1. The worker's SELECT sees job J as pending and due.
  2. A user's `end_service` (or cancel) locks J, runs `follow_up_answered`/`job_closed` (nothing to settle yet), and commits.
  3. The worker inserts the `follow_up_due` notification.
- The recipient now has an unread "what is the status of job …?" for a completed or cancelled job. Nothing will settle it, because `job_closed` has already run.
- The window is small, but the worker runs every loop.
- Fix: lock the candidate rows with `.with_for_update(of=Job, skip_locked=True)` on the select. Postgres then re-checks `status = 'pending' AND follow_up_at <= now` on rows changed since the snapshot, and skips rows a user is changing right now. The alternative is a single `INSERT … SELECT` that re-checks the job's status. Lock order stays job-first, which matches every other writer.

**S-3. After reassignment or deactivation, a due follow-up reaches nobody.**
`backend/app/services/follow_up_service.py:73-76` together with `notification_service.job_unassigned` (`:107-109`) and `user_deactivated` (`:147-150`).

- The anti-join checks whether any notification exists for (job, event key), whoever received it.
- Unassigning or deactivating the first recipient settles their note. The new first assignee, or the creator, is then never told about the same follow-up time.
- Scenario: Ravi is reminded at 10:00. The admin moves the job to Priya at 10:05. Priya gets no reminder. The job only shows in `follow_up_due` lists and counts.
- Fix (pick one, then add a test):
  - Make the anti-join check for an unread note for the current recipient (`Notification.read_at IS NULL OR Notification.user_id = recipient`). Dedupe per recipient still comes from `uq_notifications_event (user_id, event_key)`.
  - Or get explicit owner acceptance that a reassignment does not re-send.

### Nits

**N-1. Readiness `ready_to_submit` now matches every pending job whose service needs no documents.**
`backend/app/repositories/job_repository.py:339`. Before, it required `in_progress`. Now `jobs_ready_to_submit` in the work queue also counts every pending job with an empty checklist, and jobs already handed to the department and waiting on follow-up. This matches the approved contract text ("Pending, and every required document is verified"), but the number may be larger than staff expect. Confirm with the owner, or exclude jobs with `required_total = 0`.

**N-2. Assigned employees can reopen a completed job, through `/status` → pending or a `follow_up` update.**
`backend/app/schemas/job.py:61` with `ensure_job_access`. Yet `update_job` (`job_service.py:400`) keeps completed jobs read-only for employees. Reopen and edit is therefore a two-step path around that rule. The contract allows it, so this is not a defect, but the owner may want reopen to be admin-only or to need a reason.

**N-3. `follow_up_at` has no upper bound.**
`backend/app/schemas/job.py:290`. A typo such as the year 3026 parks the job silently: it never shows as due and is not flagged. Consider a sanity limit (for example 1 year) with a 422.

**N-4. Remarks are free text and appear in job lists and exports (`latest_remark`, "Latest remark" column).**
Staff may type Aadhaar or PAN numbers into them. The owner has dropped masking (Dec 2026), so this is information only. A UI hint ("do not type ID numbers") would help.

**N-5. The migration test does not include receipts.**
`test_migration_maps_old_statuses_and_fee_types` covers jobs in all six old states and fees of all three types. It does not insert a receipt or payment before the upgrade to assert that the snapshot is byte-identical and `payment_summary` is unchanged afterwards. The code path is trivially safe (the migration touches neither table), so this is only a coverage nit. `test_old_receipts_reprint_with_their_old_labels` covers the reprint.

## Contract

The implementation matches `owner/jobs-fees-contract`, including:

- `/jobs/{id}/updates` GET/POST and their responses (201/404/409/422).
- `JobUpdateCreate` (extra forbidden, remark 1–2000, `follow_up_at` date-time).
- `JobUpdateRead`, the deprecated `override_document_check`, `JobHistoryStatus` in history, `follow_ups_due` and `jobs_follow_up_due`, and `FeeTotals.expense`.

No further contract changes are requested.

## Checks run

I ran these in a detached scratch worktree at `6e55099`, with `docs/contracts/openapi.json` taken from `owner/jobs-fees-contract`:
`TEST_DATABASE_URL=postgresql+psycopg://csc_test:…@localhost:5433/csc_crm_test bash scripts/check.sh backend`

| Check | Result |
|---|---|
| dependency lock (`uv lock --check`) | PASS |
| Ruff lint | PASS |
| Ruff format | PASS |
| pytest | PASS: 2055 passed, 1 warning (Pillow `DecompressionBombWarning` from an existing image-size test), 182 s |
| OpenAPI contract in sync | PASS |

The script ended with "All required checks passed." I removed the scratch worktree afterwards.

## Resolution (13 Dec 2026)

Fixed in 7bda4a4 on `feat/backend-jobs-fees`:

| Finding | Outcome |
|---|---|
| S-1 | Completed/cancelled counts use distinct jobs by current status and latest completion. Reopen tests added. |
| S-2 | Reminder worker locks due jobs (`FOR UPDATE OF jobs SKIP LOCKED`). Test with a held lock added (fails without the fix). |
| S-3 | Owner decision: the current recipient is told after reassignment or deactivation; one reminder per person. Tests added. |
| N-3 | `follow_up_at` capped at one year (422). Contract descriptions updated (owner c8c9c71). |
| N-5 | Migration test now includes a fee, payment and receipt; billing invariant checked. |
| N-1, N-2, N-4 | Left as notes. |

Backend check after the fixes: 2064 passed.
