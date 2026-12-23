# Review: saved customer documents go on new jobs

- Reviewed: `feat/backend-saved-documents` `40c2152`, `owner/contract-saved-documents` `bfb0cba`, `feat/frontend-saved-documents` `a05fa29` (against `feat/frontend-suggestions`)
- Reviewer: review agent, 2026-12-23
- Verdict: **not ready to merge.** Three blocking findings, all with small fixes. The main path (card on the new-customer form, then on the first job, still to be checked) is sound.

## Checks actually run

| Check | Result |
|---|---|
| Frontend vitest, `src/components`, `src/pages`, `src/lib` in the frontend worktree | PASS: 117 + 872 tests |
| `tsc -b`, ESLint on the four changed source files | PASS |
| Backend tests | **Not run**, as instructed (the test database was in use) |

The backend findings come from reading the code; none was reproduced by running it. Paths under `services/` and `repositories/` are in `backend/app/`.

## Blocking

### B-1 Insurance and PUC of one vehicle are put on another vehicle's job
`services/document_service.py:996`. A paper counts as a vehicle paper only if its type has a `vehicle_role`. The trial setup creates `INSURANCE_POLICY` and `PUC` **without** a role (`scripts/trial/setup_trial.py:74`, `:76`), and `load_catalogue.py` never sets one. For them the "own vehicle only" rule is skipped.
- Scenario: a customer has a scooter and a car. The scooter's policy was verified on an earlier job. Staff open "RC Renewal" for the car: the scooter's policy goes on as **verified**, so nobody is asked to look, and the required item counts as done.
- Fix: also treat a type as a vehicle paper when `canonical_type(code)` is RC, INSURANCE_POLICY, PUC, PERMIT, FITNESS or TAX. Without a role there is no vehicle reading, so it is then left for staff, which is the safe result. Test with a role-less `INSURANCE_POLICY`. (The owner may also set the roles in the catalogue, but the code must not depend on it.)

### B-2 Someone whose own job is closed can verify, reject or re-read a document of another person's open job
`services/document_service.py:198` (`ensure_open_for_check`), used by verify, reject, OCR review and OCR retry. It passes when **any** job using the document is open, not when a job **of this employee** is open. `ensure_can_review` and `assigned_job_needs_check` also accept an assignment to a closed job, and assignments are kept when a job closes.
- Scenario: E1's job is completed with the Aadhaar unchecked. E2 opens a new job, and the Aadhaar goes on it. E1, with no open work for this customer, can reject it (E2's item becomes "rejected") or verify it and write its values to the customer. Before this change E1 was refused ("used by a closed job").
- Fix: for a non-admin, require an active assignment to a linked job that is open **and** needs the check. `assigned_job_needs_check` can take the extra `Job.status.not_in(FINAL_STATUSES)` condition. Test both employees.

### B-3 A saved document that a closed job also used never reaches the employee's review queue
`repositories/queue_repository.py:78`. The employee queue still leaves out every document linked to a closed job. The check is now allowed (`ensure_open_for_check`), but the queue was not changed to match. Completing a job never waits for its documents, so this will be common.
- Scenario: job 1 is completed with the Aadhaar unchecked. Job 2 gets it automatically and shows "pending", but the assigned employee's review queue and "documents to review" count do not include it. The owner's "review needed" is easily missed; only an admin's queue shows it.
- `by_hand` hides this: in `test_queues.py::test_review_queue_scope`, without the marker `on_open` is also put on the later "closed" job and should drop out of the employee's queue, failing the test's own assertion.
- Fix: remove that condition (the line above already requires an open job of theirs that needs the check) and update the module docstring. Decide the same for vehicle readings (`:222`) together with `vehicle_intake.resolve` (`services/vehicle_intake.py:924`), which still refuses closed jobs. Then remove `by_hand` from that test.

## Should fix

### S-1 The employee who uploaded a file can be left unable to correct it
`services/document_service.py:611`, `:717`, `:1063`. Once a second job has the document, for the job it was uploaded for: replacing gives 409 ("Upload a new document for this job instead"), uploading gives 409 (item already filled), and taking it off gives 422 ("Replace its file or reject it instead"). If it is verified, rejecting only flags it.
- Scenario: E1 verifies the wrong person's PAN on job A. Job B is opened and gets it. E1 sees the mistake and every route is refused; only an admin can fix it. This used to need a deliberate reuse; now it happens by itself. (While unchecked, reject and then upload still works.)
- Fix: refuse the removal only when this job is the document's **only** link, and offer the button in that case too (`from_customer` alone no longer decides it).

### S-2 Creating a job for a vehicle can deadlock with the reading of its RC
`services/job_service.py:221` and `:257`. Inserting the job takes a foreign-key lock on the vehicle, then `attach_saved_documents` waits for the document. The OCR worker holds the document and then locks the vehicle `FOR UPDATE` (`services/vehicle_intake.py:461`, `:603`; `resolve` does the same at `:967`). The order is reversed.
- Scenario: an RC of a known vehicle is still being read when staff create a job for that vehicle. PostgreSQL ends one transaction. `create_job` retries only `IntegrityError` and there is no `OperationalError` handler, so staff may get a 500. The window is short.
- Fix: lock the customer's candidate documents at the start of each attempt, before the job number and the job insert (the types come from the service's requirements). This also stops the global job-number row being held while waiting for a document. Add a two-session test.

### S-3 Verified always wins, whatever its age, so jobs that need a *new* paper look ready
`services/document_service.py:969`, `repositories/document_repository.py:338`. The owner said "review needed", but a verified document counts as done without anyone looking. The trial catalogue has items where the old one is wrong:
  - `ADDRESS_PROOF` on Aadhaar Address Update and Voter ID Shifting ("New address"): the old address is marked verified.
  - `BANK_PASSBOOK` on Loan ("Last 6 months statement"), `INCOME_PROOF`, `MEDICAL_CERT`, `PREVIOUS_POLICY`: they belong to a period.
  - `PHOTO` on UAN nomination ("nominee photo"): the customer's own photo is marked received, with no check at all.
  - `AADHAAR` with several allowed ("Buyer and seller"): one verified card completes the item.
  - A newer unchecked upload loses to an older verified one.
- Fix: add at least `ADDRESS_PROOF`, `INCOME_PROOF`, `MEDICAL_CERT` and `PREVIOUS_POLICY` to the codes left for staff. **Owner to decide:** should a verified document from an earlier job need a quick "still correct" confirmation? A per-type catalogue setting would be better than a code list later.

### S-4 A card that was not recognised in time is saved as "Other document", which never goes on a job
`frontend/src/components/CustomerForm.tsx:310`, `FillFromDocument.tsx`. After a timeout or a failed reading the choice stands on "Other document", and the hint says "Jobs that need this document will then get it by themselves". `OTHER_DOCUMENT` is in `ONE_TIME_CODES`, so that is untrue.
- Scenario: OCR is slow and the Aadhaar times out. Staff type the details and save. The UAN job asks for the Aadhaar again, which is the owner's original complaint.
- Fix: when the type is unknown or "Other document", ask "Which document is this?" with a visible warning that "Other document" will not go on jobs, or require a choice. Show the current hint only for other types. Add a timeout test.

### S-5 Rejecting a shared document changes finished jobs without saying so
`services/document_service.py:717`, `frontend/src/pages/DocumentReviewPage.tsx:309`. An unchecked document is now rejected for every job, including completed ones, whose checklist then shows "rejected". The dialog does not mention other jobs, and `document_rejected` (`:749`) does not record which jobs were affected, although `document_reuse_blocked` does.
- Fix: add `job_ids` to the audit entry and a line in the dialog ("Every job using it will ask for a new one"). Do not name jobs the employee cannot see. Confirm with the owner that a completed job's record may change this way.

### S-6 The new rules lack tests where the old ones were bypassed
Nearly all `by_hand` uses are legitimate: they test picking by hand, which needs an empty item. Besides `test_review_queue_scope` (B-3), three access tests now cover only the old world: `test_review_needs_review_rights`, `test_employee_cannot_replace_document_of_someone_elses_job` and `test_coworker_cannot_unverify_a_shared_document_by_replacing_it`.
- Fix: add twins on the automatic path. An employee on the second job may verify and reject, but gets 409 on replace; a closed-job employee gets 403 or 422; the queue shows the document. Also missing: attached while `processing` and then read; creating a job while the document is being verified, rejected or archived; removal from a completed job (employee refused).

## Nice to have

- **N-1** `CustomerForm.tsx:131`: any 404 is shown as "upload has expired". A deleted document type (`document_read_service.py:687`) also gives 404. Return 422 for an unknown type, or check the message.
- **N-2** `CustomerForm.tsx:313`: after a timeout the list has two "Other document" entries. While the types load, a recognised Aadhaar is also labelled "Other document".
- **N-3** `documentRead.ts:142`: if polling fails after the upload was accepted, the read's id is dropped, so the picture is not kept and the tray is already empty. Treat it like a timeout.
- **N-4** `document_read_service.py:717`: the audit does not record that a person changed the recognised type. Add the old and new type ids.
- **N-5** "Yes, take it off" cannot be undone for an unchecked document: reuse by hand accepts only verified ones. Say so in the confirmation, or let it be put back.
- **N-6** Documents are attached only when a job is **created**. A second job already open still asks again after an upload to the first, or after a shared rejection. Tell the owner, or offer it on open jobs later.

## Who can do what now, compared with before

| | Before | Now |
|---|---|---|
| See a customer's documents | Assigned to one of their open jobs | Same, but the attached ones stay visible after that job closes |
| Verify or reject a file from another person's job | Only after a verified document was reused by hand | Anyone who opens a job needing it. Necessary for the design, but see B-2 |
| Replace a shared file | Admin only | Same |
| Take a document off a job | Not possible | Staff of that open job; never the job's own upload; admin only once completed; nobody once cancelled |

## What is fine

- The new DELETE route checks job access, item and link, gives 404 without revealing whether the document exists, is audited, and locks job then document.
- Creating a job while the same document is verified, rejected, archived or taken off: the document is re-read under its lock, and the other side gets the existing "please retry" 409. The retry in `create_job` rolls back links and audit with the job, then redoes them.
- One document cannot be linked twice to a job: requirements are unique per type. Archived, rejected, flagged and other customers' documents are left out.
- Unchecked files are not shared between jobs that need a check and jobs that do not, in either direction.
- Attached while `processing`: the checklist polls, and OCR finishes normally. If the link appears while OCR is saving, the task retries.
- A read used while its own OCR is pending or running: that task skips it, the document gets its own OCR task, and the 24-hour clean-up keeps the file.
- Changing the type discards the old reading and runs the new type's OCR. Inactive types and PDF screenshots are refused before anything is saved, and the read stays usable.
- Frontend: a second upload or "Do not keep" clears the chosen type; the duplicate-customer path keeps document and type; the expired and used paths drop both. The add-vehicle form is unchanged.
- The contract change is additive and matches the routes and schemas as read.

## Resolution (owner, 2026-12-23)

All three blocking findings and all should-fix findings are dealt with on the same branches.

- **B-1 fixed.** RC, insurance, PUC, permit, fitness and tax papers count as vehicle papers by their code, with or without a role. Tested without a role.
- **B-2 fixed.** An employee needs an open job of their own that needs the document checked. Otherwise the old closed-job refusal applies. Tested with two employees.
- **B-3 fixed.** A closed job no longer hides the document from the queue of the employee with the open job. Vehicle readings and `vehicle_intake.resolve` follow the same rule. `by_hand` is removed from `test_review_queue_scope`; the end of `test_employee_queue_hides_other_jobs_and_closed_job_documents` now states the new rule, and that the document leaves the queue with the employee's own job.
- **S-1 fixed.** Only a job's own upload that no other job uses must stay. The new optional field `can_remove` tells the screen.
- **S-2 fixed.** The customer's documents are locked before the job number and the job. The order is tested; there is no two-session test.
- **S-3 fixed in part.** Address proof, income proof, medical certificate and previous policy go on only while they still need their check. The rest keep "verified once is enough", because the owner asked not to be asked twice; staff can use a different one.
- **S-4 fixed.** The form asks what the document is and says that "Other document" is only kept with the customer.
- **S-5 fixed.** The audit entry has `job_ids` and the dialog says that waiting jobs will ask again. A completed job's checklist can still change this way.
- **S-6 fixed in part.** Added: two employees on the automatic path (check, reject, replace, queue) and a document still being read. Not added: tests with two sessions at once.
- **N-1, N-2, N-3, N-4 fixed.** **N-5:** the confirmation says another one must be added.
- **N-6 not done.** Documents go on when a job is made; jobs already open are not changed. Told to the owner.
