# Review: reusing an earlier document of a type that needs no check

- Backend branch: `feat/backend-reuse-unchecked-documents`, commit `07e3604`
- Frontend branch: `feat/frontend-reuse-unchecked-documents`, commit `1ce23e2`
- Base: `origin/main` at `344a819`
- Owner rule checked against: 7 Dec 2026. Staff may reuse a customer's earlier document of a type with `needs_verification` false (Passport photo) on a new job, if it is not archived, not rejected and not reuse-blocked. Types that need checking still need `verified`. The UI lists candidates newest first with the upload date.
- Reviewer: independent review agent. Static reading of both branches. Frontend checks run. No backend tests run, because the test databases were in use by another run.
- No contract change. Both branches only change code and tests.

## Summary

Both branches do what the owner asked for the simple case.

Backend:
- `link_document` now accepts any live status (uploaded, processing, needs_review, verified) for a no-check type. Types that need checking still need `verified`.
- Archived, rejected and reuse-blocked documents are refused. The checks run after the document row is locked.
- Record-level access is unchanged and holds. The job is locked and `ensure_job_access` runs first. The document must belong to the job's customer and be readable by the user. The item must belong to the job.
- Cancelled targets are refused for everyone. Completed targets are refused for employees and allowed for admins. This is the same rule as a direct upload.
- The `reusable` flag now also turns false for an archived or rejected no-check document.

Frontend:
- A no-check item lists the customer's earlier documents of that type that are not archived, not rejected and not blocked. They are sorted newest first and labelled "uploaded DD-MM-YYYY".
- Items that need checking keep the old filter and label.

No blocking findings. Three substantive ones. All three come from the same fact: before this change, a document shared by two jobs was always verified when it was linked. The shared-document protections were written for that case. Now a shared photo is usually never verified, so those protections do not apply to it.
- **S-1:** an employee can replace (or, after the setting is turned back on, reject) a shared unverified photo. That changes the photo on another employee's open job, which may already be submitted.
- **S-2:** a photo reused from a completed job cannot be corrected by an employee on the new job. There is no unlink. Replace is refused because of the closed job. Upload is refused because the item is full. Only an admin can fix it, and the admin's options also change the completed job's record.
- **S-3:** if the setting is turned back on, a reused photo that is also used by a completed job blocks the new job. The employee cannot verify, reject or replace it, and it is hidden from their review queue.

## Findings

### Blocking

None.

### Substantive

**S-1: Shared-document protections only cover `verified`, so a shared photo has none** (backend `services/document_service.py:528-539` `add_version`, `:637-653` `apply_reject`)

`add_version` refuses an employee who replaces a file used by two or more jobs, but only when the status is `verified` (review 7.2 F1: "other jobs rely on this verified file"). `apply_reject` flags instead of rejecting, also only when the status is `verified`. Reused photos are normally `uploaded`, so neither guard applies. `ensure_can_review` only asks that the employee is assigned to one of the linked jobs.

Scenario (replace, setting off):
1. Employee A uploads photo P on job 1. Job 1 is submitted to the department with P.
2. Employee B reuses P on job 2 (the new feature).
3. B replaces P's file on job 2 ("Replace" on the review page). It is accepted.
4. Job 1 now shows B's new photo. A was not told. The department has the old one. Version 1 is still stored, so it can be recovered, but nothing points to it.

Scenario (reject, after the setting is turned back on):
1. As above, P is linked to job 1 and job 2, status `uploaded`.
2. An admin ticks "Needs checking" on Passport photo again.
3. B rejects P from job 2. Since P is not `verified`, the normal path runs: P becomes `rejected` on both jobs. Job 1 goes from "ready" to "rejected" and its submit check fails.
4. The owner's rule for shared documents was "do not take it away from the jobs already using it; flag it for new jobs".

Before this change, step 3 of the reject scenario could also happen after a replace of a verified shared document. But it needed an admin to replace first. Now it is the normal state of every reused photo.

Fix direction (owner to confirm the rule):
- Backend: apply the shared-document guard by "linked to two or more jobs", not by "status is verified", for no-check types at least. An employee then cannot replace a shared photo. They upload a new photo for their own job instead. That needs S-2's fix, because today the item is full.
- Backend: in `apply_reject`, use the flag path for any document linked to two or more jobs. Or keep rejecting everywhere but only when the actor may act on every linked job. Ask the owner which.
- Add tests: employee replace of a shared unverified photo is refused (409); reject of a shared unverified photo after the setting is turned on.

**S-2: A wrong or old reused photo cannot be undone by the employee** (backend `services/document_service.py:781-838` `link_document`, `:527` `add_version`, `:435-439` `upload`; frontend `components/ChecklistPanel.tsx:235`)

There is no unlink route. Once a photo is linked, the only ways to change the item are: replace the file, archive the document, or upload a second document if the item allows several.

Scenario:
1. Job 1 for customer C was completed in September with photo P.
2. In December employee B opens job 2 for C. The new list shows P as "uploaded 01-09-2026". B picks it.
3. The customer says the photo is too old, or B picked the wrong row.
4. Replace: refused, "Cannot replace a document used by a closed job (JOB-...)".
5. Upload: the UI hides it (`canAdd` needs no documents or a rejected state). The API refuses it with 409 "This checklist item already has a document".
6. B cannot reject it either (no-check type).
7. Only an admin can help. Admin replace changes the file on completed job 1 too. Admin archive removes P from job 1's checklist (`documents_for_job_items` skips archived documents), so job 1's record now shows the photo as missing.

The same was already true for a verified document reused from a completed job. But that was rarer, and that document had been checked. Photos go out of date most often, and now any old photo is one click away.

Fix direction:
- Preferred: a small unlink route for a job's own link (`DELETE /jobs/{id}/checklist/{item}/documents/{doc}`), allowed on open jobs only, audited as `document_unlinked`. This is a new route, so it needs a contract change and owner approval.
- Or: let an upload to a single-document no-check item replace this job's link (unlink the old one, link the new one) when the old document is also used by another job.
- Or at least: frontend warns before linking a photo older than, say, 6 months. That reduces the cases but does not fix them.

**S-3: Turning the setting back on can strand a job that reused a photo from a completed job** (backend `services/document_service.py:174-186` `ensure_no_closed_job`, `:563-582` `apply_verify`; `repositories/queue_repository.py:69-70`)

The task asked: after reuse, does turning `needs_verification` back on make the linked photo block submit and appear in the review queue? Mostly yes:
- The checklist reads the setting live, so the item becomes "pending" and the submit check refuses the job. Correct.
- The photo appears in the admin review queue. It appears in an employee's queue only if no closed job uses it.

The problem is the second part. If the photo is also used by a completed job:
1. Photo P is on completed job 1 and open job 2 (reused).
2. An admin turns "Needs checking" back on for Passport photo.
3. Job 2 is now "pending" and cannot be submitted.
4. Employee B (job 2) does not see P in the review queue. If B opens it anyway, Verify, Reject and Replace are all refused: "Cannot verify a document used by a closed job (JOB-...)".
5. Job 2 waits until an admin verifies P. Nobody is told.

This could not happen before, because a shared document was verified when it was linked.

Fix direction:
- Owner to decide. Simplest: when the setting is turned on, accept that admins must verify these photos, and say so in the catalogue dialog hint. Or freeze the setting per job (already raised as S-2 in `2026-12-07-document-needs-checking.md`).
- If kept as is, at least a backend test that pins the current behaviour (job 2 pending, admin can verify, employee 422).

### Notes

**N-1: The `reusable` flag means two different things** (backend `services/document_service.py:201-212` `_reusable_flag`, `schemas/document.py:52-56`; frontend `components/ChecklistPanel.tsx:33-45`; test `tests/test_document_needs_checking.py:890-900`)

For a type that needs checking, `reusable` still means "not flagged". An uploaded Aadhaar is `reusable: true` but cannot be linked (pinned by `test_reusable_flag_unchanged_for_types_that_need_checking`). For a no-check type it means "can be linked". The value also flips when the setting is toggled (the test at line 890-892 shows this). The contract field has no description.

This does not break the frontend filter today:
- Checked types: the frontend still requires `reusable && status === 'verified' && !archived_at`, which matches `link_document`.
- No-check types: the frontend ignores `reusable` and re-derives the rule from `status`, `archived_at` and `reuse_block_reason`.

So the backend change to `reusable` is not used by anyone. And the frontend test fixture sends `reusable: false` for photos that the backend would send as `true` (`pages/ReuseUncheckedDocuments.test.tsx:27`). The tests pass only because the flag is ignored.

Fix direction: pick one. Either the frontend uses `d.reusable` for no-check items (one source of truth; then fix the fixture), or the backend leaves the flag as it was and the frontend keeps its own rule. Add a description to the contract field when it is next regenerated.

**N-2: Allowed statuses agree today, but by different rules** (backend `_reusable_status` at `services/document_service.py:769-778`; frontend `components/ChecklistPanel.tsx:41`)

Backend: status in `uploaded, processing, needs_review, verified` (a list of allowed values). Frontend: `status !== 'rejected'` (a list of refused values). With today's five-value enum they give the same set. A future status would be shown by the frontend and refused by the backend. Using `reusable` (N-1) removes this.

Also `processing` and `needs_review` can only appear on a photo from before the setting was turned off: main now refuses `needs_verification=false` on types with OCR fields, so photos are never read.

**N-3: Wrong refusal text for a rejected photo** (backend `services/document_service.py:806-807`)

A rejected photo is refused with "Only verified documents can be reused." For a no-check type that is not true: an unverified photo is accepted. Suggest "A rejected document cannot be reused." when the type needs no check. The frontend hides rejected photos, so users only see this after a race.

**N-4: "Uploaded" date is the first version's date** (frontend `components/ChecklistPanel.tsx:43, 306`)

The label and the sort use `created_at`, which is when the document was first uploaded. If the photo was replaced later, the newest file shows the old date and sorts too low. The owner asked for "the upload date". Small; fix only if replaced photos are common. A `current_version_uploaded_at` field would need a contract change.

Date formatting is right: `formatDate` converts to India time and prints DD-MM-YYYY. Sort order is right: the backend already returns `created_at desc, id desc`, and the frontend sort is stable, so ties keep the backend order. Items that need checking are not re-sorted; they keep the backend order (newest created first, not newest verified). That matches the old behaviour.

**N-5: Audit covers reuse, but not the state at link time** (backend `services/document_service.py:828-835`)

Every reuse writes `document_linked` with `job_id` and `checklist_item_id`, on the document. Tested (`tests/test_document_needs_checking.py:735-763`). It does not record the document's status, so later nobody can tell from the trail that an unchecked photo was reused. Suggest adding `status` to the details. Small change, no contract change.

**N-6: Locks and races are fine**

- `link_document` locks the target job, then the document (with `populate_existing`, so the archived, status and flag values are fresh). All reuse checks run after the document lock.
- Archive, reject, block and replace use `lock_for_write`: linked jobs, then the document, then a re-read of the links. If the link commits first, they see a new link and ask the user to retry. If they commit first, the link sees the new state and refuses.
- No lock cycle: the link holds only its target job before the document; the writers take the document last.
- The type setting is read without a lock. A link racing with "turn the setting on" can link an unchecked photo just after the switch. The result is the same as turning the setting on after the link (S-3 applies), so this is acceptable.

**N-7: Closed-job rules match a direct upload**

- Cancelled target: refused for everyone (`job_service.ensure_not_cancelled`). Tested.
- Completed target: refused for employees, allowed for admins (`ensure_no_closed_job`). Same as `upload`. Not tested.
- The source document's jobs do not matter: a photo from a completed or cancelled job can be reused. This is the point of the feature.
- Frontend: `JobDetailPage` passes `canChange={!readOnly}`; the cancelled-job test checks that the control is hidden.

**N-8: Record-level access holds**

- Another customer's document: refused with 404 (`document.customer_id != job.customer_id`). The same 404 as a missing document, so ids do not leak.
- A job the user may not access: 404 from `ensure_job_access`, before any document is read. Tested for an unassigned employee.
- An employee assigned to an open job of the customer can reuse any of that customer's documents, including ones first uploaded on another employee's job. This is the existing access rule (`assigned_to_open_job_of_customer`), unchanged.

**N-9: Test gaps**

Missing backend tests:
- another customer's photo on the reuse path (404);
- completed target: employee 422, admin 201;
- setting turned back on after reuse: item pending, submit refused, photo in the admin queue (S-3);
- employee replace of a shared unverified photo (S-1).

## What I verified

- **Backend diff.** Read `_reusable_flag`, `_reusable_status` and the new `link_document` on `07e3604` against `origin/main`. Read the callers and guards they depend on: `lock_for_write`, `can_access`, `ensure_no_closed_job`, `ensure_not_only_cancelled`, `apply_verify`, `apply_reject`, `add_version`, `archive`, `upload`, `_occupied`, `_item_state`, `build_checklist`.
- **Repositories.** `lock_document` and `lock_jobs` use `with_for_update` and `populate_existing`. `list_for_customer` orders by `created_at desc, id desc`. `documents_for_job_items` skips archived documents. No unlink route or service exists.
- **Review queue.** `queue_repository._conditions`: not archived, status `uploaded` or `needs_review`, type setting not false; employees need an assigned open job and no closed job. So a reused photo appears after the setting is turned on, except for employees when a closed job also uses it.
- **Status enum.** Five values (`uploaded`, `processing`, `needs_review`, `verified`, `rejected`). Backend and frontend allowed sets are equal today.
- **Frontend diff.** Read `reuseCandidates`, the label and option text, `canAdd`, and the new test file on `1ce23e2`. Checked `formatDate` (India time, DD-MM-YYYY). Searched the frontend for other uses of `reusable` and `reuse_block_reason`: only the checklist filter and the review page's flag notice.
- **Commands run.**
  - Frontend on `1ce23e2` (exported with `git archive`, `node_modules` linked from the main checkout): `vitest run` 31 files, 515 tests pass; `eslint .` clean; `tsc -p tsconfig.app.json --noEmit --types vite/client` clean.
  - Backend on `07e3604` (exported with `git archive`): `ruff check app tests` clean; `ruff format --check app tests` clean (199 files).
  - Backend tests not run (test databases in use by another run).

## Resolution (7 Dec 2026)

| Finding | Outcome |
|---|---|
| S-1 shared photo unprotected | Fixed (backend `c68b15a`): replace and reject protections apply to any document linked to two or more jobs, whatever its status. Employees cannot replace a shared photo; reject flags it instead of rejecting. Mutation caught. |
| S-2 employee cannot undo a reused photo | Fixed without a contract change: uploading to a filled no-check item on an open job adds a version if only this job uses the photo, or creates a new document and relinks this job's item if it is shared (`document_relinked` audited). Frontend "Upload a different {type}" control (`f72e131`). Mutations caught. |
| S-3 setting turned back on strands a job | Pinned by a test (item pending, submit refused, photo in the admin review queue). Behaviour left for the owner's open decision on live vs per-job settings. |
| N-1 `reusable` meaning | Frontend now uses `reusable` for all types plus status and archived checks. The contract description was skipped (it would change the contract). |
| N-2 status sets | Now aligned through `reusable` plus the rejected/archived checks. |
| N-3 refusal text | Fixed: "This document cannot be reused." for photos. |
| N-4 date | No current-version time in the list read; label says "first uploaded dd-mm-yyyy". |
| N-5 audit status | Added: `document_linked` records the status at link time. |
| N-6 to N-8 | No action needed. |
| N-9 tests | Added: other customer 404, completed target job (employee refused, admin allowed), setting back on, shared replace refused, relink upload. |
