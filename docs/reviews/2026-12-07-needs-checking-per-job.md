# Review: "Needs checking" frozen per job

- Contract branch: `owner/contract-needs-checking-per-job`, commit `daa9bb8`
- Backend branch: `feat/backend-needs-checking-per-job`, commit `e3d35d5`
- Frontend branch: `feat/frontend-needs-checking-per-job`, commit `2affa20` (cut from the contract branch)
- Base: `origin/main` at `692c747`
- Owner rule checked against: 7 Dec 2026. The document-type "Needs checking" setting applies to new jobs only. Each checklist item keeps the value it had when the job was created. Existing items are backfilled from the type's current value. A document needs checking if any checklist item of a non-cancelled job using it needs checking; if only cancelled jobs use it, their items decide; if no job uses it, the type decides; with no type, it needs checking.
- Reviewer: independent review agent. Static reading of all three branches. Frontend checks run on the frontend branch. The generated OpenAPI of the backend branch was compared with the contract. No backend tests run, because the test databases were in use by another run.

## Summary

The change does what the owner asked for the single-job case.

Backend:
- Migration `b5e8d2f1c6a9` adds `job_checklist_items.needs_verification`. It adds the column as nullable, backfills from `document_types`, then sets NOT NULL with default `true`. `down_revision` is `e7d1c4a9b2f3`, the only head on `origin/main`.
- `create_checklist` copies the type's value. It is the only place that creates checklist items. There is no add-service, service-change or requirement-add path that adds items to an existing job.
- The checklist, the submit check, readiness SQL (job list filters, work-queue job counts, the export's "Documents ready"), the relink upload and reuse all read the item's frozen value.
- One SQL rule, `needs_check_clause`, decides the document level. Verify, reject, OCR review, the review queue, its counts, `reusable` and the new read field all use it. There is no second Python copy, so they cannot drift. Document lists make one extra query for the whole page, not one per document.
- The generated OpenAPI matches the contract branch exactly.

Frontend:
- The review page and the customer documents tab read `document.needs_verification`. The document-types lookup and its loading state are gone from both pages. No leftovers.
- The hint now says "Changes apply to new jobs only."
- The cancelled-job rules still hold. The cancelled note still wins over the no-check note.

No blocking findings. Three substantive ones. All three come from the same fact: before this change, every job using a document of one type had the same value. Now one document can be used by a job that needs it checked and a job that does not. Some rules still assume they agree.
- **S-1:** a photo uploaded for a checked job can be reused on an older no-check job while it is still unchecked. The checked job is then stuck: reject only flags it, replace is refused for employees, and upload is refused because the item is full.
- **S-2:** the review queue is not job-aware. The job filter and the employee queue show a document to people whose job does not need it checked.
- **S-3:** OCR still reads the live type. An old no-check job can get its upload read by OCR, left in `needs_review` that nobody may review, and an OCR failure asks someone to check it by hand when checking is refused.

## Findings

### Blocking

None.

### Substantive

**S-1: An unchecked document can be shared by a checked job and a no-check job, and the checked job is then stuck** (backend `services/document_service.py:808-818` `_reusable_status`, `:821-860` `link_document`, `:676` `apply_reject`, `:570` `add_version`, `:455-456` `upload`; frontend `components/ChecklistPanel.tsx:34-45` `reuseCandidates`; test `tests/test_document_needs_checking.py:1034`, `:1273` `mixed_photo`)

Reuse is decided by the target item only. A no-check target accepts any live status. It does not ask whether another job using the document still needs it checked.

Scenario:
1. Passport photo was "no check". Job A was created then. The admin turns "Needs checking" on.
2. Job B is created for the same customer. Its photo item needs checking.
3. Employee E1 on job B uploads photo P. P is `uploaded` and in the review queue.
4. Employee E2 on job A reuses P on job A. Allowed: A's item is no-check. A shows "Received".
5. E1 sees P is blurry and rejects it. P is shared by two jobs, so it is only flagged (`reuse_blocked_at`). P stays `uploaded`. B's item stays "Waiting for verification".
6. E1 tries Replace: refused, "used by other jobs, so only an admin can replace its file. Upload a new document for this job instead."
7. E1 tries Upload: refused, 409 "This checklist item already has a document" (B's item needs checking, so the relink path does not apply).
8. P also stays in the review queue, flagged but still verifiable.

B is blocked until an admin replaces the file (which also changes A's photo) or uploads a new photo to job A (which relinks A and leaves P with B only). Neither is obvious.

Before this change the same state needed the setting to be turned back on after a reuse (old review S-3). Now it is a normal flow: upload on a new job, reuse on an old one. The test helper `mixed_photo` builds exactly this state and treats it as valid, and `test_rejecting_a_shared_unverified_document_flags_it` pins the stuck result.

Fix direction (owner to confirm the rule):
- Preferred: in `link_document`, refuse an unverified document on a no-check target when the document itself needs checking (`document_needs_check` true), for example "This photo is still waiting for a check on another job." The frontend filter becomes `d.needs_verification ? d.status === 'verified' : d.status !== 'rejected'` (plus `reusable`). Then a shared document is always either verified or needs no check, as before.
- Or: in `apply_reject`, reject normally (not flag) when every other job using the document has a no-check item for it. Those jobs then show "Rejected" and need a new photo. Ask the owner which.
- Rewrite `mixed_photo` and the flag test to match. Add a test that the stuck case cannot be reached.

**S-2: The review queue's job filter and employee queue are not job-aware** (backend `repositories/queue_repository.py:60`, `:70`, `:75-79`; also `services/document_service.py:123-130` `ensure_can_review`)

The queue uses the document-level rule. That is what the owner asked for membership. But the job filter and the employee condition only ask "is the document linked to this job" and "is the employee on an open job using it". They do not ask whether that job's item needs checking.

Scenario (S-1's step 4, before any reject):
1. P is used by job B (checked) and job A (no check).
2. `GET /review-queue?job_id=A` lists P. Job A's readiness says `to_review` 0 and its checklist says "Received". The readiness docstring says the queue and readiness "always agree"; here they do not.
3. E2 is assigned only to job A. E2's queue and work-queue count include P. E2 can verify or reject P, though E2's job never needed it checked. E2 does not see job B in `job_ids` (filtered for employees), so the page shows Verify with no visible reason.

Fix direction:
- With `job_id`, also require that the link to that job is through an item that needs checking (or through no item, then the document rule).
- For employees, require an open assigned job whose item for this document needs checking (or no item).
- Optionally apply the same to `ensure_can_review`, so only staff of a job that needs the check can verify or reject. That is a rule change: ask the owner.
- If S-1's preferred fix lands, this case shrinks to documents that are already verified or flagged, but it does not go away (a document linked through an extra-file link, or after a job is cancelled).

**S-3: OCR and its failure notice still follow the live type, not the job** (backend `workers/ocr_handler.py:49-69` `field_specs`, `wants_ocr`; `services/notification_service.py:190-199` `ocr_failed`; `services/ocr_service.py:322` `retry`)

The catalogue refuses a no-check type with OCR fields or a vehicle role. So, before this change, a no-check document was never read. Freezing breaks that guarantee: an old item can be "no check" while its type now has OCR fields.

Scenario:
1. Job A froze photo as "no check".
2. The admin turns "Needs checking" on for Passport photo and adds an OCR field "Name".
3. E2 uploads a photo to job A. `wants_ocr` sees the live type (needs checking, has fields), so the document goes to `processing` and the provider is called.
4. OCR succeeds: the document is `needs_review` with sealed values. Nobody can review it: it needs no check (only job A uses it), so OCR review and verify are refused, and it is not in the queue. The values stay stored, unreviewed, for good.
5. OCR fails: `ocr_failed` notifies E2 "Check the scan and enter the details by hand". E2 opens it and Verify is refused with "This document type does not need checking."

The checklist is not blocked (the backend agent's test covers this). But it costs a provider call, keeps unreviewable personal data, and sends a wrong notice. If the type became a registration certificate, `vehicle_intake.process` also runs for job A's upload. That has its own review queue, so it is less of a problem.

Fix direction:
- In `wants_ocr`, skip OCR when the document needs no check (`document_needs_check` false), unless the type has a vehicle role. Or decide at upload time from the target item's frozen value.
- In `ocr_failed`, send nothing when the document needs no check.
- Add a test: frozen no-check item, type now has OCR fields, upload stays `uploaded` and no task is queued.

### Notes

**N-1: The refusal message still names the type** (backend `services/document_service.py:135`)

`NO_CHECK_NEEDED` says "This document type does not need checking." After this change the type may need checking while the old job does not. Suggest "This document does not need checking." Error text is not in the contract, but the tests use the constant (`NO_CHECK`).

**N-2: An extra-file link on an open job does not count as "a non-cancelled job using it"** (backend `repositories/document_repository.py:50-70`)

`any_item` joins through the checklist item, so a link with no item is ignored. If a document is used by a cancelled job's item (needs checking) and by an open job as an extra file, the cancelled job's item decides (true). The owner's wording ("if only cancelled jobs use it, their items decide") could be read the other way. Ask the owner, or document the choice in the docstring. Add a test either way.

**N-3: The migration is correct; a few small points** (backend `migrations/versions/b5e8d2f1c6a9_checklist_item_needs_verification.py`)

- Order is right: add nullable, backfill, guard, then NOT NULL and default. The guard update is harmless.
- Downgrade drops the column. Frozen values are lost; re-upgrading backfills from the type again. That is expected, but worth one line in the docstring.
- The test runs `downgrade()` and `upgrade()` inside the test transaction. That takes an exclusive lock on `job_checklist_items` until the test ends. Fine in the test database. Keep it out of any parallel test run.

**N-4: Stale comments and docstrings**

- `link_document` docstring (`services/document_service.py:825`) still says "any live status for a type that needs no check". It is the target item now.
- `ocr_handler.wants_ocr` comment (`workers/ocr_handler.py:62-68`) still describes the type-level guarantee that S-3 breaks.
- Frontend `ChecklistPanel.tsx:19` says a no-check document "stays uploaded for good". Not true after S-3. `itemReading` then does not poll while such a document is `processing`. Harmless today: the item already shows "Received".

**N-5: Frontend test tidy-ups** (frontend `pages/DocumentNeedsChecking.test.tsx:219-227`, `pages/CancelledJob.test.tsx:125`)

- The new test "decides from the document itself" defines `run(needs)` with a `false` branch but only calls `run(true)`. The next test covers `false`, so no coverage is lost. Drop the dead branch, or call `run(false)` after a cleanup.
- `CancelledJob.test.tsx:125` adds `needs_verification: true` to a receipt fixture, not a document. Harmless noise; remove it.

**N-6: The hint shows on create, and not when OCR is ticked** (frontend `components/CatalogueDialogs.tsx:368`)

"Changes apply to new jobs only" is shown when creating a type too, where there are no jobs yet. When OCR fields force the box on, the hint is replaced, though that change also applies to new jobs only. Optional: show the sentence only when editing, in both branches.

**N-7: Missing tests**

The rewritten tests follow the new rule, and the removed ones were only about the live setting or the type lookup. No coverage of the old behaviour that still applies was lost. Not covered yet:
- a frozen "needs checking" item whose type is now "no check": upload stays `uploaded`, is queued, and can be verified by hand;
- the job-filtered queue and the employee queue for a mixed document (S-2);
- the S-1 and S-3 cases above;
- the extra-file link case (N-2).

## What I verified

- `git fetch`; all three branches compared with `origin/main` at `692c747`. The frontend branch contains the contract commit `daa9bb8`.
- Contract: `needs_verification` is required on `DocumentRead` and `DocumentDetail`. No other change. The backend branch's `app.openapi()` equals the contract branch's `openapi.json` (whole document, and both schemas). Checked by importing the app from an extracted copy of the branch; no database used.
- Every read of `needs_verification` on the backend branch. Remaining reads of the live `DocumentType.needs_verification`: `needs_check_clause` (only for documents no checklist item uses, as the rule says), the catalogue service and schemas, and `ocr_handler.wants_ocr` (S-3). Readiness SQL, `build_checklist`, submit, the export, `link_document`, the relink upload and the review queue no longer read it.
- `JobChecklistItem(` is built only in `create_checklist`, called only from `job_service.create_job`. No other path adds items.
- Mixed-job behaviour: verifying through either job updates the shared document; the checked job's checklist shows "Verified", the no-check job's shows "Received". That is consistent with each job's frozen value. Rejecting a shared document flags it (S-1).
- Cancelled rules: `needs_check_clause` ignores cancelled jobs while a live job uses the document, and uses their items when only cancelled jobs do. The queue still excludes documents of cancelled and closed jobs for employees, and requires an open job for admins.
- Migration revision chain: `e7d1c4a9b2f3` is the only revision on `origin/main` that no other revision points to.
- Frontend: no `document-types` lookup left on the review page or the customer documents tab; `useJobsCancelled` still runs first; the reuse filter and checklist labels use the item's frozen value.
- Frontend checks on an extracted copy of `2affa20`, using the main checkout's `node_modules`: `vitest run` 31 files, 523 tests passed. `eslint .` passed. `tsc -b` printed only 16 "Cannot find type definition file for '<name> 3'" errors, from stray duplicate folders in the shared `node_modules/@types`; no errors in the branch's code.
- Not run: backend tests and `scripts/check.sh` (the test databases were in use).

## Resolution (7 Dec 2026)

| Finding | Outcome |
|---|---|
| S-1 checked job stuck after reuse | Fixed (backend `22d48ec`): reuse onto a no-check item is refused while the document is unverified and still needs checking ("This document still needs checking for another job, so it cannot be reused yet."). A verified document can be reused. The frontend candidate filter matches. `mixed_photo` rebuilt by valid steps. Mutation caught. |
| S-2 queue not job-aware | Fixed: the job filter and employee queues and counts follow the job's link (frozen item value; links without an item use the document rule). Employees may verify, reject or OCR-review only through a job of theirs that needs it checked (403). Replace keeps the wider right, so staff can change their own photo. Mutation caught. |
| S-3 OCR reads the live type | Fixed: `wants_ocr` and the OCR-failure notice follow the document-level rule; RC types are always read. Mutation caught. |
| N-1 message | Fixed: "This document does not need checking." |
| N-2 extra-file links | Kept; pinned by a test with the reason. |
| N-3 migration | No action. |
| N-4 comments | Updated. |
| N-5 frontend tests | Fixed. |
| N-6 hint on create | Fixed: "Changes apply to new jobs only." shows only when editing. |
| N-7 missing tests | Added: frozen "needs checking" with type now "no check", queues, S-1, S-3, N-2. |
