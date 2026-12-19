# Review: fill customer and vehicle forms from any document (frontend)

- Branch reviewed: local `feat/frontend-any-document-fill` at `05da39a`
- Scope: the any-document commits `b1dca61`, `1399162`, `70d1357`, `05da39a` (first-parent of `feat/frontend-responsive...feat/frontend-any-document-fill`). The responsive merge (`ef3cc05`) is reviewed separately in `2026-12-14-responsive-frontend.md`.
- Checked against the real backend: local `feat/backend-any-document-fill` at `18f582a` (`document_read_service.py`, `vehicle_service.py`, `routes/vehicles.py`, `schemas/vehicle.py`, `schemas/catalogue.py`, `core/vehicle_numbers.py`, `tests/test_any_document_fill.py`).
- Reviewer: review agent, 19 Dec 2026

## Verdict

**Changes requested.** There are two blockers. `scripts/check.sh frontend` fails on a test added in `05da39a`. A second document silently replaces expiry dates the employee had corrected, and drops dates that only the first document gave.

The rest matches the owner decisions and the real backend:

- The customer form fills name, mobile, address, email, gender and date of birth from any document. Notes stay manual.
- The vehicle form fills from a vehicle document, expiry dates included. The phone is never filled.
- The vehicle page offers every vehicle role.
- Registration normalisation for the "differs" note matches the backend (`plainNumber`, which is alphanumeric and upper case, against `core/vehicle_numbers.normalize`).
- Expiry keys match `ExpiryType`.
- `422` field errors map to `expiries.<type>`.
- Polling stops on unmount and on a new upload (ticket).
- The `mobile` filter (`^\d{10}$`) matches what `ocr_fields.mobile_number` returns.

## Blockers

### B-1: a second document replaces corrected expiry dates and drops the first document's other dates

`frontend/src/components/VehicleFormDialog.tsx:170-180` (`setExpiries(dates)`).

Text fields follow the rule "a value the person typed is never overwritten" (`fromRead` / `kept`). The expiry box does not follow it: each finished read replaces the whole `expiries` object.

I verified this with a probe test in the scratch worktree; the probe was then deleted.

1. Upload an RC. It gives insurance 2027-12-19 and fitness 2035-01-09.
2. The employee corrects insurance to 2027-12-31.
3. The employee then uploads the insurance policy, which gives insurance 2026-01-01.
4. The employee presses Add vehicle.

The body sent was `expiries: {"insurance":"2026-01-01"}` with `document_read_id: 10`. The corrected date is gone. The RC's fitness date is gone too, while the RC's owner, chassis and engine values stay in the form. The backend records `2026-01-01` as `source='document'`, because it equals the read value. The vehicle loses its fitness reminder, and nothing on screen says so.

**Fix:** merge the dates instead of replacing them. Track which expiry types still hold the read value, the same way `fromRead` does for text fields. Replace only those types, keep the edited ones (and list them in "Left as you typed it"), and keep types the new document does not give. Add a test with two uploads in which one expiry was edited.

### B-2: `bash scripts/check.sh frontend` fails

`frontend/src/pages/VehiclesTab.test.tsx:433-445` ("shows the warning handed over by the add-vehicle form") fails every time; 3 of 3 runs failed.

The test renders `/vehicles` first. `GET /api/v1/vehicles` is not stubbed, so the list's "Can't reach the server" alert is the first `findByRole('alert')` match:

```
Expected: "The document says KA01AB1235; you typed KA01AB1234."
Received: "Can't reach the server. Check your connection.Try again"
```

This is a test bug, not a product bug: the page does render the warning. Rule 7 still means the branch cannot be reported as done.

**Fix:** stub `GET /api/v1/vehicles`, or start from a route that does not fetch. Then assert on the warning text with `findByText`, or pick the alert by name. Do not delete the test or make it weaker (rule 10).

## Should fix

### S-1: after "Do not keep the document" or a failed second read, the dates and "Please check" notes of the old document stay and are saved

`frontend/src/components/VehicleFormDialog.tsx:278-290`. `onStart` and `onDiscard` clear `readId` and `kept`, but not `expiries` and `showExpiries`. `onStart` does not clear `checks` either. I verified both cases with probes:

- **Discard:** the "Expiry dates" box is still shown with the hint "Read from the document". The body still carries `expiries: {insurance, fitness}` and no `document_read_id`, so the backend records the dates as `manual`. A typical case is an RC of the wrong vehicle that is discarded. Its dates are then saved as staff-typed on this vehicle.
- **Second upload fails:** the three "Please check: ... read from the document" notes of document 1 are still shown, and document 1's dates are sent without any document.

Text values staying in the form is consistent with the customer form, and the employee can see them. The expiry box and its wording, however, claim a document that is no longer attached.

**Fix:** on discard, either clear the expiries or keep them and change the hint to "typed dates (the document is not kept)". On `onStart`, clear `checks` and `readNumber` together with `readId`. Add tests for both paths.

### S-2: 404, 409 and 422 on `POST /vehicles` with a read leave the employee stuck with a raw server sentence

`VehicleFormDialog.tsx:244-255`. With `readId` set, every 404 and 409 goes to `formError` as `errorText(err)`. The real backend messages are:

- `Document read not found.` (404: expired after 24 h, or not yours)
- `This document read was already used for a customer.` (409, even for a vehicle)

Neither tells the employee what to do. The customer form has a dedicated path for these cases ("Save without the document" and "already saved, find it"). The vehicle form has none: the only way out is to find "Do not keep the document" in the fill box.

A 409 for a registration number that already exists is also no longer shown on the Registration field once a read is attached.

The test fixtures (`VehicleFillFromDocument.test.tsx:170-174`) use invented, friendly `detail` strings that the backend never sends, so this gap does not show up in tests.

**Fix:** handle 404 and 409 when `readId !== null`, like `CustomerForm`:

- 404: "The uploaded document expired. Save without it, or upload it again", with a button that clears `readId` and resends.
- 409: "This document was already used. The vehicle may already be saved", with a link to search for it.

Use the backend's real `detail` strings in the fixtures. Separately, ask the backend owner to make the 409 wording say "vehicle" for vehicle reads (`document_read_service.ALREADY_USED`).

### S-3: the catalogue dialog checks the `registration_number` rule only for registration certificates

`frontend/src/components/CatalogueDialogs.tsx:570`. The backend (`schemas/catalogue.check_vehicle_role`) requires a `registration_number` OCR field for any vehicle role. This branch adds five roles to the select, so an admin can pick "Insurance policy" without that field. The error then comes from a model-level 422 (`loc: ['body']`) instead of the inline message on the Vehicle role field.

**Fix:** check `vehicleRole !== ''`, with the message "A document type with a vehicle role needs a field with the key registration_number." Extend the existing Services test.

## Nits

- **N-1** `frontend/src/pages/NewJobPage.tsx:87-90, 234-238`: `vehicleWarning` is not cleared when the customer or service changes, or when another vehicle is chosen. The warning about vehicle X stays above a different customer's vehicle list. Clear it in `chooseCustomer`, in `chooseService` and in the vehicle `onChange`.
- **N-2** `frontend/src/pages/VehicleDetailPage.tsx:39,129`: the warning comes from `location.state`, which persists across a reload and Back. It is also still shown after the employee edits the vehicle. Clear it with `navigate(location.pathname, { replace: true, state: null })` after it is shown, or once the vehicle is edited.
- **N-3** `frontend/src/components/VehicleIntakePanel.tsx:102-114`: `AddMissingVehicle` now shows the vehicle fill box inside a document's own panel. An employee can upload the same document again, which files a second copy, and this `onSaved` drops `documentNumberWarning`. Either pass a prop to hide the fill box there, or show the warning.
- **N-4** `VehicleFormDialog.tsx:303-307`: the inline "The document says X" note is not linked to the Registration number input (`aria-describedby`) and is not in a live region. A screen-reader user who types a different number does not hear it. The same applies to the expiry "Please check" notes at `:396-400`. Pass the note id to `Field` as a description.
- **N-5** `FillFromDocument.tsx:35-36`: in vehicle mode, "N values need checking" counts every low-confidence vehicle value. That includes values left as typed and partial expiry dates the form ignores (`isRealDate` fails), so the count can be higher than the number of notes shown. Count from what `applyRead` applied instead (return it, or let the parent count).
- **N-6** `VehicleFormDialog.tsx:146-185`: a field filled by document 1 that document 2 does not give keeps document 1's value. Its low-confidence flag is dropped because `checks` is replaced. A doubtful value then shows no "Please check".
- **N-7** `TakePhotoButton` → `FillFromDocument.chosen`: if the dialog closes while "Preparing photo..." is shown, `start()` runs after unmount. It uploads a read and polls for up to 60 s with nothing left to stop it. Guard `chosen` with a mounted ref, or have `useDocumentRead.start` bail out after unmount.
- **N-8** Fixtures: a vehicle read's `fields` from the real backend is `ReadFields()` with all six keys null, `mobile` and `email` included. `vehicle_fields` lists all 17 keys. `NO_PERSON` and the vehicle fixtures leave keys out. The code handles both shapes, but the fixtures should match `DocumentReadResult` as the backend dumps it.

## Checked and fine

- **Customer form** (`CustomerForm.tsx:125-143`): a value is written only when the target field is empty. `mobile` goes to `phone`, and the note compares the last 10 digits. Notes are never filled. A new upload clears `documentReadId` and the notes (`onStart`), and discard sends `document_read_id: null`. The 404 and 409 card-problem paths are unchanged and keep the new wording.
- **Upload request**: vehicle mode sends `document_type=vehicle`. Person mode sends no type, so the backend default `auto` applies. The result uses `read.document_type`, which is the detected kind, as the backend returns `detected_type or document_type`.
- **Labels**: there is a label for every `DocumentReadType` (13), every `IntakeKind` and every `VehicleRole` (7). The queue, the vehicle page, the catalogue select and the Services table use the shared label maps.
- **Vehicle page upload**: the document type is chosen by `vehicle_role` only (`typeForKind`), which matches the backend. Screenshots stay PNG or JPEG; the other roles accept PDF, PNG or JPEG through `ACCEPT`/`validateUpload`. The camera button accepts JPEG or PNG and shrinks the photo, and the picker beside it still takes PDFs.
- **Dates**: they pass as ISO `YYYY-MM-DD` strings with no `Date` round trip, and `isRealDate` uses UTC, so there is no timezone shift. A cleared expiry input is filtered out (`expiries[t] ?`), and only `ExpiryType` keys are sent.
- **Idempotent replay**: a resend with the same read and number gets the vehicle back as 201 (`lock_for_vehicle`). The form treats it as success, and `document_registration_number` is still carried, so the warning appears.
- **Permissions**: `assigned_to` is sent for admins only, and an employee sees "You will be responsible". The backend is authoritative for read ownership (404).
- **Tests and rule 10**: the `CustomersPhase2` changes are wording renames. The removed card-type radio test is replaced by an assertion that no radio exists and that no `document_type` is sent. The camera assertion changed with the shared `TakePhotoButton`, and PDF through the picker is still asserted. No test was weakened. New tests cover the vehicle fill, readings labels, role labels and vehicle-page uploads.
- **Phone layout**: `.fill-box` and `.apply-box` are block fieldsets with token padding. `.take-photo` is shown only on touch screens (`responsive.css:57-59`).

## Checks run

Run in a detached scratch worktree at `05da39a` (`/private/tmp/claude-501/s/557903006055/scratchpad/review-fe-any`, removed afterwards). No e2e was run.

| Check | Result |
|---|---|
| `bash scripts/check.sh frontend`: npm ci | PASS |
| TypeScript build | PASS |
| ESLint | PASS |
| Vitest | **FAIL**: 1 failed, 782 passed (783); 53 of 54 files passed |
| Failing test rerun alone, 3 times | Failed 3 of 3 (deterministic) |
| Probe tests for B-1 and S-1 (temporary, deleted) | Confirmed the request bodies quoted above |

## Resolution (19 Dec 2026)

Fixed in 37331ec on `feat/frontend-any-document-fill`: B-1 (expiry dates merge like text fields), B-2 (test stubs the vehicle list and asserts the warning), S-1 (removing the document clears its notes and labels), S-2 (friendly next step with "Save without the document"; fixtures use the backend's real messages), S-3 (choosing a vehicle role adds its required fields; check covers all roles), N-1 – N-8. Frontend check: 798 tests, green twice.
