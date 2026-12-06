# Review: document types that need no checking (needs_verification)

- Contract branch: `owner/contract-needs-checking`, commit `e27fc73` (`docs/contracts/openapi.json`, `scripts/trial/setup_trial.py`, `scripts/trial/test_trial.py`)
- Backend branch: `feat/backend-document-needs-checking`, commit `83eb331` (migration `e7d1c4a9b2f3`)
- Frontend branch: `feat/frontend-document-needs-checking`, commit `a8e0090` (cut from the contract branch)
- Base: `origin/main` at `125bd9a`
- Owner rule checked against: 7 Dec 2026 (per-type `needs_verification`, default true, off for Passport photo; "received" counts as done; no Verify/Reject/OCR review for no-check types; View link for every document; types that need checking unchanged)
- Reviewer: independent review agent. Static reading of all three branches. Frontend checks run. No backend tests run, because the test databases were in use by another run.

## Summary

The three branches do what the owner asked for the Passport photo case.

Backend:
- One rule, in two places that agree. `document_service._item_state` gives "received" for a no-check item with any live document. `readiness_repository._item_states` maps the same case to "verified". Both read the setting live from the document type through the checklist item's `document_type_id`.
- So the checklist (`complete`, `required_verified`), the job's `document_progress`, the readiness filters, the work-queue counts and the submit check all agree. I found no job that is "ready to submit" in one place and refused in another.
- The review queue drops documents of no-check types. Documents with no type still count (`is_not(False)` on the outer join).
- Verify, reject and OCR review are refused with 422 for no-check types. Replace, preview, download, archive and OCR retry still work.
- Only admins can change the setting (route uses `AdminUser`). It is audited as `document_type_updated`, with the field name only.
- The migration adds a NOT NULL column with server default true. Existing rows keep today's behaviour. `down_revision` is `d4e5f6a7b8c0`, the single head on `origin/main`. Downgrade drops the column.

Contract and frontend:
- The contract change is additive: one new optional request field (default true), one new required response field on two read models, and one new enum value `received` on a response. The regenerated `schema.d.ts` has all of them, and the label map has the new state.
- The backend's exported spec matches the contract branch byte for byte.
- The review page reads the type list (any signed-in user may, so employees get 200, not 403) and waits for it before it shows any review control. No flash of Verify.
- The trial script sets `needs_verification` false only for PHOTO, and only on creation.

No blocking findings. Three substantive ones:
- **S-1 (frontend, and a backend guard):** a no-check registration certificate is still read by OCR and fills the vehicle, but the review page hides the vehicle panel and the OCR retry for it. A reading that needs a person can then never be resolved in the app.
- **S-2 (backend):** the setting is read live and can be turned off for any type, Aadhaar included. Turning it off frees every waiting job at once, and the trail does not show it: the audit row has no old or new value, and the submit records nothing about unchecked items.
- **S-3 (frontend and export):** "N of M verified" now counts received items. The job list, checklist and Excel export say "verified" for a photo nobody checked.

## Findings

### Blocking

None.

### Substantive

**S-1: A no-check RC is read by OCR, but its vehicle reading cannot be finished in the app** (backend `workers/ocr_handler.py:59-69`; frontend `pages/DocumentReviewPage.tsx:262-290`)

The worker deliberately still reads a no-check type when it has a `vehicle_role` (`return doc_type.needs_verification or doc_type.vehicle_role is not None`). The comment says the reading is "checked in the vehicle readings queue". But the only place to see and resolve a reading is `VehicleIntakePanel`, on the document review page. That page hides both `ReviewPanel` (which holds the OCR Retry button) and `VehicleIntakePanel` when `noCheck` is true.

Scenario:
1. An admin unticks "Needs checking" on the RC type, thinking it saves a step.
2. An employee uploads an RC. OCR reads it with a low-confidence chassis number. The intake row is `needs_check`.
3. The dashboard shows "Vehicle readings to check: 1". The employee opens the document. The page says "This document does not need checking." There is no vehicle panel.
4. The count never goes down. The vehicle keeps the missing field. If OCR failed instead, the uploader gets an `ocr_failed` notification asking them to check it, and there is no Retry button and no way to settle the notification (`notification_service.document_handled` is only called on verify, reject, replace and retry).

The trial does not hit this today: only PHOTO is set to no-check. But the admin checkbox allows it for any type.

Fix direction (pick one, owner to choose):
- Backend guard (preferred, smaller): refuse `needs_verification=false` on a type that has a `vehicle_role` or any `ocr_fields`, on create and on update, with a clear message. Then `wants_ocr` can go back to its old one-liner for these types, and the frontend needs no change. This also matches the hint text ("for photos or signatures").
- Or frontend: keep showing `VehicleIntakePanel` (and the OCR retry, without Verify/Reject) for a no-check type when the document has a reading.

Either way, add a backend test for an RC type with the setting off (none today).

**S-2: Turning the setting off for a checked type is a bulk, silent override** (backend `services/document_service.py:138-147`, `services/catalogue_service.py:271-276`, `services/job_service.py:581-608`; contract `DocumentTypeUpdate.needs_verification`)

The setting is read live, by design ("turning the setting off also frees jobs already waiting"). It is not copied onto the job's checklist item, unlike name, sensitivity, OCR fields, required and allow-multiple, which are all frozen at job creation.

Scenario ("toggle off, submit, toggle on"):
1. An admin unticks "Needs checking" on Aadhaar card for a few minutes.
2. Every open job with an uploaded but unchecked Aadhaar is now "ready to submit". Employees submit them. No `document_check_overridden` row is written, because nothing is missing.
3. The admin ticks it again. The submitted jobs stay submitted. Their checklists now show the Aadhaar as "Waiting for verification" again.
4. The audit trail has `document_type_updated` with `{"fields": ["needs_verification"]}` twice. It does not say which way it was changed. The `job_status_changed` rows do not say that an item was only received.

An admin can already override one job at a time, with a reason, and that is audited. This path does the same for every job, with no reason and no per-job record. The same live read also rewrites the history of completed and cancelled jobs: their checklists switch between "received" and "pending" whenever the setting changes. (The readiness filters only look at document-stage jobs, so no counts change for closed jobs.)

Turning it back on (false to true) is safe for checking: in-progress jobs lose their readiness, and customer-level photos uploaded while it was off (status `uploaded`) appear in the admin review queue.

Fix direction:
- Backend: include the old and new value in the `document_type_updated` audit details for `needs_verification` (for example `{"fields": [...], "needs_verification": {"from": true, "to": false}}`). AGENTS.md asks for permission and data changes to be audited, and this one changes who must check what.
- Backend: when a job is submitted, record the required items that were only received (for example `received_unchecked: ["Passport-size photo"]` on the status-change audit row). Then a submit can be explained later, whatever the setting is now.
- Backend: limit who the rule can apply to. The guard in S-1 (no OCR fields, no vehicle role) already rules out Aadhaar, PAN and RC. Optionally also refuse it for `sensitivity = 'sensitive'` types.
- Owner to decide whether the setting should instead be frozen on the checklist item when the job is created, like the other fields. That would make the rule predictable per job, at the cost of not freeing jobs already waiting.

**S-3: "Verified" wording now includes items nobody checked** (frontend `components/ChecklistPanel.tsx:146-148`, `lib/jobs.ts:12`; backend `services/export_service.py:352`, `schemas/job.py` `DocumentProgress.verified`, `services/job_service.py:590-596`)

`DocumentProgress.verified` and `ChecklistResponse.required_verified` now count received items. The field names are kept, which is right for the contract. But the text built from them is not true any more:
- Checklist: "2 of 2 required documents verified. The checklist is complete." when the photo was only uploaded.
- Job list: "2 of 2 verified".
- Excel export column "Documents verified": a reader outside the app will read it as checked.
- Submit refusal: "Required documents are not verified yet: Passport-size photo." when the photo is missing, not unverified. The override check says "all documents are verified".

Fix direction (wording only, no contract change): say "done" or "ready", for example "2 of 2 required documents ready (1 received, no check needed)". Use "Documents ready" for the export header. Make the submit message "Required documents are missing or not verified yet: ...". The checklist row already says "Received (no check needed)", which is good.

### Notes

**N-1: Photo reuse (owner decision)** (backend `services/document_service.py:777`; frontend `components/ChecklistPanel.tsx` reuse candidates)

`link_document` still requires `status == verified`. A no-check photo stays `uploaded`, so it can never be reused. Every new job for the same customer needs a fresh photo upload. Photos verified before the switch stay verified and stay reusable, so the behaviour depends on when the photo was uploaded.

Suggested direction: allow reuse of a live document (`uploaded`, `needs_review` or `verified`, not archived, not reuse-blocked) when its type needs no check. Keep the type match and the occupied check. Change the frontend candidate filter and the label ("Reuse a {type}" or "Reuse a verified or received {type}"). Optionally limit it to photos uploaded in the last N months, since a photo goes stale. Owner to decide.

**N-2: Merge order and the contract check** (`scripts/check.sh` `contract`)

The backend branch was not cut from the contract branch. On its own, its exported spec differs from `origin/main`'s contract, so `check.sh backend` reports contract drift. Merged on top of the contract branch it is in sync (checked, see below). Merge the contract branch first, then backend, then frontend.

**N-3: Trial database and run order** (`scripts/trial/setup_trial.py:83, 222-226`)

- Correct: only PHOTO gets false, and only when the type is created. The script never patches an existing type.
- So the owner's existing trial database keeps PHOTO as "needs checking" after the migration. Someone must untick it once on the Document types tab. Put that in the trial notes.
- `DocumentTypeCreate` has `extra="forbid"`. Running the new script against a backend without this change fails with 422 on the first new type. Deploy the backend first.

**N-4: Other pages still say "Review" for a no-check document in needs_review** (frontend `pages/CustomerDetailPage.tsx:248-256`, `lib/documents.ts` `DOCUMENT_STATUS`)

A no-check document can be in `needs_review` (an RC read by OCR, or a document read before the setting was turned off). The checklist correctly shows "View", but its status text still says "Ready for review". The customer documents table shows "Ready for review" and a "Review" link. The link leads to a page that says no check is needed. Minor; only reachable in the S-1 case or after a toggle.

**N-5: Review page type lookup** (frontend `pages/DocumentReviewPage.tsx:81-91`)

- `GET /document-types` uses `CurrentUser`, so employees get the list. No 403.
- The cache key `['document-types', 'admin']` is shared with `ServicesPage` and `ServiceDetailPage`, with the same query (all types, no filter). The name "admin" is misleading but harmless. Inactive types are included, so an old document of a deactivated type still finds its setting.
- If the list fails, the page falls back to the normal controls and the server refuses. That is safe and tested.
- The page decides by the document's own type. The checklist decides by the item's type. They are always the same: upload copies the item's type, link requires the same type, and nothing changes a document's type later.

**N-6: Polling change** (frontend `components/ChecklistPanel.tsx:18-21`)

`itemReading` ignores documents of no-check items. That is right for photos, which are never read. For a no-check RC that is being read (S-1), the checklist already shows "received", so not polling is fine. The status text then shows "Reading document" without the dots and without `role="status"`. Harmless.

**N-7: Catalogue checkbox payload** (frontend `components/CatalogueDialogs.tsx:289, 300`)

Defaults to true for a new type and to the type's value when editing. Sent on both create and update. Tested for create (false) and update (true). Edit sends the field every time, so the audit row lists `needs_verification` only when the value changed (`_apply` compares). Correct.

**N-8: Cancelled-job rules still hold**

On verify, `ensure_needs_check` runs before `ensure_not_only_cancelled`, so a no-check document on a cancelled job gets "does not need checking" instead of the cancelled message. Both are refusals; nothing changes. On the review page, the cancelled note wins over the no-check note, and Replace and Archive stay hidden. Tested.

**N-9: Test gaps**

- No backend test for a no-check type with a `vehicle_role` (S-1).
- No backend test that the OCR review route (`/ocr/review`) is refused for a no-check type. `ocr_service.review` has the guard; the existing OCR test covers a document read before the switch only by checking it does not block submit.
- No test that the `document_type_updated` audit row tells the direction of the change (S-2, once fixed).

## What I verified

- **One counting rule everywhere.** Compared `_item_state` (Python) and the `case` in `readiness_repository._item_states` (SQL) for every mix of statuses on a no-check item:
  - any of uploaded, processing, needs_review or verified: "received" in Python, "verified" in SQL.
  - only rejected: "rejected" in both. Nothing (or only archived): "missing" in both.
  - For checked types nothing changed.
  - `JobChecklistItem.document_type_id` is NOT NULL, so the new inner join drops no items and `required_total` is unchanged.
  - `job_service` builds `complete` as `verified == required_total`; `readiness_repository.is_complete` the same; `_check_documents_before_submit` uses `DONE_STATES` from the checklist. `ready_to_submit` and `ready_to_resume` use `is_complete`. Work-queue counts use the same readiness conditions. The export reads `document_progress`.
- **Review queue.** `queue_repository._conditions` adds `DocumentType.needs_verification.is_not(False)` on the existing outer join, used by both `count` and `page`, so totals match. Documents with no type stay in the queue.
- **Refusals.** `apply_verify`, `verify`, `apply_reject` and `ocr_service.review` call `ensure_needs_check`. `add_version`, `archive`, preview and download do not, as the rule says. `ocr_service.retry` is guarded by `wants_ocr`.
- **OCR worker.** A photo (no OCR fields) is never read, before or after. A no-check type with OCR fields and no vehicle role is not read. A no-check RC is read and runs vehicle intake (S-1). A task queued before the switch still finishes into `needs_review`, which counts as received. The cancelled-job skip of vehicle intake is unchanged.
- **Who can change it.** `PATCH /document-types/{id}` and `POST /document-types` use `AdminUser`. Employee 403 is tested. `GET` is open to any signed-in user.
- **Migration.** Column NOT NULL with `server_default=true()`; model has the same default; downgrade drops the column. Walked every file in `backend/migrations/versions` on `origin/main`: the only head is `d4e5f6a7b8c0`, which is `e7d1c4a9b2f3`'s `down_revision`. No other unmerged branch adds a migration.
- **Contract.** Read the diff: additive only, no removed or renamed field, route or status code. Exported the OpenAPI spec from the backend branch (`uv run python scripts/export_openapi.py`, no database needed) and compared it with the contract branch's `openapi.json`: identical. The frontend branch's `openapi.json` and trial files are identical to the contract branch, and the regenerated `schema.d.ts` matches the contract (enum order included).
- **Frontend logic.**
  - Checklist: every document gets a link; the text is "Review" only when the item needs checking and the document is in `needs_review`.
  - Review page: `typesLoading` holds the panels while the type list loads (only when the document has a type), so Verify never shows first and then disappears.
  - Replace message drops "needs to be checked again" for no-check types.
  - Services table shows a "Needs checking" column.
- **Trial script.** `ensure_catalogue` posts `needs_verification` only for types it creates; `CatalogueTests` checks PHOTO is false and every other type is true.
- **Commands run.**
  - Frontend on `a8e0090` (node_modules linked from the main checkout): `vitest run` 30 files, 506 tests pass; `eslint .` clean; `tsc -p tsconfig.app.json --noEmit --types vite/client` clean. `npm run build` could not run in this checkout because the shared `node_modules/@types` holds duplicate "name 3" folders; that is a local environment problem, not the branch. I did not run `npm ci`.
  - Backend on `83eb331`: `ruff check app tests` and `ruff format --check app tests` clean. OpenAPI export compared as above.
  - `python3 -m unittest scripts/trial/test_trial.py` on `e27fc73`: 23 tests pass.
  - Backend tests not run (test databases in use by another run).

## Resolution (7 Dec 2026)

| Finding | Outcome |
|---|---|
| S-1 no-check RC/OCR types get stuck | Fixed: the backend refuses `needs_verification=false` for types with OCR fields or a vehicle role, on create and update (`72eb986`). The catalogue dialog disables the box for such types and re-ticks it if OCR fields are added (`aa41ec2`). Mutation caught. |
| S-2 live toggle and audit | Partly fixed: the audit row now records the old and new value, and a submit with received-only items writes `documents_accepted_without_check` listing them (`72eb986`). With S-1, Aadhaar, PAN and every OCR-read type can no longer skip checking. Freezing the setting per job, and an extra block for sensitive types, are left for the owner to decide. |
| S-3 wording | Fixed: "N of M ready", export column "Documents ready", refusal "Required documents are not ready yet: ...", and the frontend override detection updated to match. |
| N-1 photo reuse | Owner decision, asked separately. |
| N-2 merge order | Done: the backend branch merged the contract branch; merge contract, then backend, then frontend. |
| N-3 trial database | Passport photo unticked once on the trial through the admin API after the deploy. Backend deploys before the new trial script. |
| N-4 customer page labels | Fixed: View/Review rule and status text match the checklist (`aa41ec2`). |
| N-5 query key name | Accepted as is. |
| N-6, N-7, N-8 | No action needed. |
| N-9 missing tests | Added: OCR review refused for no-check types, audit direction, received-only audit row. |

Checks after fixes are in the PR descriptions.
