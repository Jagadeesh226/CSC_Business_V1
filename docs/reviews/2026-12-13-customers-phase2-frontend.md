# Review: customers phase 2, frontend

- Branch reviewed: `feat/frontend-customers-phase2` at `076817d` (local)
- Base: `owner/customers-phase2-contract` (`5d5d563`)
- Diff: `git diff owner/customers-phase2-contract...feat/frontend-customers-phase2` (54 files, +2131 / -732)
- Reviewer: review agent, 13 Dec 2026
- Owner decision of 12 Dec 2026 applies: nothing is masked on screen or in exports. Showing numbers in full is not a defect. Masking that is still left over is.

## Verdict

**Approve with should-fix items. No blockers.** The work matches the contract and the checks pass. The polling hook is careful: one timer at a time, a ticket that drops stale answers, and clean-up on unmount. Fill-from-card never overwrites a typed value. Dates of birth are handled as plain `YYYY-MM-DD` strings, so there is no time-zone shift. WhatsApp links are only rendered for `https://wa.me/`. Settings is admin-only in both the route and the nav. Every removed test was about masking or reveal itself.

Two should-fix problems, both in the card flow: the wrong card can be attached to a customer without anyone seeing it (S-1), and one screen says "nothing has been saved" when a customer was in fact saved (S-2). Fix both before the client trial.

## Should fix

### S-1: After a failed second upload, the first card is still attached without anyone seeing it

`frontend/src/components/CustomerForm.tsx:236-245` with `frontend/src/lib/documentRead.ts:47-66`

The form remembers the card id (`documentReadId`) separately from the upload box. When a new upload starts, `useDocumentRead.start` resets the box. If that upload then fails, the box shows an error, but the form still holds the first card's id. This happens for a file refused before sending, an upload error (413/422/network), `failed`, or `timeout`. `onDiscard` is never called.

**Failure scenario:** The employee uploads card A, and the box says "The card will be saved with this customer". They notice it is the wrong person's card and upload card B, which is too large (413) or cannot be read. The message about saving the card disappears, and the "Do not keep the card" button disappears with it. The employee types the details and presses Save. `POST /customers` is sent with `document_read_id` set to card A, so **another person's Aadhaar is filed under this customer**. I confirmed this with a throwaway test in the scratch worktree: upload, then a 413 on the second upload, then Save. The request still had `document_read_id: 5`. The test was not committed.

**Fix:** Clear the stored card the moment a new upload starts. For example, `FillFromDocument` calls `onDiscard()` (or a new `onStart`) before `start(file, type)`. Then `onRead` sets the id again only if the new card is read. Add a test for "second upload fails, then Save sends `document_read_id: null`".

### S-2: "Already used" (409) says "Nothing has been saved yet" and can create a second customer

`frontend/src/components/CustomerForm.tsx:97-101, 143-150, 155-158`

The backend locks the card read before it checks for duplicates. Lines 196-197 of `customer_service.create_customer` on `feat/backend-customers-phase2` raise 409 "already used" before the duplicate check. A card read belongs to the person who uploaded it, and only this form knows its id. So in practice a 409 "already used" means **an earlier submit from this same form already created the customer**. That earlier response was lost to a network drop, a proxy timeout, or a laptop going to sleep. The screen nevertheless says "Nothing has been saved yet". `saveWithoutCard` then sends the saved `allowDuplicate` again.

**Failure scenario:** The employee clicks "It's a different person — create anyway" (`allowDuplicate: true` with a card). The server creates the customer, but the response never arrives, and the employee clicks again. The answer is 409 "already used", followed by the screen saying "Nothing has been saved yet … Save without the card". That save sends `allow_duplicate: true`, which skips the duplicate check, so **a second, identical customer is created**. When `allowDuplicate` was false, the duplicate screen usually catches it, but only if the phone or name matches. The text on that screen is still wrong.

**Fix:** Treat 404 and 409 differently.
- 404 (expired): keep the current flow.
- 409 (already used): tell the person the card was already saved with a customer, probably from the click a moment ago. Offer "Find the customer" (search by the mobile number or name typed) instead of "Save without the card".

If a save-without-card option stays, always send `allow_duplicate: false`, so the duplicate check runs again. Update the test "treats 409 'already used' the same way" (`CustomersPhase2.test.tsx:282`) to match.

### S-3: Saving while the card is still being read drops the card without saying so

`frontend/src/components/CustomerForm.tsx:227, 272-274` and `FillFromDocument.tsx:23`

"Save customer" stays enabled while the card is uploading or being read. On submit, the request goes out with `readId: null`. When the form is replaced (by the result, the duplicate screen or the card-problem screen), `FillFromDocument` unmounts and polling stops, so the card is never attached. If the duplicate screen appears and the person picks "create anyway", it is still sent without the card. Everything looks normal, but the customer has no Aadhaar on file, even though the employee uploaded one.

**Fix:** Pass the busy state up to the form, and either disable Save while it is busy ("Wait for the card to finish reading") or ask "Save without waiting for the card?". Add a test.

## Nits

- **N-1, leftover masking names** (`CustomersPage.tsx:147,169`; `CustomerPicker.tsx:69,95,97`; `CommandPalette.tsx:68`; `CustomerForm.tsx:201`; `PendingPayments.tsx:79`). Nothing is masked on screen: the backend now puts the full number in `phone_masked` (`customer_service.py:78`, `dues_service.py:78`). However, the frontend still reads a field named "masked". `PendingPayments` reads only `phone_masked`, because `CustomerDues` has no `phone`. The fallback `whatsAppUrlFor(c.phone ?? c.phone_masked)` would silently produce no link if a masked value ever came back. Use `phone` only once the contract adds `phone` to `CustomerDues`. That needs an owner contract change: ask for it, don't edit the contract.
- **N-2, age on 29 February differs between screens** (`frontend/src/lib/people.ts:28`). For someone born on 29 Feb, in a year without one, `ageOn` on 28 Feb gives N-1. The backend birthdays list (`birthday_service.py:145`, `on.year - dob.year`) shows the person on 28 Feb as "turns N today". Home says "turns 25", and the customer page says "age 24" on the same day. Pick one rule and use it on both sides: either count the birthday as 28 Feb in `ageOn`, or ask the backend to change.
- **N-3, the birthdays card is not refreshed after a customer change** (`DashboardPage.tsx:216`). Creating a customer, or editing a date of birth to today, invalidates `['customers']` but not `['birthdays']` (`CustomerForm.tsx:89`, `CustomerEdit.tsx:71`). The query key has no date either, so a tab left open past midnight shows yesterday's list until the page is refetched. Invalidate `['birthdays']` on customer create and edit, and add `todayInIndia()` to the key.
- **N-4, greeting length counted differently from the server** (`frontend/src/lib/greeting.ts:7`). `template.length` counts UTF-16 units, so an emoji such as 🎂 counts as 2. The server counts it as 1 (Pydantic `max_length`). A greeting with emojis near 500 characters is refused by the frontend but would be accepted by the server. Use `[...template].length`.
- **N-5, an unreachable error line** (`CustomerForm.tsx:160-164`). `saveWithoutCard` clears `cardProblem` before calling `mutate`, so the error paragraph inside the card-problem screen can never show. Remove it, or keep the screen open until the save finishes.
- **N-6, "Go back and upload again" leaves the old notes** (`CustomerForm.tsx:173-176`). `documentReadId` is cleared but `reads` is not. The fields still say "filled in from the card", but no card will be attached. Call `setReads({})` too.
- **N-7, the card is lost when "Use this customer" is chosen** (`CustomerForm.tsx:203`). On the duplicate screen, picking the existing customer drops the uploaded card without saying so. Either say "the card was not kept; upload it on the customer's page", or ask for a contract route to attach a read to an existing customer.
- **N-8, one network error ends the reading** (`documentRead.ts:85-88`). A single failed poll (a brief Wi-Fi drop) ends reading with an error, even though the read may still finish. Retry the poll once or twice before giving up, since the 60 s limit already bounds it.
- **N-9, live regions in the read notes** (`ReadNote.tsx:35,44`). Each note is a `role="status"` element that is inserted already filled in. Most screen readers do not announce such regions, and when they do, several notes are read together. The persistent live region in `FillFromDocument` already says "Please check the details below". Make the notes plain text with no role, and add a count to that message instead (for example, "2 values need checking").
- **N-10, the Settings icon** (`nav.ts:38`) reuses the `background` icon. Give it a gear icon, or leave it as it is. This is cosmetic.

## Areas checked and found fine

- **Polling** (`documentRead.ts`): only one `setTimeout` chain, never `setInterval`. `stop()` increments the ticket and clears the timer when a new upload starts, on reset and on unmount (`useEffect(() => stop, [stop])`, which is safe under StrictMode). A stale upload or poll answer is ignored through `ticket.current !== mine`. `onDone` goes through a ref, so a re-render does not restart anything. Upload and camera buttons are disabled while busy. Tests cover the time limit and "stops when the form goes away".
- **Fill logic:** a value goes only into an empty field (`getValues(key).trim() === ''`). A differing typed value gets "Use this". A future or invalid DOB and an unknown gender are ignored. Values under 0.80, or with null confidence, are marked "Please check", which matches the contract note.
- **Dates:** DOB stays a `YYYY-MM-DD` string throughout. `formatDate` formats plain dates without `new Date()`. `isRealDate` uses UTC parts. `max` and the zod check use `todayInIndia()`. There is no off-by-one in IST or in negative time zones.
- **File inputs:** `input.value = ''` after reading `files[0]` lets the same file be picked again. The camera input has `capture="environment"`. Both are `tabIndex=-1` and hidden, and are reached through real buttons.
- **URLs and XSS:** `WhatsAppLink` links only values that start with `https://wa.me/`, so `javascript:` and look-alike hosts are refused. The backend birthday links are `https://wa.me/...` (`core/whatsapp.py:53`). `whatsAppUrlFor` builds `https://wa.me/91` plus 10 digits from digits only. The greeting preview and OCR raw text are rendered as React text, not HTML. The notification target `/#birthdays` is a fixed string.
- **Admin gating:** `/settings` is inside `<RequireAdmin>` (`routes.tsx:61`), and the nav item is `adminOnly`. Tests check that an employee is turned away and that the greeting is never fetched for them.
- **Double creation with "Save without the card":** the submit button and the card-problem buttons are disabled while saving. The only double-create route found is the lost-response case in S-2.
- **Row clicks:** the WhatsApp button is an `<a>`, which `ClickableRow`'s `INTERACTIVE` selector already skips. A test checks that it does not open the customer.
- **Accessibility:** the card type is a `radiogroup` with a label, and gender is a `fieldset` with a `legend` and native radios. Progress is shown in a persistent `role="status"` / `aria-live="polite"` region. The birthdays heading takes focus when reached through `#birthdays`.
- **Removed and changed tests (rule 10):** `useReveal.test.ts` was deleted along with the hook, and its 3 tests were about reveal and auto-hide only. In `Documents.test.tsx`, `VehicleDetail.test.tsx` and `Vehicles.test.tsx`, the removed tests all concern masking, reveal, hide-on-tab-hidden or "masks in the list". The behaviour that still applies was kept and retargeted: dropping the form when a new version arrives, a rejected RC, moving between vehicles, and sending only changed numbers. Each area now has a positive test showing full values with no Reveal button and no `reveal=true` request. No test that was not about masking was removed.
- **`e2e/counter-flow.spec.ts`:** only the review step changed. It now expects the full Aadhaar value and no Reveal button. Verifying and the rest of the flow are unchanged. I did not run it, as instructed.
- **Contract:** the branch changes nothing under `docs/`, `backend/` or `scripts/`. The `schema.d.ts` changes have the generated layout, and I spot-checked them against `docs/contracts/openapi.json` (CustomerSummary, BirthdayCustomer, ReadFields and the `POST /customers` responses). Uses match the contract: `sort` (`regular | name | recent`), `document_read_id`, `ReadFields`, `BirthdayListResponse`, `BirthdayGreeting*`, `visit_count`/`last_visit_at`, `balance_after`, and the 404/409 meanings on `POST /customers`. The `birthdays` notification kind matches the backend (`birthday_service.py:38`). I could not regenerate the types for a byte-for-byte comparison, because `openapi-typescript` is not installed locally and I did not download it. The TypeScript build passing against it is indirect evidence that they match.

## Checks run

In a detached scratch worktree of `076817d` (removed afterwards):

| Check | Result |
|---|---|
| `bash scripts/check.sh frontend`: npm ci | PASS |
| TypeScript build | PASS |
| ESLint | PASS |
| Vitest | PASS: 38 files, 607 tests |
| Throwaway probe for S-1 (not committed) | Confirmed: after a failed second upload, Save sends `document_read_id: 5` |
| e2e | Not run (the owner runs the combined e2e) |

## Resolution (13 Dec 2026)

Fixed in 1d021c2 on `feat/frontend-customers-phase2`:

| Finding | Outcome |
|---|---|
| S-1 | A new upload clears the stored card id first. Test with a failed second upload added. |
| S-2 | 404 and 409 handled separately; 409 offers to find the already-saved customer; saving without the card always sends `allow_duplicate: false`. Tests added. |
| S-3 | Save is disabled while a card is being read. Test added. |
| N-2 to N-10 | Fixed (29 Feb age, dated birthdays query refreshed on change, code-point length, dead error line removed, notes cleared, warning when the card is not attached, poll retries, plain-text notes, own Settings icon). |
| N-1 | Left: `phone_masked` now carries the full number. |

Frontend check after the fixes: 615 tests passed. Combined e2e and a trial-site browser check were run by the owner session.
