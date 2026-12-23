# Review: suggested phrases and optional fee description

- Frontend: `feat/frontend-suggestions` at `4db1cab` (includes the contract commit `e809e79`)
- Backend: `feat/backend-optional-fee-description`, **uncommitted** changes in its worktree, on top of `b7b86c4`
- Contract: `owner/contract-optional-fee-description` at `e809e79`
- Base: `origin/main` (`b7b86c4`)
- Reviewer: review agent, 2026-12-23

## Checks run

- `vitest run src/lib/suggestions.test.ts src/pages/Suggestions.test.tsx`: PASS, 2 files, 41 tests.
- The phrase list was run against every service in `scripts/catalogue/srs_catalogue.json` and its RTO names.
- A throwaway test on an exported copy checked the insert, narrow and click behaviour (deleted afterwards).
- Not run: backend tests and the full checks (the integrator is running them). The phone layout was read from the CSS, not viewed in a browser.

## Findings

### Blocking

None.

### Should fix

**S-1. Choosing a phrase can replace a sentence that means something else.** `frontend/src/lib/suggestions.ts:325-341` (`matching`, `insert`)

- Problem: a phrase matches when every typed word begins some word of it, in any order. Choosing it then deletes the whole sentence being typed.
- Scenario (reproduced): staff type "Customer will call" in Remark. "Called the customer; no answer. Will call again." is offered. Tapping it, expecting it to be added, removes what they typed and leaves the opposite meaning. The value is set by code, so the browser's undo may not bring it back.
- Fix: replace the current sentence only when the phrase starts with the typed text (ignoring case). Otherwise keep the text and add the phrase after it. Keep the loose matching for finding phrases. Add this case to the tests.

**S-2. A double click can add two phrases.** `frontend/src/components/Suggestions.tsx:34-48`

- Problem: the chosen button disappears and the next one moves into its place.
- Scenario: in a notes box offering One, Two, Three, choosing the first slot twice gives "One. Two." (reproduced as two clicks on the first slot). A person who double-clicks can save a remark they did not choose.
- Fix: ignore the second click of a double click (`if (e.detail > 1) return`), or keep the chosen button in place, disabled, until the box changes.

**S-3. Some services get misleading phrases first.** `frontend/src/lib/suggestions.ts` (`KINDS`)

| Service | What is offered | Fix |
|---|---|---|
| RTO Registration (new vehicle) | "Original RC received." There is no RC yet; the catalogue asks for the invoice. | Own kind: invoice / Form 21, insurance, number plate |
| `VI_TRANSFER` | "Compare quotes...", "Policy issued..." The policy only changes owner. | Own kind before `vi`. `suggestions.test.ts` currently expects `/quotes/`, so change it too |
| `POLICE_PCC`, `PASSPORT_PCC`, `POLICE_OTHER` | "Tenant's and owner's Aadhaar received." first | Split tenant from clearance; general phrases for complaints |
| `FIN_PMJJBY`, `GI_PMSBY` | "Compare plans...", "Insurance premium". These are fixed government schemes. | Use the pension-scheme style phrases (nominee, passbook, auto-debit) |
| `PASSPORT_NEW` | "Old passport copy received." first | Put it later, or only for renewal |
| `EPF_LABOUR`, `IT_PF_ESIS` | UAN, KYC and PF claim phrases, for labour work and employer registration | General or registration phrases |

The owner asked for phrases that are "meaningful based upon the job", and only the first 3 (phone) or 4 show without tapping More.

**S-4. The RTO phrases also catch services that are not RTO work.** `frontend/src/lib/suggestions.ts` (last kind: `tax|permit|transfer|registration|noc`)

- Scenario (reproduced): an admin adds "House Tax" or "Marriage Registration", or types that as the job title. The notes offer "Original RC received." and "Insurance and PUC to be checked before applying."; the fees offer "RTO fee" and "Road tax".
- Fix: match the general words only when the service code starts with `RTO`. Otherwise require a clear word such as `rto`, `rc`, `fitness`, `road tax` or `vehicle`. Check the real codes of the RTO services first: the catalogue file finds them by name and does not list their codes.

**S-5. One note box was missed.** `frontend/src/components/CatalogueDialogs.tsx:494-503`

- Problem: "Note for ... (optional)", shown for each document when adding several to a service, has no suggestions. The single-document dialog has them for the same field. The owner asked for all notes in the application.
- Fix: add `Suggestions` with `REQUIREMENT_NOTES` (skip it when `isAdded`), or record it as a deliberate omission.

### Notes

**N-1. Abbreviations count as a full stop.** `suggestions.ts:316-320`. After "Paid Rs. " every phrase is offered, and choosing one gives "Paid Rs. Application submitted...". Nothing typed is lost, and "Paid Rs. 500" offers nothing. Fix: do not end a sentence after Rs, No, Mr, Mrs, Dr or approx.

**N-2. A phrase of two sentences can repeat.** Typing "Called the customer; no answer. W" and choosing the phrase gives "Called the customer; no answer. Called the customer; no answer. Will call again." (reproduced). Joining it with a semicolon avoids this.

**N-3. Focus is lost at phone width.** `Suggestions.tsx:43`. The tapped button is removed and focus is not moved. The test is screen width, so it also affects a narrow or highly zoomed computer window. In a dialog, Escape and the Tab trap depend on focus being inside. Fix: move focus to the suggestions group (`tabIndex={-1}`), which does not open the keyboard.

**N-4. Screen readers hear only "Suggestions".** `Suggestions.tsx:33`. The group does not say which box it belongs to, and nothing announces that text was added at phone width. Fix: name it after the field, for example "Suggestions for Remark".

**N-5. Fee type change keeps the old description.** `FeesPanel.tsx:255, 328`. Choose "PAN service charge", then switch to Department: the text stays and no suggestions show until it is cleared. Fix: in a one-line box, show all phrases when the value is exactly one of the ready-made ones. Do not clear typed text.

**N-6. Payment note with an empty or invalid amount.** `PaymentsPanel.tsx:433`. An empty amount offers "Part payment..."; "5x" offers "Full payment received." Fix: leave out both phrases until the amount is valid.

**N-7. The backend work is not committed.** It also carries its own copy of `docs/contracts/openapi.json`. The copy is identical to the owner's, but it should arrive by merging `owner/contract-optional-fee-description`, because agents may not edit that file.

## What is fine

- **Coverage:** New job notes, job edit, remark, cancel, void, replace, archive, reject, dismiss, reminder done, payment notes, customer notes (add and edit), document note, and both fee forms. Only S-5 is missing.
- **Privacy:** phrases are fixed text in the app. Nothing is sent anywhere, and nothing is filled in until it is chosen.
- **Lengths:** each `maxLength` passed matches its box, and phrases that would not fit are hidden.
- **Forms:** the customer forms use `setValue` with `shouldDirty` and `shouldValidate`. New job and fee drafts still count as unsaved changes. All the new buttons are `type="button"`, so none submits a form.
- **Layout (from the CSS):** the buttons wrap, stay within the width, are 40px high on touch screens, and have a visible focus outline.
- **Blank fee description:** stored as `""`; spaces are trimmed; `null` is still refused. No database rule blocks it and no migration is needed.
- **Receipts:** the PDF prints only the fee type, with no loose colon. The receipt page and fee table show "-". Edit and Remove buttons still say which fee. The payment snapshot keeps `""` as a string.
- **Exports, reports, audit, idempotency:** no export or report code reads the fee description. The audit of a new fee records its ID, type and amount. Payment idempotency code is unchanged.
- **Contract:** the owner, frontend and backend copies agree. `FeeRead.description` is still a string.
- **Tests:** changed honestly. The removed `{"description": ""}` refusal is replaced by tests that it is accepted, and the `Jobs.test.tsx` filter leaves out only suggestion buttons.

## Verdict

No blocking findings. Fix S-1 to S-5 before merging the frontend; S-1 and S-2 matter most because they can change what gets saved. The backend change can go ahead once it is committed and its checks pass.

## Resolution (owner, 23 Dec 2026)

- **S-1 fixed.** A phrase is offered only when it contains the typed words together and in order, so choosing it never changes what was typed.
- **S-2 fixed.** The second click of a double click is ignored.
- **S-3 fixed.** Own phrases for insurance transfer, PMJJBY/PMSBY, labour/ESIS, tenant, police complaints, PCC, new passport, shop licence and new vehicle registration; tests cover each.
- **S-4 fixed.** The RTO phrases need a clear vehicle word or an RTO code; "House Tax", "Marriage Registration" and "Property Transfer" are tested.
- **S-5 fixed.** The note for each document when adding a service has suggestions too.
- **N-1, N-2, N-3, N-5, N-6 fixed.** "Rs." and "Mr." do not end a sentence; the call phrase is one sentence; on a phone the focus stays with the phrases; changing the type in the Add fee form clears a tapped description; no full/part phrase without a proper amount.
- **N-4 left.** The group follows its box directly.
- **N-7 fixed.** The contract reaches the backend branch only by merging the owner branch.

**Later change, not covered by this review (owner feedback, same day).** The row of phrases under each box was replaced by one grey phrase inside the box (`SuggestBox.tsx`) that changes every 4 seconds; Tab or the Use button fills it in. It still never changes typed words. S-2 is now met differently: after a phrase is taken, no other is offered until the person types.
