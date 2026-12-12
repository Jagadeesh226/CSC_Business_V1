# Review: simple top navigation (Phase 1, look and navigation)

- Branch reviewed: `feat/frontend-simple-top-nav` (ba8fa57, a6b50c6, cbcd64a, 10aa5e5) on top of `origin/main` 566bb50
- Reviewer branch: `feat/review-simple-top-nav`
- Date: 2026-12-12
- Scope: frontend only; no API or contract change (confirmed: no file under `docs/contracts/**` or `backend/**` touched)

## Verdict

**Changes requested (small).** The top bar, More menu, clickable rows, simpler payment columns and the
green tick all work as described, role visibility is unchanged, and the full frontend check passes.
One bug is introduced by the new "name or phone number" wording in the New Job customer picker (B-1).
The other items are should-fix polish, mostly accessibility and lost information in the receipts list.

Navigation parity versus the old `AppShell` (checked item by item):

| Old side menu | New place | Role rule |
|---|---|---|
| New Job | top bar, last, filled button | all |
| Dashboard | tab "Home" | all |
| Jobs | tab "Jobs" | all |
| Documents to review | tab "Documents" | all |
| Customers | tab "Customers" | all |
| Vehicles & Expiries | tab "Vehicles" | all |
| Receipts | tab "Payments" (`/receipts`) | all |
| Reminders, Notifications | More | all |
| Reports & Exports / Exports | More | label by role, unchanged |
| Service catalogue, Users, Audit log, Background work | More | admin only, unchanged |

No destination was lost, and `adminOnly` filtering is still applied (`AppShell.tsx:196`).

## Findings

### Bugs / blocking

**B-1. A typed name becomes the new customer's mobile number.**
`frontend/src/components/CustomerPicker.tsx:61` (with the label change at `:78`).
The field is now labelled "Customer name or phone number" and the hint says "Type a name or phone number".
Name search does work (`:34`, three or more letters with no digits). But "Create new customer" still passes the
typed text as `initialPhone`, so `CustomerForm` (`CustomerForm.tsx:42`) opens with the name, for example "Ravi",
in the Mobile number field and an empty Name field. Before this change the field asked only for a mobile
number, so this path was correct. Now the wording invites the exact input that breaks it.
Scenario: employee types "Ravi Kumar", sees "No existing customer matches.", clicks Create new customer, and gets a
form with "Ravi Kumar" as the mobile number, which fails validation or must be cleared and retyped.
Fix: if the typed text has no digits, pass it as the initial name (add an optional `initialName` prop to
`CustomerForm`) and leave the phone empty. Otherwise pass it as the phone, as today. Add a test next to the existing
"not retyped" test in `NewJob.test.tsx` (around line 150).

### Should fix

**S-1. The picker input still opens a numeric keypad.** `CustomerPicker.tsx:80` keeps `type="tel" inputMode="tel"`.
On the counter's phones and tablets the keypad has no letters, so the newly advertised name search is hard to use.
Fix: `type="search"` (or `text`) with no `inputMode`, or keep `tel` and say "mobile number" in the label.

**S-2. Clicks inside a portal will open the row's record.** `frontend/src/components/ClickableRow.tsx:17-19`.
React click events bubble through portals by component tree. `Dialog` renders into `document.body` through
`createPortal` (`Dialog.tsx:61`). If any row ever renders a dialog or popover in its own subtree, a click on that dialog's
text or backdrop has no interactive ancestor, so the row navigates. A click on a dialog button also navigates, because
`interactive` exists but `e.currentTarget.contains(interactive)` is false. No current row does this (the Void dialog in
`PaymentsPanel.tsx:263` is rendered outside the table), so this is latent, but `ClickableRow` is meant to be shared.
Fix: return early when the DOM target is outside the row, then run the interactive check:
`const t = e.target; if (!(t instanceof Element) || !e.currentTarget.contains(t)) return; if (t.closest(INTERACTIVE)) return`.
Also consider adding `[tabindex]:not([tabindex="-1"])`, `[contenteditable]`, `details` and `[role="checkbox"]`/`[role="menuitem"]` to `INTERACTIVE`.

**S-3. The receipts list lost its job number and its links to job and customer.** `frontend/src/pages/ReceiptsPage.tsx:136-157`.
The Job column was removed, and the customer name changed from a link to plain text. The search box on the same page still
says "Receipt number, job number or customer name". A search by job number now returns rows that do not show the job number,
and reaching the job or customer takes an extra click through the receipt. The stated requirement listed
"service, amount, type" for Payments. This page also has no Service column, because `ReceiptListItem` has no service field.
The `Receipts.test.tsx:80` change (customer `link` to `text`) is consistent with the intentional removal, so it is not a weakened test.
Fix: keep the job number visible, for example as a hint under the receipt number like the date. Get owner confirmation that
dropping the job and customer links was intended.

**S-4. The More menu stays open after keyboard focus leaves it.** `frontend/src/components/AppShell.tsx:84-101`.
Only `mousedown` outside and Escape close it. A keyboard user who tabs past the last item ("Exports" or "Background work")
moves to New Job and then into the page, while the absolutely positioned list (`base.css:241`, `z-index: 20`) stays drawn over
the content. Fix: close on `focusout` from the `<li class="nav-more">` when `relatedTarget` is outside it, without moving focus.

**S-5. The More button's accessible name includes the arrow glyph.** `frontend/src/styles/base.css:200`
`content: '\25BE'` on `::after` is part of the accessible name in Chromium and Safari, so screen readers say something like
"More, black down-pointing small triangle, collapsed". The jsdom tests do not see CSS, so they still find `name: 'More'`.
Fix: `content: '\25BE' / '';` (alternative text syntax) or an `aria-hidden` `<Icon>` inside the button.

**S-6. Verifying a document now produces three announcements.** `frontend/src/pages/DocumentReviewPage.tsx:105,207-208,268`.
On verify, the toast's `role="status"` says "Verified!". The existing `role="status"` outcome paragraph says "Document verified. ...",
and the outcome paragraph also receives focus (`:42`), so it is read a third time. Screen readers may also cut one live message off with
the other. Fix: mark the toast region `aria-hidden="true"` (it is visual confirmation and the outcome paragraph already carries
the full message), or drop `role="status"` from it. Update the toast test so it no longer requires the toast to be a status region.

**S-7. The e2e employee check is now vacuous.** `frontend/e2e/counter-flow.spec.ts:49`.
`expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0)` passes for any role, because More items are only in the DOM while
More is open. The unit tests were updated correctly to open More first (`Guards.test.tsx:77`). The e2e test was not.
Fix: click `getByRole('navigation').getByRole('button', { name: 'More' })` before the assertion, and optionally assert that
"Reminders" is visible so the check cannot pass with an empty menu.
All other e2e selectors were checked and should still pass: "New Job" is still a direct link in the navigation, the picker label was
updated at line 66, the receipt link and the "Document verified." status are unchanged, and the new toast text does not match the
`^Document verified` filter. The e2e suite was **not** run in this review (it needs the backend stack and seeded e2e accounts).

### Notes

**N-1. The toast timer does not restart on a repeated verify.** `Toast.tsx:7-12` keys the effect on `message`. Calling `setToast('Verified!')`
while the toast is still showing is a no-op, so the toast hides 2.5 s after the first call. Today a second verify within 2.5 s cannot happen,
because the Verify button goes away. If the toast is reused, pass a counter or key (`setToast({ text, id: Date.now() })`).
Unmount is handled correctly: the timeout is cleared in the effect cleanup, and `onHide` is stable through `useCallback`.

**N-2. No current-page indication when you are on a More page.** On `/reminders`, `/reports`, `/users` and similar pages, no tab is highlighted
and the More button gives no hint. Consider a highlighted style on More when `MORE_ITEMS` contains the current path.

**N-3. `aria-controls="more-menu"` points at nothing while the menu is closed** (`AppShell.tsx:188`). This is common and harmless, but it
can be set only while open, or the list can be kept in the DOM with `hidden`.

**N-4. Escape interplay.** With More open, pressing Ctrl/Cmd+K opens the palette without closing More. Escape in the palette then also
fires More's document listener, which focuses the More toggle while the palette restores focus to its opener. Closing More when the
palette opens avoids this.

**N-5. The "Payments" tab opens a page titled "Receipts".** The heading, caption and filter label ("Method", while the column now says
"Type") still use the old words. Align the wording in a later polish pass, or keep the tab as "Receipts".

**N-6. The Service column in the job's payments table repeats `job.service`** on every row (`PaymentsPanel.tsx:202`). Every payment belongs
to the same job, so the column carries no per-payment information. Reference number and Recorded by were removed from this table. Both
are still shown on the receipt page (`ReceiptDetailPage.tsx:95`), so the information is not lost.

**N-7. The single click opens the row before a double-click can select text.** Copying a receipt or job number from a clickable row by
double-click is no longer possible. Drag-selection is still protected. This is an accepted trade-off of whole-row links. Mention it to the
client if staff copy numbers often.

**N-8. Smaller items.**
- The customers search hint dropped "at least 4 digits" (`CustomersPage.tsx:96`), so typing 3 digits silently finds nothing.
- `--nav-width` in `tokens.css:53` is now unused.
- The Documents list tick (`DocumentsPage.tsx:110`) is on a review queue that rarely holds verified items.
- The toast test waits on real time (about 2.5 s). `vi.useFakeTimers` would keep the suite fast.

### Tests: rule 10 check

Every changed assertion was compared old against new:
- The label renames ("Search customers", "Customer mobile number") are one-for-one replacements.
- `AppShell.test.tsx`: the group assertions were replaced by exact ordered lists for the tabs and for the More menu per role. The employee list
  proves that admin items are absent, so this is at least as strong as before.
- `Guards.test.tsx`, `Reminders.test.tsx` and `Shortcuts.test.tsx` now open More before asserting. This is correct, and without it the negative
  checks would be vacuous.
- cbcd64a changes only a test added earlier on the same branch ("Cash" to "UPI"), not a pre-existing assertion.
- `Receipts.test.tsx:80`: a link assertion became a text assertion, to match the intentional removal (see S-3), and a column-header assertion was added.

No test was deleted or skipped.

## Checks actually run

Run in a detached scratch worktree of `feat/frontend-simple-top-nav` (10aa5e5):

```
bash scripts/check.sh frontend
```

| Check | Result |
|---|---|
| TypeScript build (`vite build`) | PASS (only the existing chunk-size warning) |
| ESLint | PASS |
| Vitest | PASS: 36 files, 582 tests |
| Overall | "All required checks passed.", exit 0 |

Not run: Playwright e2e (`frontend/e2e/counter-flow.spec.ts`). It needs the full backend stack and e2e accounts. The e2e findings above
(S-7) come from reading the spec.

## Resolution (12 Dec 2026)

All findings were fixed in 036c3e5 on `feat/frontend-simple-top-nav`:

| Finding | Fix |
|---|---|
| B-1 | Text without digits prefills Name (new `initialName` on CustomerForm); digits still prefill Mobile. Test added. |
| S-1 | Picker input is a plain search box (no numeric keypad). |
| S-2 | ClickableRow ignores clicks outside the row in the DOM (portals). Tests added. |
| S-3 | Receipts list shows the Job column again. |
| S-4 | More menu closes when focus leaves it. |
| S-5 | Arrow has empty alt text in CSS `content`. |
| S-6 | Toast is aria-hidden; the outcome message is the one announcement. |
| S-7 | e2e opens More before asserting employees have no Users link. |
| N-2, N-5, N-7, N-8 | More highlighted on its pages; page called "Payments", filter "Type"; double-click no longer opens the row; 4-digit hint restored (backend still requires 4 digits), unused `--nav-width` removed. |
| N-1, N-3, N-4, N-6 | Left as notes. |

Checks after the fixes: `bash scripts/check.sh frontend` passed (588 tests); `bash scripts/check.sh e2e` passed; trial site rebuilt from the branch and checked in Chromium (top bar, More menu, row click to customer and receipt, title to Home, 390 px width), no page errors.
