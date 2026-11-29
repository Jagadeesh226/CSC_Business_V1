# Review: Phase 6.4 payments and receipts screens (frontend)

- Branch: `feat/frontend-payments-receipts` at `367ce57` (3 commits over `origin/main`, frontend only)
- Scope: `git diff origin/main..HEAD`: `PaymentsPanel.tsx`, `ReceiptPrint.tsx`, `ReceiptsPage.tsx`, `ReceiptDetailPage.tsx`, `ReportsPage.tsx`, `api.ts` (`headers`, `postBlob`), `format.ts` (`todayInIndia`, payment methods), routes, and tests
- Checked against: the Phase 3 approved rules, `backend/app/services/payment_service.py`, `receipt_service.py`, `report_service.py`, `job_service.ensure_job_access`, and the payments, receipts and reports routes

## Verdict

**Changes requested: 1 blocker, 2 should-fix, several minor items.**

Most of the work is solid. The Idempotency-Key is created in the submit handler, not during render, so StrictMode and re-renders cannot change it. A plain retry or a double click reuses the key. Two identical payments in a row after a success get different keys. Printing only happens on an explicit click, and blob URLs are revoked. The permission display matches the backend. The collections date rules match `report_service` exactly. The Collections label is right.

The blocker: in one realistic situation the key is lost and the same payment can be recorded twice. That situation is a lost response followed by any refetch of the payments list, and it breaks the rule that a payment "can never be recorded twice". I reproduced it with a test.

## Findings

### B1 (blocker): the record form remounts when the balance changes, which throws away the pending key after a lost response

- `frontend/src/components/PaymentsPanel.tsx:188` (`key={balance}`), together with `:239` (the key is held in the form's own `useRef`) and `:232` (the amount is prefilled from the balance)
- **Failure scenario:**
  1. An employee records a part-payment of ₹400 on a ₹1,000 job.
  2. The server commits it, but the response is lost, so the form shows "Can't reach the server ... the same payment will not be recorded twice".
  3. The payments list is refetched for any reason. Examples: TanStack's default `refetchOnReconnect` when the connection comes back (only `refetchOnWindowFocus` is turned off in `App.tsx`), or another panel invalidating `['job', id]`.
  4. The balance becomes 600.00, so `RecordPaymentForm` remounts. The attempt ref is gone, the typed 400 is replaced with 600.00, and the error notice (with its reassurance) disappears.
  5. The employee re-types 400 and presses Record payment. A new key is sent, so a second ₹400 payment and receipt are recorded.
- **Verified:** I temporarily appended a probe test to `Payments.test.tsx`. It records 400, then returns a network error with the server-side state changed, then calls `client.invalidateQueries(['job', 21])`. The probe asserted the faulty behaviour: amount shows `600.00`, error gone, second POST has a different key. It **passed**, which confirms the bug. The file was restored byte-for-byte (sha1 `c3c40973…` before and after, `git diff --stat` empty).
- **Suggested fix:**
  - Do not key the form on `balance`. Lift the pending attempt (`{key, sig}`) into `PaymentsPanel`, or into a ref that outlives the form, so it survives remounts.
  - Update the prefilled amount only while the field is untouched.
  - After a network or 5xx error, refetch the payments list and keep the error notice visible, so the employee can see whether the payment went through.
  - Add a regression test for exactly this sequence.

### S1 (should-fix): changing any detail after an unknown-outcome failure silently mints a new key

- `PaymentsPanel.tsx:272-274`: the signature covers amount (as typed), method, reference and notes, and any difference creates a new key.
- **Failure scenario:**
  1. A lost response leaves the payment committed.
  2. The employee adds a note ("paid by son"), fixes a typo in the UTR, or re-types `1000` as `1000.00`.
  3. They retry, a new key is sent, and the payment is recorded twice.
- The backend would have protected this case: the same key with a different body returns **409**. The frontend never lets that happen, because it switches keys first.
- **Verified:** two probe tests asserting the faulty behaviour both passed.
  - Probe 1: add a note after a network error, and the second POST has a new key.
  - Probe 2: `1000` then `1000.00` after a network error, and the second POST has a new key, even though the backend's `request_hash` treats these two amounts as identical.
  - The file was restored and verified as above.
- **Suggested fix:**
  - After an error whose outcome is unknown (`kind === 'network'`, or 5xx), pin the key until a definite answer arrives: a success, a replay, or a 4xx refusal that recorded nothing.
  - If the details change while the key is pinned, send them with the pinned key. A 409 then means "the first attempt was recorded". Refetch the list, say so in plain words, and require an explicit "Record a different payment" action before a fresh key is issued.
  - At minimum, normalise the amount (`Number(v).toFixed(2)`) before building the signature.

### S2 (should-fix): the 409 path shows backend jargon and invites a retry that could duplicate

- `PaymentsPanel.tsx:261-264` and `:307-313`
- On 409 the key is reset and the server text is shown: "This Idempotency-Key was already used for a different payment request. Use a new key for each new payment." Employees cannot act on that message.
- With the current signature logic, a 409 is reachable mainly when the actor changes. Example: the session switched user in another tab, and the backend hash includes `actor_id`. In that case the first payment **was** recorded, and resetting the key makes the next click record it again.
- The 409 reset is also untested. I removed it as a mutation test and all 14 payment tests still passed.
- **Suggested fix:** on 409, refetch payments and show "This payment may already have been recorded. Check the list below before recording it again." Do not silently arm a fresh key. Add a test.

### M1 (minor): the receipt page can call a duplicate "ready to print", and "Times printed" goes stale

- `frontend/src/components/ReceiptPrint.tsx:59,72`, `frontend/src/pages/ReceiptDetailPage.tsx:101-104,168`
- The local `count` starts at 0. On a receipt with `print_count > 0`, the first click in this visit produces a DUPLICATE COPY PDF, but the UI says "Print receipt" and "Receipt ready to print." with no duplicate wording.
- No query is invalidated after printing, so "Times printed" keeps showing the old number.
- The PDF itself is marked correctly, so the risk is staff confusion only.
- **Suggested fix:** pass `print_count` into `ReceiptPrint` and label the copy as `print_count + count`. Invalidate `['receipts', 'detail', id]` after a successful print. This is a normal query refetch, not a print, so no audit event is triggered.

### M2 (minor): object URL leaks if the user leaves during a print

- `ReceiptPrint.tsx:32-36`
- The unmount cleanup only runs once. If the component unmounts while `postBlob` is in flight, the URL created afterwards is stored in `current.current` and never revoked.
- The print is also not abortable. Leaving mid-request still uses up the original copy on the server, and the user never sees it.
- **Suggested fix:** keep an `alive` ref. If the response arrives after unmount, revoke the URL immediately. Consider telling the user, or making this an owner decision, that a print started counts even if they navigate away.

### M3 (minor): print-dialog and CSP portability (needs a real-browser check)

- `ReceiptPrint.tsx:46-53`
- `iframe.contentWindow.print()` on a blob-URL PDF works in Chrome and Firefox. Safari often prints the parent page or a blank page, and it does so without an exception, so the `catch` fallback message never appears. The "Open in a new tab" link covers this case, but nothing points the user to it.
- There is currently no app-level CSP. When 6.7 adds security headers, `frame-src blob:` (and `object-src` if needed) must be allowed, or the preview will break.
- The server's `sandbox` CSP does not apply to a client-created blob, so the preview works today.
- **Suggested fix:** check in Safari, and note the CSP requirement for the 6.7 headers proposal.

### M4 (minor): test gaps found by mutation

Three mutations survived the full test suite:

- **Time zone:** forcing `todayInIndia` to use `'UTC'` (`frontend/src/lib/format.ts:87`) passes all 244 tests. Between 00:00 and 05:30 IST, the default collections month and the "to" date would be the previous UTC day, which is wrong on the 1st of each month. Add a unit test, for example `todayInIndia(new Date('2026-11-30T19:00:00Z')) === '2026-12-01'`.
- **`useOnce` removed:** the double-click test still passes, because React re-renders and disables the button between two `fireEvent.click` calls. The duplicate is still harmless, because both clicks share one key. The guard is simply untested.
- **409 reset removed:** see S2.

Tests that held up: auto-print on mount, a new key on every submit, an exclusive (off-by-one) 366-day check, and a missing unmount revoke were each caught by the suite.

### M5 (minor): receipts list trusts `method` and `status` from the URL

- `frontend/src/pages/ReceiptsPage.tsx:47-48`
- `/receipts?method=bogus` is sent as-is and comes back as a 422 error panel, and the select shows "Any" while the filter is still applied.
- **Suggested fix:** whitelist the values against `PAYMENT_METHODS` and `STATUSES` the way the dates are checked with a regex.

### M6 (minor): `crypto.randomUUID` needs a secure context

- `PaymentsPanel.tsx:274`
- If the app is ever opened over plain HTTP by IP (a counter PC on the LAN, or a staging box without TLS), `crypto.randomUUID` is undefined. Submit then throws a TypeError, nothing is shown, and no payment can be recorded.
- HTTPS is planned for the cloud VM, so this is low risk.
- **Suggested fix:** fall back to `crypto.getRandomValues` hex, or show an error.

### M7 (minor): accessibility and wording

- **Focus lost:** "Record another payment" (`PaymentsPanel.tsx:108-111`) removes the focused button along with the notice, so focus falls to `<body>`. Move focus to the new form's amount field.
- **Stale success notice:** the notice (`:92-114`) is not updated if that same payment is voided afterwards on the page. The table is updated correctly.
- **Commas refused:** "1,000" is refused with a clear message. Optionally strip thousands separators, since staff commonly type them.
- Labels and errors are otherwise wired correctly through `Field` (`aria-describedby`, `aria-invalid`, `role="alert"`). The success notice receives focus.

### O1 (owner-decision): reload or navigation after a lost response

The pending key lives only in memory. Even after B1 is fixed, a reload or leaving and returning to the job page after a network error starts a fresh attempt. The payments list will show the committed payment, but nothing warns the employee.

The owner should decide whether to keep the pending attempt per job in `sessionStorage` (a key and a signature only, no customer data) until a definite answer arrives.

### O2 (owner note): `scripts/check.sh frontend` does not run `npm test`

`scripts/check.sh frontend` runs `npm ci`, the build and ESLint, but not the tests. This was already recorded as an owner to-do. Until it is fixed, frontend PRs can pass the check with failing tests.

## What I checked and found correct

- **Key lifecycle:** the key is generated only in the submit handler, so it is unaffected by StrictMode or re-renders. It is reused for a plain retry after a network error (tested). One request is sent on a double click (tested). Identical consecutive payments after a success get new keys, because the form unmounts on success (tested). The header goes through `request()` ahead of the CSRF header, and the CSRF header cannot be overridden.
- **Money:** the regex `^\d{1,9}(\.\d{1,2})?$` rejects commas, more than 2 decimals, exponents and negatives. The balance comparison is done in integer paise (`Math.round(Number*100)`), which is exact for these sizes. The limit is stricter than the backend's 12 digits / 2 dp. Overpayment is refused client-side (tested) and server-side.
- **Permissions:** `canRecord = isAdmin || assigned`, which matches `ensure_job_access` and `is_actively_assigned`, because the API returns only active assignees. Void is admin-only, matching the `AdminUser` dependency. Receipts and print are scoped by the backend `_visible`. Collections is `AdminUser` on the backend. The UI never requests the report for an employee (tested). The form is hidden on cancelled jobs and shown on completed ones (tested). The reference is required except for cash, on both sides.
- **Stale data:** record and void invalidate `['job', id]` (prefix covers payments), `['jobs']` and `['receipts']` (covers detail and the customer tab). The fee lock (`hasReceivedPayment`) refreshes through the job query.
- **Printing:** POST only, on click only, with a `busy` ref against double clicks. The blob is re-typed as `application/pdf`. The previous URL is revoked on reprint, and the current one on unmount (tested). Nothing prints on load (tested, and the mutation was caught).
- **Collections:** the 366-day inclusive check matches `report_service` (`(to - from).days + 1 > 366`), with the exact boundary tested. 2000–2099 matches the backend. The default runs from the first of the month to today in IST. The label is "Collections", and "profit" appears only in the server note (tested).
- **Masking and secrets:** no Aadhaar, PAN, chassis or engine fields appear in these screens. The receipt phone comes pre-masked from the snapshot. There are no secrets and no new dependencies.

## Commands run and actual results

- `cd frontend && npm test`: 17 files, **244 passed**. A separate run of `npx vitest run` with the real exit code gave 0.
- `bash scripts/check.sh frontend`: **EXIT=0**. `npm ci`, the TypeScript build and ESLint all passed. Tests are not part of this script; see O2.
- **Probe tests** (temporarily appended to `Payments.test.tsx`, then restored; sha1 checked and `git diff --stat` empty): 3 probes asserting B1 and S1 behaviour, **3 passed**, which confirms both bugs.
- **Mutation runs** (each file restored from an in-memory copy and checked byte-for-byte, with `git diff --stat` empty after each):

  | Mutation | Result |
  |---|---|
  | Auto-print on mount | caught (2 failures) |
  | New key on every submit | caught (2 failures) |
  | Remove `useOnce` | survived |
  | `todayInIndia` in UTC | survived (244/244) |
  | 366-day check made exclusive | caught |
  | Remove the 409 key reset | survived |

- Final `git status --short`: only `?? .claude/` and this report. No source or test file is modified.
