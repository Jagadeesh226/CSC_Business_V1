# Review: three job states, Update box with follow-ups, two fee types (frontend)

- Frontend branch: `feat/frontend-jobs-fees`, commit `6179420`
- Base: local branch `owner/jobs-fees-contract` (`docs/contracts/openapi.json` from that branch)
- Owner decisions treated as approved, not defects (12–13 Dec 2026):
  - Job states are pending (red), completed (green) and cancelled (grey). Only an admin can cancel.
  - There is no submit step and no document gate.
  - The fee types are expense and department. Old receipts keep their old labels.
- Reviewer: independent review agent. I read the full diff (35 files). I compared every removed test with its replacement. I grepped `frontend/src` for removed statuses, fee types and fields. I checked the IST helpers against the backend `_default_follow_up` / `add_update` (`feat/backend-jobs-fees`). I ran the frontend checks in a detached scratch worktree.

## Verdict

**Approve with follow-ups.** I found no blocking defect. There are three should-fix items:

- S-1: the success message and keyboard focus are lost after End service or Reopen.
- S-2: a half-filled follow-up time is silently replaced by the default.
- S-3: the "ready to submit" wording is still used, though there is no submit step.

None of them sends wrong data to the server.

What I checked and found correct:

- **IST conversion is correct in any browser time zone.**
  - `istLocalToIso` (`frontend/src/lib/followUp.ts:9-14`) takes the `datetime-local` wall-clock string as it is and adds `+05:30`. It never builds a `Date` in the browser's zone, so the browser's time zone and DST cannot shift it.
  - `isFuture` compares epoch milliseconds, so it does not depend on the browser zone either.
  - `defaultFollowUp` copies the server rule exactly: 10:00 IST on the due date if that is still ahead, else now + 24 h (`job_service._default_follow_up`). Display goes through `formatDateTime`, which renders in IST.
  - The tests pin the offset and the UTC instant.
- **Double submit is prevented.** `useOnce` guards the action and the buttons are disabled while it is pending, in both the Update box and Cancel. Tests cover a double click on the Update box.
- **The cache is refreshed after an update.** After an update the page invalidates:
  - `['job', id]`. This is a prefix, so it also refreshes the job's updates, status history, fees and payments.
  - `['jobs']`, `['dashboard']` and `['work-queue']`.
- **409 is handled.** On 409 the job is reloaded, and a cancelled job then shows the read-only notice.
- **Permission gating matches the server.**
  - `canRecord` is true for an admin or an assigned employee, the same rule as `ensure_job_access` and `add_update`. Other employees get 404 on the job itself.
  - Inactive users are refused by the session.
  - Cancel is shown only to an admin on a pending job. This matches `cancel_job`, which refuses completed and cancelled jobs.
  - Admins see no "End service" button on a completed job. The server would accept it, so this is a safe narrowing.
- **No removed values are left in live code.** A grep of `frontend/src` for `in_progress|waiting_for_documents|submitted|third_party|override_document_check|StatusPanel` finds them only in:
  - the history label and tone maps, which are kept for old `JobHistoryStatus` rows;
  - `feeTypeLabel`, which reprints old receipts.

  The fee form, edit row and totals use only `expense` and `department`. `ReceiptDetailPage` uses the snapshot `label` first.
- **The contract matches.** Regenerating `schema.d.ts` from the base branch's contract gives no diff. The request bodies match `JobUpdateCreate`: `follow_up_at` is omitted when empty and never sent with `end_service`. They also match the exports `follow_up_due`, the jobs list `follow_up_due`, `FeeTotals.expense` and `WorkQueue.jobs_follow_up_due`.
- **Tests were rewritten, not weakened (rule 10).** Every removed StatusPanel test covered behaviour the owner removed: the status buttons, the submit 422, the admin override, and the override offered only for the documents refusal. Each one has a replacement:
  - The UI has no old buttons, override or submit step.
  - A remark is required.
  - Exact request bodies are checked for end_service, for follow_up with the default, and for follow_up with an IST time.
  - Past times are refused.
  - 409 shows the message and reloads the job.
  - A double click sends one request. This keeps the old double-submit test.
  - Reopen works for an assigned employee; an unassigned employee is refused.
  - The latest remark, the chip, and the remarks list (order, author, IST times, outcome) are shown.
  - The empty state is shown.
  - Admin-only cancel is covered for pending, and no cancel is offered on completed or cancelled jobs.
  - The fee options and totals rows are covered.

  The `cancel control` `it.each` over four old statuses became one pending case, because only pending is cancellable now. `StatusBadge.test` asserts the three colours, and `format.test` covers old and new labels.

## Findings

### Blocking

None.

### Should fix

**S-1. "Update saved." and keyboard focus are lost after End service or Reopen.**
`frontend/src/pages/JobDetailPage.tsx:168` (`key={`${j.id}-${j.status}`}`) together with `frontend/src/components/JobUpdatePanel.tsx:110-114`.

- After End service, `onSuccess` invalidates `['job', id]`. The refetch returns `status: 'completed'`, so the key changes and React remounts `JobUpdatePanel` with a fresh `useMutation`.
- `post.isSuccess` is then false, so the `role="status"` "Update saved." message disappears, usually before a screen reader reads it.
- The focused button is unmounted, so focus drops to `<body>`. Keyboard users land at the top of the page.
- The same happens on Reopen (completed → pending). It does not happen on a plain follow-up on a pending job, because the status does not change.
- The tests miss this because their mocked `GET /jobs/21` keeps returning a pending job after the POST.
- Fix:
  - Remove the `key`. Nothing in the panel needs a reset on a status change, because the form is cleared in `onSuccess`.
  - Or lift the confirmation into `JobDetailPage`, as `saved` already is ("Job details saved.").
  - After success, move focus to `#update-heading`, which already has `tabIndex={-1}`.
  - Add a test whose job GET returns `completed` after the POST, and assert that "Update saved." is still shown.

**S-2. A half-filled follow-up time is silently dropped and the default is used.**
`frontend/src/components/JobUpdatePanel.tsx:87` (`if (outcome === 'follow_up' && when)`) and `:126`.

- A `datetime-local` input reports `value === ''` until every part is filled. For example, Chrome on desktop gives `''` for "14-12-2026, --:--".
- Scenario: the employee types a date, skips the time, and presses "Follow-up needed". No time is sent, and the server sets 10:00 on the due date or now + 24 h. The employee believes they chose the 14th.
- Fix: keep a ref to the input and check `input.validity.badInput` (or `!input.validity.valid`) in `send`. Show "Enter both a date and a time, or leave it empty." Add a test that sets `badInput`.

**S-3. The "ready to submit" wording is still used, though there is no submit step.**

- `frontend/src/pages/DashboardPage.tsx:91` shows "Jobs ready to submit".
- `frontend/src/pages/JobsPage.tsx:20` and `frontend/src/components/ExportsSection.tsx:33` both show "Ready to submit".
- The filter value `ready_to_submit` is contract API and must stay. Only the label is wrong.
- The contract defines it as "pending, and every required document is verified". It also matches pending jobs whose service needs no documents (backend review N-1).
- Recommended wording:
  - tile: "Jobs with all documents ready";
  - filter option: "All documents ready" (in both the Jobs list and Exports).
- Update `Shortcuts.test.tsx`, which asserts the old text.

### Nits

**N-1. An employee on a completed job sees "(read-only: this job is closed)" next to a working Reopen button.**
`frontend/src/pages/JobDetailPage.tsx:111` with `:168`. This matches the server (backend review N-2), but the wording is contradictory. Suggested text: "(closed: reopen it below to make changes)". Alternatively, the owner may make Reopen admin-only.

**N-2. The follow-up picker has no `min` or `max`.**
`frontend/src/components/JobUpdatePanel.tsx:126`.

- The server refuses times more than a year ahead with a 422 ("within a year from now"). The client never checks this, so a typo such as 2062 costs a round trip.
- The 422 message is shown, so nothing breaks.
- Add `min`/`max` in IST wall-clock form, and the same one-year check in `send`.

**N-3. The default-time hint is worked out once, when the page opens.**
`frontend/src/components/JobUpdatePanel.tsx:55` (`useMemo` on `due_date` only).

- If the page is left open past 10:00 on the due date, the hint still says "10:00 on the due date", but the server will use now + 24 h.
- The "in 24 hours, <time>" text also goes out of date.
- Work it out inside `send`, or on each render. It is cheap.

**N-4. The remark is not marked as required.**
`frontend/src/components/JobUpdatePanel.tsx:115-119`. The time field says "(optional)", but the remark has neither `aria-required` nor "(required)". Add `aria-required="true"`, or label it "Remark (required)". The same applies to "Reason for cancelling" (`CancelJob.tsx:70-72`).

**N-5. After a 409 (job cancelled meanwhile) the typed remark is lost without a word.**
`frontend/src/components/JobUpdatePanel.tsx:73-76`.

- The reload replaces the panel with "No further updates are possible", which also removes the error alert.
- This is acceptable, but the cancelled banner could say that the update was not saved. Alternatively, show `message(post.error)` from the page.

**N-6. The notification bell stays stale after an update or a cancel.**

- The server settles `follow_up_due` notifications in both cases. Neither mutation invalidates `['notifications']`, so the header count can show a settled reminder for up to `UNREAD_POLL_MS` (60 s).
- `CancelJob` also does not invalidate `['work-queue']`. This is harmless today, because the dashboard refetches when it opens (`staleTime` 0).
- Add `invalidateQueries({ queryKey: ['notifications'] })` to both mutations, and `['work-queue']` to cancel.

**N-7. The dashboard's "Open jobs by status" now holds one tile, Pending.**
`frontend/src/pages/DashboardPage.tsx:132-138`. It repeats "Open jobs". Consider removing that sub-section, and showing `jobs.follow_ups_due` from `/dashboard` (contract field, unused today) in the Jobs tiles.

**N-8. Old links and export re-runs that use removed values fail with a 422.**

- A bookmarked `/jobs?status=in_progress` sends the value. The select shows "Any" while the list shows an error.
- "Request again" on a pre-migration export with old filters (`ExportsSection.tsx:256`) also gets a 422.
- The owner accepted the export case in the backend review. For the jobs list, consider dropping an unknown `status` from the URL.

**N-9. The Reopen path offers no time picker.**
`frontend/src/components/JobUpdatePanel.tsx:115`, where `!completed` hides the picker. Reopening always uses the default time. The hint says so, so this is a product choice, not a bug. Confirm it with the owner.

## Contract

No mismatches. `schema.d.ts` is identical when regenerated from `owner/jobs-fees-contract`. No contract changes are requested. S-3 changes labels only.

## Checks run

I ran this in a detached scratch worktree at `6179420`:
`bash scripts/check.sh frontend`

| Check | Result |
|---|---|
| npm ci | PASS |
| TypeScript build | PASS |
| ESLint | PASS |
| Vitest | PASS: 41 files, 662 tests |

The script ended with "All required checks passed." I also ran `bash scripts/gen_frontend_api.sh`, and it produced no diff in `frontend/src/api/schema.d.ts`. I did not run the e2e tests, as instructed. I removed the scratch worktree afterwards.

## Resolution (13 Dec 2026)

Fixed in 4df7a01 and 96300b5 on `feat/frontend-jobs-fees`:

| Finding | Outcome |
|---|---|
| S-1 | Panel no longer remounts on status change; "Update saved." stays and focus moves to the Update heading. Test added. |
| S-2 | A half-filled date-time shows an error and sends nothing. |
| S-3 | "Jobs with all documents ready" tile; "All documents ready" filter. |
| N-1 to N-7, N-9 | Fixed (closed-job wording, 1-year picker range, live default hint, required markers, remark kept after 409, notification and work-queue refresh, single follow-up number on Home, Reopen with optional time — owner decision). |
| N-8 | Left as a note. |

Also added an e2e step (remark + End service → Completed). Checks: frontend 667 tests; combined backend 2064, e2e passed; trial site migrated (6 jobs pending, fees 300 expense + 100 department, unchanged totals) and checked in Chromium.
