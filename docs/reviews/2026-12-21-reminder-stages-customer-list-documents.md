# Review: reminder stages, customer list extras, required documents (2026-12-21)

Reviewer: review agent. Read-only on the three branches below; only this file was written.

| Branch | Commit | Scope |
|---|---|---|
| `feat/backend-customer-list-reminder-stages` | 08e128f | `CustomerSummary.open_job_count` / `vehicle_registration`; vehicle reminders at 20, 10 and 5 days; migration `b3c4d5e6f7a9` |
| `owner/contract-customer-list-reminder-stages` | 1426c97 | regenerated `docs/contracts/openapi.json` |
| `owner/catalogue-required-documents` | f99871b | catalogue required documents, 21 new document types, loader + tests, `docs/catalogue/required-documents.md` |

All three are based on current `origin/main` (e3d47f9).

## Checks run

| Check | Where | Result |
|---|---|---|
| `uv run python scripts/export_openapi.py --out …` then `cmp` with the contract branch's `openapi.json` | backend branch, scratch export | exit 0, **byte-identical** |
| `TEST_DATABASE_URL=…/csc_crm_test bash scripts/check.sh backend` | backend branch + contract branch's `openapi.json` (the contract branch changes only that file, so this equals the merge) | **exit 0**, "All required checks passed", pytest 2364 passed, 1 warning (existing PIL decompression-bomb test), OpenAPI contract in sync |
| `python3 -m unittest discover -s scripts/catalogue -p 'test_*.py'` | catalogue branch, scratch export | **exit 0**, 6 tests OK |
| Catalogue code check (script) | catalogue JSON | every code matches `^[A-Z0-9_-]{2,50}$`; no duplicate code within a service; every code is either one of the 21 new types or an existing one (AADHAAR, PAN, RC, DRIVING_LICENCE, INSURANCE_POLICY, PUC, PHOTO, ADDRESS_PROOF, BILL from the trial set-up; OTHER_DOCUMENT from migration b8c9d0e1f2a3); every new type is used |

Note: the scratch log file was overwritten partway by another process sharing the scratchpad, so the per-stage PASS lines for lock/ruff were lost; the script's exit code 0 (it exits 1 if any stage fails) and the pytest summary from the scratch path are the evidence.

## Blocking

None.

## Should fix

### S-1 New Vehicle Insurance requires an RC a brand-new vehicle does not have
- `scripts/catalogue/srs_catalogue.json:177` (`VI_NEW`): `RC` is `required: true` with the note "Or the sale invoice for a brand-new vehicle"; `VEHICLE_INVOICE` is optional.
- Scenario: a customer buys a new two-wheeler and insures it before registration (insurance is needed to register). The job's checklist shows RC as a missing required item for its whole life (`required_verified < required_total`, `complete: false`); staff either leave it red or upload the invoice under the RC type, which then feeds the RC OCR path with the wrong document. Nothing blocks completion (owner decision 12 Dec), but the checklist is wrong for the most common case of this service.
- Fix: make `RC` `required: false` (note "Existing vehicle") and `VEHICLE_INVOICE` `required: false` with note "Brand-new vehicle", or split into new/existing services. A re-run of the loader updates `is_required` in place.

## Notes

### N-1 Earlier stages are superseded only when the current stage's row is newly inserted
- `backend/app/services/reminder_service.py:168-181,193` (branch): when the insert conflicts and nothing is reopened, `_ensure` returns before `_supersede(... stage != stage)`.
- Scenario: two open rows for one expiry can only arise from a race at the business-date boundary (e.g. `run_daily` whose transaction started at 23:59 IST uses `now()` = transaction start, so it inserts the 10-day stage after a `sync_vehicle` at 00:00 already inserted and committed the 5-day stage without seeing it). Vehicle row locks make this very narrow, but if it happens no later run repairs it: the stale earlier stage stays open and the vehicle shows two rows.
- Fix: run the earlier-stage `_supersede` also on the conflict path (it is idempotent and only touches `open` rows of other stages). Cheap self-healing; add a test that seeds two open stages and runs `run_daily`.

### N-2 Stage semantics to confirm with the owner
- A *dismissed* earlier stage (e.g. "vehicle sold", "customer renews elsewhere") does not stop the 10- and 5-day stages; only a date change or deactivation does. That matches the brief ("done/dismissed earlier stage doesn't stop later ones") but staff may expect dismiss to mean "stop reminding". Worth one line in the UI or a confirm with the client.
- The client's wording was "20, 10 and 5 days … next notification after 15 days, then if not done than 5 days", which is internally inconsistent (20 days left, then 15 days later is 5 days left). The implementation follows the recorded owner decision 20/10/5; flagging only so the owner knows the client's sentence admits a 20/5 reading.

### N-3 Deploy-day effects of the migration (expected, worth telling staff)
- `b3c4d5e6f7a9` backfill (line 40) labels reminders made 21-30 days before expiry (old window) as stage 20; they stay open even though under the new rule they would not exist yet. Harmless.
- On the first daily run after upgrade, every open reminder now at 10 or 5 days left gets a new stage row and a new notification at once (a one-time burst). Correct per the new rules.
- Backfill correctness checked: `(created_at AT TIME ZONE 'Asia/Kolkata')::date` matches `business_today()` (`BUSINESS_TIMEZONE = "Asia/Kolkata"`, `readiness_repository.py:38`); boundaries `<=5 -> 5`, `<=10 -> 10`, else `20` match `stage_for`. Existing rows are unique per (vehicle, type, date), so the new 4-column unique constraint cannot fail. The table is small; the full-table UPDATE and constraint swap under ACCESS EXCLUSIVE in one transaction are fine.

### N-4 Downgrade data loss is documented but leaves dangling audit references
- Downgrade (`b3c4d5e6f7a9`, line 70) keeps the highest-id reminder per expiry and deletes the others and their notifications, as the docstring says. Audit entries (`reminder_completed` / `reminder_dismissed`, which now carry `stage`) keep `reminder_id`s that no longer exist. Acceptable for a downgrade; mention it in release notes if a downgrade is ever run on real data.

### N-5 `superseded` now has two meanings in history views
- `close_reason` is "10-day reminder" / "5-day reminder" for stage replacement vs "Date changed" / "Vehicle inactive". If the frontend renders `superseded` as "date changed", it will be wrong for stage rows; it should show `close_reason` or a neutral "replaced".

### N-6 Catalogue: sensitivity of a few types
- `RATION_CARD` (`srs_catalogue.json:7`) is `normal`; it lists all family members and is linked to Aadhaar. Consider `sensitive` like VOTER_ID/PASSPORT. Not a clear error.
- The loader (`load_catalogue.py:148-162`) never reconciles `sensitivity` of an existing type with the same code (it only switches inactive ones back on). Correct for "never overwrite", but it is silent: printing a warning on a mismatch would let the owner notice a type created earlier as `normal`.

### N-7 Catalogue: minor domain notes (not errors)
- `GI_TRAVEL` (line 140): passport required; domestic travel insurance needs none. Could be optional with note "International trips".
- RTO forms, Form numbers (20/21/22 registration, 25 RC renewal, 26 duplicate RC, 28 NOC, 29/30 transfer, 1A medical) and the Goa-specific items (residence certificate 15/25 years, DDSY with ration card) are consistent with usual practice.

## What is fine

- **Stage boundaries**: `stage_for` gives 20 for 11-20 days, 10 for 6-10, 5 for 0-5 (expiry day included), None for negative or >20. `WINDOW_DAYS = 20` is used consistently by `run_daily`, `sync_vehicle` (`_in_window`) and the buckets. Business date is Asia/Kolkata via `business_today()`.
- **Missed days / late vehicles**: only the stage due today is created, never older ones; tests cover a vehicle added with 7 days left.
- **Idempotency and concurrency**: insert uses `ON CONFLICT DO NOTHING` on `uq_vehicle_reminders_event_stage`; `run_daily` keeps its non-blocking advisory lock plus the `DailyRun` claim; notifications are unique per (user, reminder), so a rerun or a parallel `sync_vehicle` never duplicates a notification. Each stage gets exactly one notification for the responsible employee; the superseded stage's unread notification is marked read.
- **Superseding**: only `open` rows of other stages of the same (vehicle, type, date) are superseded; `done`/`dismissed` rows are kept; reopen-on-date-change-back is limited to the same stage.
- **Customer list**: `open_job_count` and `vehicle_registration` are correlated scalar subqueries in the same page query (`list_customers`) and one extra query for `summaries()`; no N+1. Explicit `.correlate(Customer)` avoids accidental correlation with outer filters. Employee scope matches existing rules: jobs only where actively assigned (as `balance_due`), vehicles via `vehicle_repository.visible_to` (responsible, or customer with an open assigned job); admins (`dues_visible_to` = None) see all. Unmasked registration follows the owner decision of 12 Dec 2026. Indexes exist on `jobs.customer_id`, `vehicles.customer_id`, `job_assignments.job_id/user_id`.
- **API compatibility**: all new fields are optional with defaults (`open_job_count: 0`, `vehicle_registration: null`, `ReminderRead.stage: null`); nothing removed or renamed. Regenerated contract is byte-identical to the backend's export.
- **Loader safety**: only GET/POST/PATCH; no DELETE and no deactivation; requirements not in the catalogue are reported as "extra … kept"; `allow_multiple` is never turned off and site-written notes are never cleared; inactive types/requirements are switched back on rather than duplicated (list endpoints return inactive rows when `active` is omitted); RTO-panel services are matched by code or name within their tab and never created; ambiguous matches are skipped; dry run writes nothing. Sensitive flag set on BANK_PASSBOOK, PASSPORT, VOTER_ID, LEARNER_LICENCE, INCOME_PROOF, UAN_DETAILS, PENSION_ORDER. The `httpx` import moved into `Api.__init__` so the tests need only the standard library; no new dependency.

## Resolution (owner, 21 Dec 2026)

- S-1: fixed in `owner/catalogue-required-documents` 6277dd0: New Vehicle Insurance has RC optional ("Existing vehicle") and the sale invoice optional ("Brand-new vehicle"); applied to the trial.
- N-1: fixed in `feat/backend-customer-list-reminder-stages` cbbb29b: older open stages are superseded on every check, including the conflict path; test `test_two_open_stages_are_repaired_on_the_next_check`.
- N-2: owner confirmed 20, 10 and 5 days. A dismissed stage does not stop later stages (kept; same as done).
- N-3, N-4: accepted as documented.
- N-5: stage replacement now reads "Replaced by the N-day reminder", distinct from "Date changed" (test added).
- N-6: RATION_CARD set to sensitive in the catalogue (the trial's existing type is unchanged by the loader).
- N-7: Travel Insurance now requires Aadhaar; passport optional for international trips.

Checks: backend 2366 passed (cbbb29b); catalogue tests 6 OK.
