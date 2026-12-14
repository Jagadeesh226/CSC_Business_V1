# Review: Vehicles tab, frontend (2026-12-13)

- Branch reviewed: `feat/frontend-vehicles-tab` (a9be922), against `owner/vehicles-tab-contract`
- Diff: `git diff owner/vehicles-tab-contract...feat/frontend-vehicles-tab` (29 files, +860 / -1189)
- Checked against the real backend code: `feat/backend-vehicles-tab` (7d09664). I read `vehicle_intake.py`, `ocr_handler.py`, `document_service.py`, `schemas/vehicle*.py` and `tests/test_vehicle_status_screenshot.py`.
- Reviewer: review agent

Owner-approved, so not defects: the VAHAN lookup and challan UI are removed; RTO Vahan and RTO Sarthi panels (no KYC Zone); staff type the phone number; nothing is auto-applied; a mismatch means re-upload with no override; the starred owner name is never shown.

## Verdict

**Changes requested.** Against the real backend, the main feature does not work: after a status screenshot is read, the panel lists the values, but no tick boxes or Save button ever appear (B-1). The new tests pass only because their fixtures use shapes the backend never sends. The removal of the lookup, CAPTCHA and challan UI is clean, `national_permit` is handled, and the RTO panels are fine.

## Blocking

### B-1. A screenshot reading can never be saved: the form requires a document status the backend never sets
`frontend/src/components/VehicleIntakePanel.tsx:99`, `:120`, `:213`, `:244`

`canResolve` is true only when the document is `needs_review` or `verified`. `ScreenshotReview` gets `canSave={canResolve && ...}`. When `canSave` is false it shows no tick boxes (`:213`) and no Save button (`:244`).

What the backend actually does:
- `ocr_handler._read_status` sets the document to `uploaded` when it needs no check.
- A vehicle status screenshot type must have `needs_verification=false`. A type with `true` is refused with 422 (`test_the_screenshot_type_needs_no_check_but_is_read`).
- `test_dates_are_offered_and_applied_only_when_accepted` asserts that the document status is `"uploaded"` after OCR.
- `_resolve_screenshot` checks only for archived or rejected. It does not need `needs_review` or `verified`.

Failure: staff upload a screenshot and see "Tick the values that are right, then press Save selected." Then they see a read-only table with no tick boxes and no button. Nothing can ever be saved from a screenshot.

The tests hide this. The fixtures in `frontend/src/pages/VehiclesTab.test.tsx:80-118` use `needs_verification: true`, `status: 'needs_review'` and `document_status: 'needs_review'`, and the backend never produces any of these for this type.

Fix: for `kind === 'vehicle_status_screenshot'`, decide whether the person can save from `!doc.archived_at && doc.status !== 'rejected' && intake.status === 'needs_check'`, and ignore `needs_review`/`verified`. Change the fixtures to the real shapes (`needs_verification: false`, `status: 'uploaded'`). Add a test that would have failed: an `uploaded` screenshot document still shows the tick boxes and Save.

## Should fix

### S-1. A doubtful value, or a vehicle number that could not be read, can never be confirmed, so the reading is stuck
`VehicleIntakePanel.tsx:167-171`, `:191`, `:244`

`ScreenshotReview` always sends `values: {}`, and `accept_fields` only for `pending_changes`. Fields in `check_fields` have no input. How the backend behaves:
- A low-confidence, invalid or missing field goes into `check_fields` only. It is never in `clean` or `pending_changes` (`assess`). The backend accepts it only through `values` (`_confirmed`). For example, `test_unusable_requests_are_refused` confirms `values={"fitness_valid_until": "30-09-2027"}`.
- When the vehicle number is unsure or missing, `check_fields` holds `registration_number`, `vehicle` is null, and every confident value is a pending change with `current: null`. On Save, `_resolve_screenshot` raises 422 "Confirm the vehicle number on the screenshot first." (`test_an_unsure_vehicle_number_waits_for_the_person`). The frontend never shows a `registration_number` row (it is not in `EXPIRY_KEYS` or `DETAIL_KEYS`) and cannot send it.
- A doubtful field whose `read_value` is null (`reason: missing`) is filtered out entirely (`:191`).
- A reading that has `check_fields` but no `pending_changes` stays `needs_check`. The panel then shows the "Tick the values..." text with nothing to tick and no button (`:244`).

Failures:
1. OCR is unsure about the number. The "Now" column shows "-" for every row, which suggests the vehicle has nothing on file. Save then fails with a 422 the person cannot fix on this screen.
2. A doubtful date shows "Please check" but cannot be confirmed. It stays counted in "Vehicle readings to check" forever.

Fix:
- Give each `check_fields` entry an editable input, pre-filled with `read_value` (as `IntakeResolveForm` already does), and send it in `values`.
- Always show `registration_number` when it is in `check_fields`, and require it before Save.
- When no rows are actionable, use different status text.

If the owner instead wants doubtful values typed in the vehicle form, say so on screen and let the person close the reading. That second option needs an owner decision.

### S-2. A screenshot uploaded on vehicle A's page can update the customer's vehicle B without any warning
`VehicleIntakePanel.tsx:114` (vehicle link hidden for screenshots), `VehicleScreenshotPanel.tsx:48`

The upload sends no `job_id`. With no job, `_screenshot_vehicle` matches any of the customer's vehicles whose registration equals the screenshot's number. So vehicle B's screenshot uploaded from vehicle A's page is not a `mismatch`. It becomes a normal `needs_check` with `vehicle: {id: B}`, and the "Now" column shows B's values. The panel hides `shown.vehicle` for screenshots, and nothing compares it with the page's vehicle.

Failure: the staffer believes they updated A's insurance date. B's date was changed, and A still shows as expiring.

Fix: pass the page vehicle's id into `VehicleIntakePanel` or `ScreenshotReview`. When `intake.vehicle` is set and `intake.vehicle.id !== vehicle.id`, treat it like a mismatch ("This screenshot is for KA.., not this vehicle") and offer no Save. Alternatively, always show "Vehicle: <reg>" prominently. Add a test for this.

### S-3. A reading that is not saved is unreachable after leaving the page
`VehicleScreenshotPanel.tsx:29`, `:90`; `frontend/src/pages/DocumentReviewPage.tsx:287` (not in this diff)

The reading is shown only while `documentId` is in component state. `DocumentReviewPage` shows `VehicleIntakePanel` only when `!noCheck`, and screenshot types are always no-check, so the document page never shows it. The dashboard counts "Vehicle readings to check" (screenshots included) but has no link.

Failure: the person navigates away, reloads, or OCR takes longer than `pollConfig.maxMs`. The reading can then never be opened or saved, and it stays in the count forever.

Fix (smallest): on `DocumentReviewPage`, render `VehicleIntakePanel` for documents whose type has a `vehicle_role`, even when they are no-check. Also show recent unsaved screenshot readings on the vehicle page, or link to the document after upload.

### S-4. Test fixtures do not match the real backend shapes
`frontend/src/pages/VehiclesTab.test.tsx:80-118`

The fixtures differ from what the backend sends:
- `needs_verification: true` and `status: 'needs_review'` (see B-1).
- `hypothecated` proposed as `'true'`. The backend sends `"yes"`/`"no"` (`_clean`, `_current`, and the test asserts `("hypothecated", None, "yes")`).
- `tax_valid_until` appears in both `check_fields` and `pending_changes`. The backend never does this: a doubtful field is not in `clean`.

As written, the tests assert behaviour that cannot happen and miss behaviour that does. Fix the fixtures to the real shapes. Also add cases for:
- a doubtful field with no pending change
- an unsure `registration_number` with `vehicle: null`
- a 422 at resolve after the vehicle was renumbered (its `detail` shown in the alert)
- a 409 after a new version

## Nits

- **N-1** `VehicleIntakePanel.tsx:42-48`: `shownValue` maps `'true'`/`'false'` to Yes/No, but the backend sends `"yes"`/`"no"`. Hypothecated therefore shows lowercase "yes" or "no" in both columns. Map `yes`/`no` as well.
- **N-2** `VehicleFormDialog.tsx:189, 195, 198, 210`: `maxLength` is 100 for fuel type, emission norm and vehicle status, and 200 for registering authority. The backend allows 50 (`ShortText`) and 150 (`Authority`), so longer text is refused only by the server with a 422. Match the server limits.
- **N-3** `VehicleIntakePanel.tsx:155-157`: a 403 from resolve ("You cannot change this vehicle.") shows the generic forbidden text. Use `err.detail` as `VehicleScreenshotPanel.tsx:51` does.
- **N-4** `VehicleScreenshotPanel.tsx:117`: the whole reading, table included, is inside `aria-live="polite"`, and that region also contains `role="status"`/`role="alert"` elements. Screen readers may read the whole table, or announce twice, on each poll update. Keep only the short status line in the live region.
- **N-4b** `VehicleScreenshotPanel.tsx:118`: when polling stops after `pollConfig.maxMs` while OCR is still pending, "Reading the screenshot..." stays on screen with no hint or retry.
- **N-5** `VehicleScreenshotPanel.tsx:63, 76-81`: while the document types are loading, the button is disabled with no explanation. Also, an employee with no open job for this customer gets a 403 only after picking a file (`document_service.upload`). The detail is shown, which is acceptable, but a hint in advance would help.
- **N-6** The `lookup` expiry source label is kept (`lib/vehicles.ts:53`). This is correct, because history rows from before the change still have it.

## Items checked as asked

1. **Statuses.** After OCR, the screenshot document is `uploaded` (no check). Its intake is `needs_check`, `mismatch` or `no_changes`, and becomes `resolved` after a save. `pending_changes` holds keys with `current` (null when the vehicle is unknown or not visible) and `proposed` (clean values: ISO dates, `yes`/`no`). `check_fields` holds the raw `read_value` and is never also in `pending_changes`. This leads to B-1, S-1 and S-4.
2. **`hypothecated`.** Confirmed: the backend uses `"yes"`/`"no"` strings, and the frontend maps only `'true'`/`'false'`. That is N-1, and the fixture issue is in S-4. `VehicleFormDialog` correctly converts to a bool for `VehicleRead`/`VehicleUpdate`.
3. **Request shape and errors.**
   - Field keys match the `IntakeField` enum.
   - `accept_fields` is a list of pending keys, which is correct, and `document_version` is always sent.
   - The mismatch `message` from the server is shown prominently.
   - A 422 at resolve (renumbered vehicle) shows `error.message`, which carries the server's string detail. Good, but untested.
   - A 409 invalidates the document queries, and the key remounts on the new version.
   - Double submit is blocked by `isPending` and the disabled button.
4. **Access.**
   - `GET /document-types?active=true` needs only a signed-in user (`CurrentUser`), so employees can call it.
   - Uploading for the customer without a job needs an admin, or an employee assigned to one of the customer's open jobs. Otherwise the server returns 403, and its detail is shown.
   - Reading the intake needs document access. Strangers get 404.
   - Resolve needs the uploader or review rights, plus visibility of the vehicle.
   - The frontend relies on the server for all of these, which is correct.
- **Leftovers.** No lookup, CAPTCHA or challan code is left in `src/` or `e2e/`. `VEHICLE_LOOKUP_PROVIDER` was removed from `e2e/run.mjs`. Task types now match the contract enum (`document_ocr`, `report_export`, `document_read_ocr`).
- **`national_permit`.** It is in `EXPIRY_TYPES`, in its label, and in the screenshot keys. The expiry dashboard and expiry panel use `EXPIRY_TYPES`.
- **Caches after save.** Resolve invalidates `vehicle`, `vehicles`, `vehicle-expiries`, `reminders`, `work-queue`, `dashboard`, `customer` and the document. That is sufficient.
- **RTO panels.** Each panel has a heading (`aria-labelledby`), plus loading, error with retry, and empty (admin vs employee) states. The links go to `/jobs/new?service_id=`.
- **Rule 10.** Deleted tests cover only the removed lookup/CAPTCHA feature (9 in `VehicleDetail.test.tsx`, 2 in `Notifications.test.tsx`). No other tests were weakened.

## Checks run

In a scratch detached worktree at a9be922: `bash scripts/check.sh frontend`

| Check | Result |
|---|---|
| npm ci | PASS |
| TypeScript build | PASS |
| ESLint | PASS |
| Vitest | PASS, 42 files, 671 tests |

I did not run e2e, as instructed. I did not run the backend tests; I read the backend code and its tests to verify the shapes.

## Resolution (13 Dec 2026)

Fixed in 8a7e740 and 27e08fc on `feat/frontend-vehicles-tab`:

| Finding | Outcome |
|---|---|
| B-1 | A screenshot reading in `needs_check` can be saved whatever the document status (not archived or rejected). |
| S-1 | Doubtful fields are editable (date, Yes/No, text) and sent in `values`; an unsure vehicle number must be typed; doubtful-only readings have Save. |
| S-2 | The reading names its vehicle; a reading for another vehicle links there and cannot be saved here. |
| S-3 | Reading panel shown for no-check documents; "Vehicle readings" view of the review queue (`/documents?view=readings`, backed by the new API); the Home tile and the mismatch notification link to it. |
| S-4 | Fixtures match the backend shapes; tests for 422 after renumbering, 409, 403 and an unsure number. |
| Nits | Yes/No display, field lengths, 403 reason, smaller live region, "Check again" after a polling timeout. |

Also: a 409 from a re-match reloads and shows the offered values; "Add vehicle" on a "no vehicle yet" message opens the vehicle form with the number filled in. Frontend check: 689 tests.

Trial-site check (13 Dec 2026, combined build): a synthetic status screenshot was read correctly (all 16 values, owner name not shown) and saved (dates "From a document", reminders updated). Two gaps found there and fixed in 65c1878: an unsaved reading now shows on the vehicle page under "Earlier readings waiting for you", and rows in the Documents-to-review lists open on a click anywhere. Final checks: frontend 693 tests, backend 2067, e2e passed.
