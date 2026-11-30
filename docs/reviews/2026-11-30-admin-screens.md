# Review: reveal auto-hide and Phase 6.6 admin screens (frontend)

- Branch: `feat/frontend-admin-screens` at `86cf162` (2 commits over `origin/main`, frontend only, 22 files)
  - `85934ed` Hide revealed sensitive numbers automatically when the browser tab is hidden
  - `86cf162` Add admin screens: users, services and documents, audit log, background work
- Scope: `git diff origin/main..HEAD`. Covers `useReveal` / `useUrlFilters` / `useVisiblePolling` (`lib/hooks.ts`), `OcrReviewForm`, `lib/admin.ts`, `UsersPage` + `UserDialogs`, `ServicesPage` + `ServiceDetailPage` + `CatalogueDialogs`, `AuditLogPage` + `JsonDetails`, `BackgroundPage`, `ConfirmDialog`, routes (Placeholder removed), and the tests
- Checked against: the owner-approved rules in the brief (owner decision 2026-11-30 on auto-hide; Phase 6.6 rules) and the backend: `routes/users.py` + `services/user_service.py` + `schemas/user.py`; `routes/catalogue.py` + `services/catalogue_service.py` + `schemas/catalogue.py`; `routes/tasks.py` + `services/task_service.py` + `schemas/task.py`; `GET /audit-logs` in `routes/dashboard.py` + `dashboard_service.audit_log`; worker task results (`workers/*_handler.py`)

## Verdict

**Approve after one should-fix (S1). There are no blockers. There are also 3 more should-fix items, several minor items and 2 owner decisions.**

What is right:
- **Auto-hide.** All three reveal paths use `useReveal`: the vehicle page, the vehicle intake panel and the OCR review form. No other reveal path exists (I grepped every `reveal` in `src`).
  - When the tab is hidden, the hook bumps the request ticket, so an answer still in flight is dropped. I proved this with a probe (P3).
  - The listener is removed on unmount, so StrictMode's mount/unmount/mount leaves exactly one listener.
  - Coming back does not re-show anything. Reveal asks the server again, and the tests check two reveal calls.
  - The intake resolve form is keyed on `values_masked`, so its form state goes too.
- **Users.**
  - Only the roles admin and employee are offered.
  - An admin cannot deactivate or demote themselves in the UI. The backend also refuses both, and the last-admin rule is enforced there, with its message shown.
  - The deactivate dialog warns that the person is signed out and removed from open jobs.
  - The edit PATCH sends only changed fields.
  - The temporary password is typed by the admin, cleared from the inputs before the request is sent (including on error), never shown in notices, and uses `type="password" autocomplete="new-password"`.
  - Client validation matches the backend: 10 to 128 characters, name up to 150, email up to 254.
- **Catalogue.**
  - Nothing is deleted. Deactivate and activate use `is_active` PATCHes behind a confirmation.
  - A fixed fee requires a default fee; `parseFee` matches `max_digits=12, decimal_places=2`.
  - Codes are create-only and match the backend pattern; the backend upper-cases them.
  - The OCR key pattern, the 30-field limit, unique keys and the `registration_number` rule for a registration-certificate type all mirror `schemas/catalogue.py`.
  - The requirement dialog offers only active types that are not already listed, including inactive listed ones, so the 409 "already lists" case cannot be hit from the UI.
- **Audit log.**
  - Every URL value is validated before it is sent: ids up to 2^31-1, lower-case codes, real ISO dates.
  - Ranges that run backwards or are longer than 366 days are refused before any request, matching `MAX_AUDIT_RANGE_DAYS`.
  - Details are rendered as text only (no `dangerouslySetInnerHTML`; there is a test with `<img onerror>`).
  - Nothing can ask for unmasked values.
- **Background.**
  - Retry is offered only for `failed` tasks that are not `document_ocr`. That matches `task_service.retry_task`. OCR tasks link to the document instead.
  - Polling runs only while the tab is visible, stops on unmount and does not stack. `refetchOnWindowFocus` is off globally, so there is no double fetch on return.
  - Task payloads and results hold only ids and counts (checked in the handlers).
- **Access.** All five routes sit under `RequireAdmin`. The tests check that an employee causes no admin API calls. The backend uses `AdminUser` on every one of these routes.
- **Placeholder removal.** Nothing references `Placeholder` any more. Every nav entry in `nav.ts` has a real route, and the build passes.

## Findings

### S1 (should-fix, owner rule): temporary passwords stay in TanStack mutation state after submit

- `frontend/src/components/UserDialogs.tsx:71-72, 106-112` (add user) and `:170-172, 181-184` (reset password)
- **Cause:** The password is passed as the mutation **variable**: `save.mutate(typed)` and `reset.mutate(typed)`. TanStack Query keeps `variables` in the mutation's state after success or error. The `Mutation` stays in the `MutationCache` for the default `gcTime` (5 minutes) after the dialog unmounts.
  - Clearing the input fields does not remove this copy.
  - It is visible in React DevTools (the `useMutation` hook state) while the dialog is open, and in `queryClient.getMutationCache()` afterwards.
- This breaks the owner rule "passwords never kept in state after submit". DevTools state is acceptable only while typing.
- **Verified:** a temporary probe test added a user, then reset a password. After the success notice, with the dialog closed, I read `client.getMutationCache().getAll().map(m => m.state.variables)`.
  - It contained `Temp-pass-123` (P1) and `Reset-pass-456` (P2). Both assertions passed.
  - I then deleted the probe.
- **Suggested fix:**
  1. Do not pass the password as a variable. Put it in a `useRef`, call `mutate()` with no variable, and have `mutationFn` read the ref and clear it at once (`const p = pw.current; pw.current = ''`).
  2. Set `gcTime: 0` on both mutations, and call `save.reset()` / `reset.reset()` in `onSettled`.
  3. Add a regression test that asserts no mutation in the cache contains the typed password after success and after error.

### S2 (should-fix, test gap): the in-flight and listener-cleanup parts of auto-hide are untested

- `frontend/src/lib/hooks.ts:94` (ticket bump) and `:99` (removeEventListener)
- **Mutation results, each run against the full suite, 397 tests:**
  - With the `ticket.current += 1` line in the visibility handler removed, all 397 still pass. That line is what stops a slow reveal answer from appearing after the tab was hidden.
  - With the cleanup changed to `return () => {}`, so listeners leak and fire on unmounted components, all 397 still pass.
- The behaviour itself is correct today: probe P3 passed. A probe that holds the reveal response, hides the tab, then releases the response shows no numbers.
- **Suggested fix:** add P3 as a permanent test in `VehicleDetail.test.tsx`. Add a test that unmounts the page, dispatches `visibilitychange`, and checks that no React warning or state update follows. A spy on `document.removeEventListener` is enough.

### S3 (should-fix): auto-hide also wipes sensitive values the employee typed by hand when nothing was revealed

- `frontend/src/lib/hooks.ts:96` calls `onAutoHide` on every hide, even when `data === null`
- `frontend/src/components/OcrReviewForm.tsx:68-75`: `dropSensitiveEdits` deletes every sensitive edit
- **Failure scenario:**
  1. OCR failed, or missed the Aadhaar field. The value is `null`, so `masked=false` and the field is editable without revealing.
  2. The employee types the 12-digit number from the paper.
  3. They switch tabs for a moment, for example to check WhatsApp.
  4. When they come back, the field is empty. Nothing tells them why. The "unsaved changes" warning also stops counting it.
- **Verified:** probe P4 typed `123412349012` into a sensitive field of a failed OCR. After `hidden` → `visible`, the input value was `''`.
- **Mutation:** with `dropSensitiveEdits` no longer passed to `useReveal` (M15), all 397 tests still pass. So the intended part (dropping edits made next to a **revealed** value) is not tested either.
- **Suggested fix:**
  - Call `onAutoHide` only when something was revealed (or pending), for example by checking a ref that mirrors `state.data !== null || state.pending`.
  - Or drop only edits made while revealed.
  - Add a test for each case.
  - If the owner wants all typed sensitive values cleared on hide (see O1), show a notice saying so.

### S4 (should-fix, small): weak tests for two password and PATCH properties

- `frontend/src/pages/Users.test.tsx:185-198`: with the `setPassword('')` / `setRepeat('')` lines removed from `ResetPasswordDialog` (M7), all tests pass, because success closes the dialog. Add the same 422/500 error-path check that the add-user test has (`Users.test.tsx:97-111`).
- `frontend/src/pages/Users.test.tsx:131-140`: "edits only the changed fields" changes the role, so a mutation that **always** sends `role` (M8) still passes. Add a case that changes only the name and expects `{ name }`.
  - Sending an unchanged role is harmless with today's backend: `update_user` only checks when the role differs.
  - But the test does not protect the "no accidental role change" property it is named for.

### Minor

- **M-1:** `frontend/src/pages/UsersPage.tsx:168-170`. An admin can reset their **own** password from the list. That signs the admin out (`reset_password` revokes their sessions). The dialog says "They are signed out", not "You will be signed out". Hide the button for `self` (they have Change password), or change the wording.
- **M-2:** `frontend/src/pages/ServiceDetailPage.tsx:51` and `ServicesPage.tsx:81`. `onError` writes the error into the page `notice` (`role="status"`).
  - On the service page this also happens while the Deactivate `ConfirmDialog` is open. The dialog already shows the error. The focus effect then tries to focus the notice behind the inert shell, so the focus attempt silently fails.
  - After the dialog is closed, a stale error stays as a "status" message.
  - Show inline activate errors as `role="alert"`, and don't set the notice from the dialog's mutation.
- **M-3:** `frontend/src/pages/ServiceDetailPage.tsx:60`. A service id that does not exist (404) shows "Service not found." with a Retry button instead of `NotFoundPage`. The vehicle page has a pattern to copy.
- **M-4:** `frontend/src/pages/UsersPage.tsx:30`. `page` is not bounded or rounded: `?page=2.5` or `?page=99999999` reaches the backend and returns a 422 error. `AuditLogPage:79` and `BackgroundPage:23` bound it to 1,000,000 but don't round. This is the same pattern as the older list pages. Use `positiveId`-style integer parsing.
- **M-5:** `frontend/src/components/CatalogueDialogs.tsx:102`. On create, a category 409 is always shown at **Name**, even when the server says "A category with this code already exists." Map by message, or show it at Code when creating.
- **M-6:** `frontend/src/components/UserDialogs.tsx:166-199`. After a failed reset there is no "the password was cleared, type it again" hint like the one the add dialog has (`:151`). The fields are empty with no explanation.
- **M-7:** Double submit. The dialogs guard on `isPending`. Two submits in the same task could still both fire before React Query's `isPending` notification renders. Duplicates are blocked server-side for categories, services and document types (unique code/name: 409) and for requirements (409 "already lists"). A double add-user would hit the email 409, and the cleared password field makes the second submit fail validation. So there is no real duplicate risk. Noted only.

### Owner decisions

- **O1:** Should auto-hide also clear sensitive values that were **typed**, not revealed?
  - This covers the OCR form (S3) and new chassis/engine numbers typed into the vehicle edit dialog (`VehicleFormDialog`), which today survive a tab switch.
  - The 2026-11-30 decision covers revealed values. The two places behave inconsistently today.
- **O2:** Deactivating a category leaves its active services active (`catalogue_service.update_category` does not cascade). After that, **any** edit to one of those services fails with "A service cannot be active in an inactive category" (`update_service`), because the edit dialog leaves `is_active` unchanged.
  - The confirm text (`ServicesPage.tsx:340`) says only that services "cannot be reactivated". It does not say they stay offered and become uneditable.
  - Decide whether deactivating a category should deactivate its services in the backend, or whether the UI should warn and list them.
  - This needs a backend change or copy change, so it is owner and backend scope.

## Other notes

- An untracked file `docs/reviews/2026-11-29-vehicles-notifications-exports 2.md` (byte-identical to the real report, dated 29 Nov 22:14) is in the worktree. It is not from this branch and not from this review. It looks like a Finder or iCloud duplicate. I left it alone; the owner may want to delete it.

## What I checked and ran

All commands were run from `frontend/` unless noted. The exit codes are real.

| Command | Result |
|---|---|
| `npm test` | 26 files, **397 passed**, exit 0 |
| `bash scripts/check.sh frontend` (repo root) | "All required checks passed.", exit 0 |
| `npx tsc -b --noEmit` (after removing the probe) | exit 0 |
| `npm run lint` | exit 0 |
| `npm run build` | exit 0 |

**Temporary probe file** `src/pages/zzprobe.test.tsx` (deleted afterwards; 4 passed):

| Probe | What it showed |
|---|---|
| P1 | The add-user password is in the mutation cache after success (S1) |
| P2 | The reset password is in the mutation cache after success (S1) |
| P3 | An in-flight reveal answered after hide is not shown (correct behaviour) |
| P4 | A hand-typed sensitive OCR value is wiped by a tab switch (S3) |

**Mutation checks.** Each check edited the file in place, ran the full suite (with the probe file excluded), then restored the file from an in-memory copy, and the restore was confirmed byte-identical:

| # | Mutation | Result |
|---|---|---|
| M1 | No ticket bump on hide | **397 pass** (S2) |
| M2 | `onAutoHide` never called | **397 pass** (S3) |
| M3 | Visibility listener never removed | **397 pass** (S2) |
| M4 | No visibility listener | 3 fail (vehicle, intake, OCR auto-hide tests) |
| M5 | Polling not stopped when hidden | 1 fail |
| M6 | Add-user password not cleared | 1 fail |
| M7 | Reset password not cleared | **397 pass** (S4) |
| M8 | PATCH always sends role | **397 pass** (S4) |
| M9 | Deactivate button shown for self | 1 fail |
| M10 | Role select enabled for self | 1 fail |
| M11 | Retry offered for `document_ocr` | 1 fail |
| M12 | Fixed-fee check removed | 1 fail |
| M13 | Already-listed types offered | 1 fail |
| M14 | Date-range guard removed | 2 fail |
| M15 | OCR `dropSensitiveEdits` not passed | **397 pass** (S3) |
| M16 | Vehicle reveal id guard removed | 397 pass (the remount key from the 6.5 fix already covers it) |

`git status --porcelain` after the checks shows only `.claude/`, this report, and the pre-existing duplicate file noted above.
