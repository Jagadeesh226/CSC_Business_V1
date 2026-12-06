# Review: preview version address, add a service from New job, rejected-notice fix (Phase 6.8 trial fixes)

- Date: 2026-12-05
- Branch: `feat/frontend-preview-version`, commits `7768063` and `5b5e77f` (`git diff origin/main...HEAD`, frontend only)
- Contract: `docs/contracts/openapi.json` (no change needed; every call used is already in it)
- Reviewer: review agent (read-only; no files in the branch changed)

## Verdict

**Changes requested: one blocker (B1).** The owner's main rule for this feature is that a partial failure must never create a duplicate service. That only holds while the form stays open. Cancel, or a lost response, can still produce a second service with the same name. The happy path is right and matches the spec: no search box, grouped dropdown, admin-only button, the listed fields, ticked documents saved as required, the new service selected, and steps 2 and 3 unchanged. The DocumentPreview change and the review-page notice fix are correct.

## Findings

### B1 (blocker): a service saved during a partial failure can still be created a second time

`frontend/src/components/AddServiceForm.tsx:59-60, 136-141, 72-97`, `frontend/src/components/ServicePicker.tsx:25-29, 100-103`

The guard against duplicates is `createdService`, which is local state in the form. Two paths get around it.

1. **Cancel after a partial failure.** Requirements fail and the "service was saved but some documents were not added" alert appears. The admin presses Cancel, and the form unmounts, taking `createdService` with it. `['services']` is invalidated only on full success (line 140). `['services','active']` has `staleTime: 5 min`, so the new service is missing from the Service dropdown. The admin concludes it was not saved, presses "Add a new service" and types the same name again. The backend has no name-uniqueness rule (`catalogue_service.create_service` checks only `code_taken`). So the first POST gets 409 "A service with this code already exists.", the loop retries with `CODE_2`, and a **second service with the same name is created silently**. Both then appear in the dropdown.
2. **Lost response on the first POST /services.** The server commits but the client sees a network error or timeout (`status 0`). `createdService` stays null and the admin presses Save again. Attempt 1 now gets the code-clash 409, which is really proof that the first try worked. The suffix loop turns that into `CODE_2`, a duplicate. On a trial LAN or Wi-Fi this is not far-fetched.

Suggested fix (all frontend, no contract change):
- Invalidate `['services']` (and `['service', id]`) as soon as POST /services succeeds, not only at the end. A saved service is then always visible in the dropdown.
- When Cancel is pressed after the service exists, do not drop it silently. Either select the saved service and close the form, or show a status message such as "Service X was saved with N of M documents; finish it in Services". `onCancel` could take the created service so the picker can do either.
- Before suffixing on a code 409, look for an existing service with the same code, name and category. `GET /api/v1/services` with no `active` filter is fine for an admin. If one exists, treat it as this service and carry on with its requirements instead of creating `CODE_2`. Do the same check before the first POST if you want it to be robust to Cancel and reopen as well.
- Add tests: (a) partial failure, Cancel, reopen, same name: no second POST creates a service, and the first service appears in the dropdown; (b) first POST rejects with a network error and the retry gets a code 409 for the same name: no `_2` service is created.

### S1 (should-fix): changing the ticks between a partial failure and the retry gives a wrong result and a wrong message

`frontend/src/components/AddServiceForm.tsx:115-141, 189-204`

The documents fieldset is deliberately left enabled after the service exists. On retry, only types that are ticked and missing get added. Problems:
- **Unticking a document that was already added does not remove it.** It stays required on the service, but the success message counts `wanted.length` (line 141). The admin unticks Aadhaar, which was added, and Photo, which failed, then retries. The message says "added with 0 documents", yet the service requires Aadhaar. The admin believes otherwise until a job's checklist asks for it.
- `sort_order` is `(index in the new wanted list + 1) * 10`. If the admin ticks a box higher up the list on retry, the new requirement can get the same sort_order as one already saved (e.g. both 10), so order on the checklist is undefined.

Suggested fix: after the service exists, show the documents already added as ticked and disabled ("already added"), so they cannot be unticked. Report the number of requirements the service actually has, from the `existing` list plus those just added. Give new requirements sort orders above the highest one already saved. (The alternative, deactivating unticked requirements with PATCH `is_active:false`, is more work and also needs an audit trail. Locking the boxes is simpler.)

### S2 (should-fix): the code generator runs out for names in Indian scripts and then shows an error the admin cannot fix

`frontend/src/components/AddServiceForm.tsx:9, 12-26, 93`

`serviceCodeFromName` keeps only `A-Z0-9`. Checked with node:
- `"ఆధార్ అప్‌డేట్"`, `"आधार अपडेट"`, `"!!!"` and `"x"` all become `SERVICE`.
- `"PAN कार्ड"` becomes `PAN`.

The first such service gets `SERVICE`, then `SERVICE_2` to `SERVICE_5`. The **sixth** Telugu or Hindi name throws the last 409, "A service with this code already exists." The form has no code field, so the admin has no way to fix it and is stuck. The same thing happens after 5 English names that reduce to the same code (e.g. "Aadhaar update", "Aadhaar Update!", "Aadhaar-update").

Suggested fix:
- When the code from the name is a fallback (no Latin letters or digits), add a short unique part, e.g. `SVC_` plus base-36 of `Date.now()`, or a few random characters. Or raise `MAX_CODE_TRIES` and, once tries are exhausted, add a random part.
- Never show the raw code-clash message. Map it to "Could not make a unique code for this name. Try a slightly different name, or add it from Services."
- Add a unit test for a Devanagari or Telugu name and for an all-punctuation name.

### S3 (should-fix): focus is lost after Save

`frontend/src/components/ServicePicker.tsx:104-108`

On success `setAdding(false)` unmounts the form while focus is still on the "Save service" button, so focus falls to `<body>`. A keyboard or screen-reader user then has to tab from the top of the page. Cancel already returns focus to the button (line 102), so Save should do the same. Frontend rule 8 asks for keyboard navigation and visible focus. Suggested fix: after save, focus the Service `<select>` (it now shows the new service), or the "Add a new service" button, using the same `setTimeout(..., 0)` pattern. Add a test asserting `document.activeElement` after save.

### S4 (should-fix): the "name already taken" branch never runs against the real backend, and its test is built on a message that does not exist

`frontend/src/components/AddServiceForm.tsx:88-92`, `frontend/src/pages/NewJobAddService.test.tsx:198-209`

The backend's only 409 on POST /services is "A service with this code already exists." (`catalogue_service.py:173,177,180`). Services have no name-uniqueness rule. So `/code/i` always matches, and the `setNameTaken` branch is dead code. The test that covers it mocks `"A service with this name already exists."`, which the server never sends. That gives false confidence that duplicate names are blocked, and they are not (see B1). The heuristic is also fragile. Any future 409 wording without the word "code", or a proxy 409 that falls back to `GENERIC_MESSAGE`, is shown as a "name" error against the name field.

Suggested fix: decide with the owner whether duplicate service names should be blocked. If yes, that needs a backend change and a contract note, so it is a request to the backend agent, not a frontend edit. If no, remove the dead branch or make it a plain `serverError`, and replace the test with one that reflects the real 409 wording. Either way, the B1 "same name exists" check covers the real risk on the client.

### N1 (note): `requires_vehicle` is always false and `sort_order` always 0

`frontend/src/components/AddServiceForm.tsx:83-84`

This matches the approved field list, but the owner should know the consequences.
- A vehicle service added here (e.g. RC transfer, insurance renewal) will **not** show the vehicle picker in step 3, so the job carries no vehicle until an admin edits the service in Services. Consider an optional "Needs a vehicle" checkbox, or at least a hint.
- `sort_order: 0` puts the new service first in its category group whenever admins have given the others sort orders above 0. That is harmless, but may surprise people.

### N2 (note): Save is enabled when document types failed to load

`frontend/src/components/AddServiceForm.tsx:192, 216`

If the document-types query errors, the `ErrorNotice` shows but Save stays enabled. The admin can then save a service with no documents without meaning to. Likewise, if categories fail, the Category field is not rendered but its "Choose a category." error has nowhere to show. Consider disabling Save while either query is in error.

### N3 (note): the open add-service form is not counted as unsaved work

`frontend/src/pages/NewJobPage.tsx:118-124`

`beforeDirty` does not know about a half-filled AddServiceForm. If nothing else on the page is filled in, navigating away loses it without a warning. This is minor; a callback like `onFeeDirty` would cover it.

### N4 (note): the "Service X added" status stays on screen

`frontend/src/components/ServicePicker.tsx:111-113`

The message stays after the admin picks a different service. It is cleared only when the form is reopened. Consider clearing it in the select's `onChange`.

### N5 (note): onChanged also fires on Archive

`frontend/src/pages/DocumentReviewPage.tsx:257`

`DocumentActions.finish` calls `onChanged` for archive as well as replace. Archiving after verify or reject therefore also clears the outcome notice. This is acceptable, because DocumentActions shows its own "Document archived." status. The fix does not hide any other message: the verify, reject and OCR-verify outcomes are all set after a later action, and the 409 reload messages come from the mutations, not from `outcome`.

## What I verified

- **Contract.** POST `/api/v1/services` accepts `default_service_fee` as a number or string. `parseFee` returns a string matching `^\d{1,10}(\.\d{1,2})?$`, within backend `Money` (max_digits 12, 2 dp). `fee_type: 'variable'` correctly leaves out the fee, and `fixed` without a fee would be 422, which the form prevents. RequirementCreate fields and the GET requirements `active` parameter match. The generated code always satisfies the backend `^[A-Z0-9_-]{2,50}$` after its upper-casing, including suffix truncation at 50.
- **Authorization.** POST services and requirements use `AdminUser` in `backend/app/api/v1/routes/catalogue.py`. The button and form are rendered only when `useMe().data?.role === 'admin'`, and the employee test passes.
- **Backend behaviour.**
  - An inactive category gives 422 (a BusinessRuleError), not 409. The form lists only active categories.
  - Inactive document types give 422 on requirement add. The form lists only active ones.
  - A duplicate requirement gives 409 "This service already lists this document type.". The retry avoids it by reading existing requirements first, so a requirement POST that succeeded but lost its response is handled correctly.
- **Query keys.** `['services']` invalidation covers `['services','active']` (picker) and `['services','admin']` (Services page), the same prefix ServicesPage uses. Categories and document types share keys with ServicePicker and ServicesPage conventions. The new service's `['service', id, 'requirements']` is fetched fresh on selection. The POST response (`ServiceRead`, including `category`) is the same shape the picker's list uses.
- **Not a nested form.** The add form is not inside the step-3 `<form>` (`NewJobPage.tsx:144` versus `:158`), so a submit does not bubble into job creation.
- **Double submit.** It is guarded by the `busy` ref plus `saving`. Cancel is disabled while saving. Name, category and fee are locked once the service exists, so the retry cannot send different service fields.
- **DocumentPreview.**
  - `?version=N` is now always sent for the img src, the PDF `getBlob` and the download link.
  - Backend `read_file` treats `version or current_version` the same, so the current version behaves as before and is still audited per version.
  - The only caller is `DocumentReviewPage.tsx:215`, keyed by `${id}-${current_version}`, so a replace remounts it on the new version.
  - The older-version notice still depends on `version !== doc.current_version`, which is unchanged.
  - `DocumentActions` (its own Download button) still uses no version for current-version downloads. That is fine, because downloads are not image-cached.
- **Tests.** `npx vitest run src/pages/NewJobAddService.test.tsx src/pages/Documents.test.tsx src/pages/NewJob*`: 3 files, 99 tests, all passed.
- **Type check and lint.** `npx tsc --noEmit -p tsconfig.app.json` passed with no errors. `npx eslint` on the four changed source files gave no findings.
- **Not run.** `bash scripts/check.sh frontend` (full suite and build) and anything against a database, Docker or a browser.

---

## Resolution (feat/frontend-preview-version, commits 64938bb and 03239ab)

| Finding | Outcome |
|---|---|
| B1 duplicate service outside the open form | Fixed: services invalidated as soon as the service is saved; Cancel after a partial failure selects the saved service and lists the missing documents; on a code clash the form reuses a service with the same name and category before trying a suffix. Tests for Cancel-then-re-add and a lost first response. |
| S1 unticking after partial failure | Fixed: added documents shown ticked and disabled, real total reported, sort orders continue. |
| S2 non-Latin names | Fixed: fallback code `SERVICE_` + 6 random characters; a plain message if all retries clash. |
| S3 focus after save | Fixed: focus moves to the Service select. |
| S4 name-taken branch | Owner decided service names must be unique: backend branch `feat/backend-unique-service-names` returns 409 "A service with this name already exists."; the form shows it at the name field with no retry. |
| N1 requires_vehicle | Owner approved a "Needs a vehicle" box; sent as `requires_vehicle`; step 3 then shows the vehicle field. |
| N2 Save while lists fail | Fixed: disabled while categories or document types load or fail. |
| N3 leave warning | Fixed: a half-filled add form counts as unsaved work. |
| N4 stale "added" message | Fixed: cleared when another service is picked. |
| N5 Archive clears notice | Accepted as is. |

Checks: `bash scripts/check.sh frontend` exit 0, 446 tests. Mutation checks each failed a test: button shown to employees; no "already created" guard; `is_required` false; rejected notice not cleared; no early invalidation; no reuse-on-clash; unticking allowed; fixed `SERVICE` fallback; `requires_vehicle` always false. Real-browser check (Playwright Chromium and WebKit against the local trial package): service added with two documents, selected, job created with exactly those two checklist items.
