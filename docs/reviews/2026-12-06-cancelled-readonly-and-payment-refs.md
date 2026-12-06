# Review: cancelled jobs read-only, and payment reference rules

- Backend branch: `feat/backend-cancelled-readonly-and-refs`, commits `64a1309` and `18d89e3` (`git diff origin/main...`)
- Frontend branch: `feat/frontend-cancelled-readonly-and-refs`, commit `45a1cd4`
- Base: `origin/main` at `407468a`
- Owner rules checked against: 6 Dec 2026 (cancelled jobs read-only for everyone; payment reference shapes per method)
- Reviewer: independent review agent. Static reading of both branches. Frontend checks run. No backend tests run, because the test databases were in use by another run.

## Summary

Both branches do what the owner asked, for every request a person can make.

Backend:
- One guard, `job_service.ensure_not_cancelled`, is used where the action is addressed to a job: job edit, fee add, edit and remove (all through `_locked_job`), upload to a job, and link to a job's checklist.
- `document_service.ensure_not_only_cancelled` is used for document-level changes: replace, verify, reject (before the shared-document flag), archive, OCR review, OCR retry and vehicle intake resolve.
- Status, assignment, cancel and payments were already refused for cancelled jobs; that is unchanged.
- Every guard runs after the job row is locked with `FOR UPDATE` and `populate_existing`, the same lock `cancel_job` takes. So a cancel and a fee add, upload or payment run one after the other, and the later one sees the real status. I found no race window in request paths.
- Completed jobs keep the old rule. Reads, previews, downloads, receipt view, search and reprint, and an admin void still work.
- Payment references are normalised in the schema before the idempotency fingerprint is taken, so a retry with the same reference typed differently replays correctly.

Frontend:
- The job page, new-job wizard, fees, payments, status and checklist panels hide change controls on a cancelled job.
- The document review page hides review, intake, replace and archive when every job using the document is cancelled.
- Reference validation matches the backend for UPI, cheque, card and bank transfer.

No blocking findings. Three substantive ones:
- **S-1 (backend):** OCR that finishes after the cancel still creates or fills a vehicle from an RC on the cancelled job.
- **S-2 (frontend/backend mismatch):** for method `other`, the frontend removes spaces and dashes; the backend keeps the text as typed.
- **S-3 (frontend):** the customer page still shows Replace and Archive on documents used only by cancelled jobs.

## Findings

### Blocking

None.

### Substantive

**S-1: OCR finishing after a cancel still runs vehicle intake** (backend, `workers/ocr_handler.py:84-149`, `services/vehicle_intake.py` `process`)

The worker does not look at job status at all. It locks only the document (`:114`), not the document's jobs.

Scenario:
1. An employee uploads an RC to a pending job. The upload queues the `document_ocr` task.
2. The admin cancels the job a minute later, before the worker gets to it.
3. The worker reads the RC, sets the document to `needs_review` and calls `vehicle_intake.process` (`:147`).
4. That creates a new vehicle for the customer, or fills empty fields on an existing one, and writes `vehicle_updated` audit rows.

The owner rule lists "vehicle intake through it" as refused. Customer data is safe: OCR values reach the customer only through `ocr_service.review`, which is now guarded. The OCR result itself and the status move to `needs_review` are bookkeeping and are fine to keep.

Fix direction (backend): in `run_document_ocr`, after taking the document lock, read the document's linked jobs. If there is at least one and all are cancelled, save the OCR result but skip `vehicle_intake.process`. To close the race fully, take the job locks first, in the same order as `lock_for_write` (jobs, then document). Add a test: upload an RC, cancel, run the task, assert no vehicle and no intake row. Optionally skip the `ocr_failed` notification in `send_to_manual_review` (`:207`) for documents used only by cancelled jobs, since nobody can act on it.

**S-2: For method `other`, the two sides store different text** (frontend `components/PaymentsPanel.tsx:379`, `lib/paymentReference.ts:4`; backend `schemas/payment.py:60-69`)

- The frontend sends `normaliseReference(reference)` for every method except cash. "Deposited at branch" is sent as "Depositedatbranch". `Payments.test.tsx:594` asserts this.
- The backend has no rule for `other` and stores the text as given. `test_reference_is_normalised_per_method` asserts "Paid via wallet - ref 9" is kept.

So a payment entered in the app is stored squashed, and the same payment sent by any other client is stored readable. The receipt prints the squashed text.

The owner text ("spaces and dashes are removed first, then by method ... other: any text") can be read either way. The backend reading is the more useful one, because "other" is free text.

Fix direction: owner to confirm. If the backend reading stands, the frontend should send `reference.trim()` for `other` and normalise only for the four shaped methods. Fix the test at `Payments.test.tsx:594`.

**S-3: Replace and Archive still show on the customer page** (frontend, `pages/CustomerDetailPage.tsx:261`)

The customer documents table renders `<DocumentActions doc={d} isAdmin={isAdmin} />` without `readOnly`.

Scenario: an admin opens a customer whose only job was cancelled. Each document of that job still shows Replace and Archive. Clicking either is refused by the server with "This job is cancelled, so it cannot be changed." Nothing is changed, but the control should not be there; the document review page already hides it.

Fix direction (frontend): work out "used only by cancelled jobs" for each row, the same way `DocumentReviewPage` does (the customer's jobs are likely already loaded, or the job ids can be looked up), and pass `readOnly`. If that is too costly per row, hide the two buttons here and leave them on the review page.

### Notes

**N-1: The "Value error, " prefix reaches the screen, on the whole form** (backend `schemas/payment.py:68`; frontend `lib/api.ts:165-179`)

The rule is checked in a `model_validator`, so a refusal arrives as `{"loc": ["body"], "msg": "Value error, A UPI transaction ID must be exactly 12 digits."}`. I confirmed this by building `PaymentCreate` directly. `mapValidation` shows `msg` as is and cannot map it to the reference field, because `loc` has no field name.

The frontend checks the same rules first, so a person using the app should not see it today. It would appear if the rules ever drift, or if a different client is used. The frontend test "shows the backend 422 detail" uses a plain string detail, not the real shape, so it does not cover this. The "A transaction reference is required" message from the same validator has had the same prefix since Phase 3.

Fix direction: either raise `pydantic_core.PydanticCustomError("reference_number", message)` in the backend (no prefix; no contract change), or strip a leading "Value error, " in `mapValidation`.

**N-2: Small wording and case differences** (frontend `lib/paymentReference.ts:38`)

- The bank transfer message is "A bank transfer reference must be 12 to 22 letters or digits." The backend says "A bank transfer reference (UTR) must be ...". Harmless, but the comment says "the same rules as the server".
- The frontend does not upper-case. It sends "ab12cd" and the backend stores "AB12CD". The fingerprint uses the stored form, so retries still match. Only the restored pending form shows the lower-case text.

**N-3: Only ASCII hyphens are removed** (`schemas/payment.py:39`, `lib/paymentReference.ts:4`)

An en dash (`–`), a non-breaking hyphen or full-width digits, as pasted from some bank apps or SMS, are refused on both sides. The two sides agree, so this is a choice, not a bug. Python's `\s` also removes the control characters `\x1c`-`\x1f`, and JavaScript's does not, but the frontend sends an already cleaned value, so this cannot cause a mismatch through the app.

**N-4: A payment left unconfirmed across the deploy can be shown as refused** (`components/PaymentsPanel.tsx` `onError`; backend `payment_service.request_hash`)

Scenario: just before the deploy, someone records a UPI payment with the old reference "UTR4455". The reply is lost, so the pending payment stays in sessionStorage with its key. After the deploy they press Record again. The body is now refused with 422 before the key is looked up. The form treats 422 as "refused, nothing recorded" and clears the key, but the payment was recorded.

The window is very small, and the payments list is refreshed on load (the existing "look at the real list before anything is resent" step), so the person would see it. Mention it in the release note: deploy when nobody is mid-payment.

**N-5: Cash reference** (`schemas/payment.py`, test case `("cash", "Till 2", "Till 2")`)

The backend still accepts and stores free text for cash. The frontend now hides the field for cash and sends nothing. The owner wrote "cash: none". If that means "no reference at all", the backend should drop it. If it means "no rule", this is correct. Owner to confirm.

**N-6: Employees and documents shared with a cancelled job** (`services/document_service.py:154`)

A document used by an open job and by a cancelled job can be changed by an admin, as the rule says. An employee assigned to the open job is still refused, because `ensure_no_closed_job` counts cancelled as closed. This is the old behaviour, unchanged, and the employee review queue already hides such documents. The rule text ("refused only when every job using the document is cancelled") could be read as allowing the employee. Owner to confirm the current behaviour is wanted.

**N-7: The document review page** (frontend `pages/DocumentReviewPage.tsx:80-88, 246, 268`)

- While the job queries load, `allJobsCancelled` is false, so the review controls show for a moment and then disappear.
- When every job is cancelled, the whole `ReviewPanel` and `VehicleIntakePanel` are hidden, including what OCR read. Reads are still allowed by the rule. Consider showing the read values without the action buttons.
- For an employee who cannot read one of the jobs, the controls stay and the server refuses. This is documented in the code and tested.

**N-8: `cancelReasonOf` reads a field the contract does not have** (frontend `lib/jobs.ts:7`)

`JobRead` has no `cancel_reason`, so the banner never shows a reason today. It is harmless, but it is a contract request, not a frontend feature. Ask the owner to add an optional `cancel_reason` to `JobRead`, or remove the code. The reason is already in the status history.

**N-9: Test gaps**

- No test for OCR finishing after the cancel (S-1).
- No test that the same Idempotency-Key with the same reference typed differently ("4123 4567 8901" and "412345678901") replays. The code handles it; a test would keep it that way.
- No concurrency test for cancel against fee add, upload or payment. I checked the locking by reading (see below), so this is optional.

## What I verified

- **Every write route.** I listed all 51 POST/PUT/PATCH/DELETE routes and followed the job, fee, document, checklist, OCR, intake, payment and receipt ones into the services:
  - job edit: `update_job` refuses after `ensure_job_access` (so an unassigned employee still gets 404, not a hint).
  - status: `STATUS_TRANSITIONS["cancelled"]` is empty; assign and unassign and cancel refuse `FINAL_STATUSES`.
  - fees: add, edit and remove all go through `_locked_job`, which now refuses.
  - payments: `_record` refuses under the job lock, after the replay check (a replay of a pre-cancel payment is a read and is fine).
  - void: still allowed for admins, under the job lock.
  - receipt print: a POST, but only a reprint; allowed.
  - upload with `job_id` (with or without a checklist item) and checklist link: refused.
  - replace, verify (both the route and `apply_verify`), reject (before the shared flag), archive, OCR review (before any value is applied), OCR retry, vehicle intake resolve: refused when every linked job is cancelled.
  - `/tasks/{id}/retry` refuses `document_ocr` tasks, so it cannot bypass the OCR retry guard.
  - Customer, vehicle, catalogue, user and reminder routes do not write to a job.
- **Workers.** `run_document_ocr` writes the OCR result, the document status and, for an RC, the vehicle (S-1). It never writes to the customer or the job. The daily clean-up never touches jobs, documents, payments or receipts.
- **Locking.** `get_job_for_update` and `document_repository.lock_jobs` both use `FOR UPDATE` with `populate_existing`, so the status read after the lock is fresh. `cancel_job` takes the same lock. Fee writes, payments, upload, link and `lock_for_write` (jobs, then document) all lock the job before checking. The review queue already hides documents used only by closed jobs.
- **Changed tests.**
  - `test_closed_jobs_are_read_only_for_employees` and `test_employee_cannot_add_to_closed_job` keep their completed case, including the admin-correction assertion. The cancelled case moved to `test_cancelled_jobs_are_read_only_for_everyone` and `test_fees_cannot_be_added` (both roles).
  - `test_phase1_flows.test_cancelled_job` now expects the admin fee removal to be refused, with fees unchanged and no `fee_removed` audit row.
  - `test_completed_jobs_still_allow_admin_corrections` covers admin job edit, fee add, edit, remove, upload, verify and replace on a completed job, and the employee refusals.
  - `test_cannot_remove_people_from_closed_jobs` still covers both statuses.
  - Reference changes in `test_collections`, `test_receipts` and `test_phase3_flows` only swap old free-text references for valid ones. No assertion was weakened. The phase 3 test still checks that the reference never appears in the audit trail.
  - No coverage was lost for completed jobs.
- **Reference rules.** Built `PaymentCreate` directly with the backend's Python for edge cases: lower-case card is upper-cased; NBSP is removed; en dash, full-width digits and zero-width space are refused; `other` keeps inner spaces; blank cash becomes null; the refusal `loc` is empty and `msg` has the "Value error, " prefix (N-1).
- **Idempotency.** `request_hash` uses `data.reference_number` after the model validator, so the fingerprint is taken on the normalised value. Existing rows are not touched by any migration, and `test_reference_rules_do_not_change_existing_payments` checks a legacy row reads back unchanged.
- **Security criteria.** No new data in list views or exports. References are not identity numbers and are not exported. Audit rows are unchanged; a refused action writes none. No contract change: the rules are in a validator, not a schema pattern, and the 422 shape is already documented.
- **Frontend controls on a cancelled job.** Job page banner; no status buttons, no cancel, no assign or unassign (`AssigneesPanel` already used `isClosed`); fees read-only for admins too; no payment form, Void kept for admins; checklist read-only; new-job wizard; document review page. Only the customer page is missed (S-3).
- **Commands run.**
  - `bash scripts/check.sh frontend` on `45a1cd4`: npm ci, TypeScript build, ESLint and tests all pass (29 files, 490 tests).
  - `ruff check app tests` and `ruff format --check app tests` on `18d89e3`: clean.
  - Backend tests not run (test databases in use by another run).

## Resolution (6 Dec 2026)

| Finding | Outcome |
|---|---|
| S-1 OCR worker fills vehicles after cancel | Fixed (backend `6ea59e0`): the worker locks the jobs, then the document, in the same order as cancel; it stores the OCR result but skips vehicle intake when every linked job is cancelled. Tests for a new and an existing vehicle; mutation caught. |
| S-2 "other" text stripped | Fixed (frontend `69a6dd9`): "other" is sent trimmed, as typed. Matches the backend. |
| S-3 customer page Replace/Archive | Fixed (frontend `69a6dd9`): hidden when every linked job is cancelled; mutation caught. |
| N-1 "Value error, " prefix | Fixed on both sides: backend per-method messages use `PydanticCustomError`; the frontend strips the prefix and shows reference errors under the field. |
| N-2 message / upper-case | Fixed: same UTR message; card and bank codes upper-cased before sending. |
| N-3 dashes and digits | Accepted: both sides agree. |
| N-4 retry across the deploy | Accepted: release note. A payment confirmed just before the deploy with an old-style reference may show a 422 on retry; check the job's payments before re-entering it. |
| N-5 cash reference | Accepted as today: optional, no rule; the form hides it. |
| N-6 employees on shared documents | Accepted: unchanged earlier rule (employees never change a document used by a closed job). |
| N-7 review page flash / OCR values | Fixed: controls wait for the jobs; OCR values shown read-only on cancelled jobs. |
| N-8 cancel_reason not in contract | Fixed: removed; the banner says "This job was cancelled. It is read-only." Showing the reason would need a contract addition. |
| N-9 test gaps | OCR-after-cancel and same-key retry with differently typed reference added. Cancel-vs-write races rely on the shared row lock, which the review confirmed; no timing test added. |

Checks after fixes are recorded in the PR descriptions.
