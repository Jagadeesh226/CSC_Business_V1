# Review: "Pay Challan" shows what the e-Challan site shows

- Reviewed: `feat/backend-pay-challan` `aa2bd8f`, `owner/contract-pay-challan` `72a6b39`, `feat/frontend-pay-challan` `bf94c20` (against `origin/main` `cbde33d`)
- Reviewer: review agent, 2026-12-24
- Verdict: **not ready to merge.** Two blocking findings, both in how the site's pop-up is handled, both with small fixes. The rest of the design is sound.

## Checks actually run

| Check | Result |
|---|---|
| `tests/test_challan_site.py` with `--noconftest` (offline fixture page, no database) | PASS: 38 |
| `ChallanCheck.test.tsx`; `tsc -b`; ESLint on `ChallanCheck.tsx` | PASS: 24 tests; clean |
| Contract compared key by key with `origin/main` | Additive only |
| Throwaway script changing the fixture page's pop-up (B-1, B-2, S-1, 63 rows) | Problems reproduced as written below |
| Tests that use the database (`test_challan_checks.py`), the migration itself | **Not run**, as instructed |

The real site was not opened. Whether its pop-ups ever come late or have a different button is not known; the fixture was changed to imitate that. `challan_site.py` is `backend/app/services/integration/challan_site.py`.

## Blocking

### B-1 The pop-up's own button is pressed without looking at what it says
`challan_site.py:713`, now called for payment messages from `:784` and `:791`. The status button in the row is checked carefully (`:214`), but the message is then closed by clicking `.swal2-popup .swal2-confirm`, whatever its label. Until now this only closed "no records" and error messages; now it answers pop-ups from the PAYMENT column.
- Scenario: for some challan the status pop-up has the button "Proceed to Pay" or "Go to court site" beside Cancel. Our automation presses it. Reproduced: with the button changed to "Proceed to Pay", `window.paid` became true and the check still ended normally.
- Fix: press the confirm button only when its text is exactly OK or Close. Otherwise use `.swal2-close`, then the Escape key. Never press any other button. Add a fixture pop-up with a "Proceed to Pay" button and assert `window.paid` is false.

### B-2 A message that comes late is shown for the next challan, and pictures are lost
`challan_site.py:781-791`. After 3 seconds without a pop-up the code goes on to the next row. It checks that no pop-up is showing *before* the next click, but a late one can still arrive *after* that click and is then taken as the answer.
- Reproduced (first pop-up after 3.4 s): row 1 has no message, and row 2 shows row 1's court message instead of its own. Staff would send a customer to the wrong court.
- The same late pop-up also spoils the pictures: `_VIEWER_STATE_JS` reads any visible pop-up as "no pictures". Reproduced: the first challan got 0 pictures instead of 2. That is a loss in something that works today.
- Fix: after the first time-out, stop reading messages for the rest of this check (the texts are already in the page, so one time-out means something is wrong). Before `_read_pictures`, wait briefly for a late pop-up and close it. In `_pictures`, close any pop-up before pressing the eye, and accept "none" only from a pop-up saying no records were found. Test with a delayed `showStatus`.

## Should fix

### S-1 A pop-up that cannot be closed costs all the pictures
`challan_site.py:710-716`, `:791`. If `.swal2-confirm` is missing (a pop-up with only an X, or a timer), nothing else is tried. Reproduced: 17 s spent, and all three challans lost their pictures. The check itself still finishes.
- Fix: the X/Escape fallback of B-1. If a pop-up is still open after that, stop reading messages.

### S-2 The click trusts the row's position, not its challan number
`challan_site.py:265-277`. Rows are found again by table and row number. If the page redraws between reading and clicking (a row added, or states in another order), the message belongs to another challan.
- Fix: pass `challan_no` to `_CLICK_STATUS_JS` and return false unless that row's text contains it. The picture click (`:292`) has the same old weakness and can use the same check.

### S-3 The slowest case no longer fits the 6-minute limit
`challan_site.py:78`, `backend/app/services/challan_service.py:46`. One check could take about 107 s (45 answer + 2 + 15 drawing + 45 pictures). With two others served in `between`, that is about 321 s of the 360 s limit. Twenty more seconds for each makes about 381 s, and the budget is checked only at the start of a row, so one bad row can add about 12 s more. A check that finished before could then be failed as "did not respond". It needs three slow checks at once, so it is rare.
- The lease (renewed by its own thread) and the 240 s stall watchdog still have room.
- Fix: lower `PAYMENT_BUDGET_SECONDS` to about 8 and stop at the first time-out (B-2). Reading 62 messages took 6.7 s on the fixture, which has no pop-up animation. Alternatively raise `CHECKING_DEADLINE` to 7 minutes, still under the screen's 9.

### S-4 "The site showed nothing" is said when we did not read it
`frontend/src/components/ChallanCheck.tsx:471`. `payment_kind = "status"` with no text means there *is* a message on the site, but the time ran out or the pop-up was missed. The screen says the site "showed nothing here", so staff may tell the customer there is nothing to know.
- Fix: for `status` without text say "The site has a message for this challan, but it could not be read. Check again, or open the site." Keep the present text for `null`. The existing test case "nothing was shown for an unread status" must change with it.

## Small

- **N-1** `ChallanCheck.tsx:481`: "As shown on the e-Challan site on ..." also stands under our own sentences (payable, verify, nothing read). Show it only with `payment_text`; otherwise "Checked on ...".
- **N-2** `challan_site.py:280-290`: a pop-up whose message is only in its title gives no text and costs 3 s. If the text is empty, use the title unless it is just "Challan Status".
- **N-3** `challan_site.py:788`: a message over 500 letters is cut without a sign. End it with "…".
- **N-4** `backend/app/workers/challan_runner.py:356`: other fields are cut to the column's size here, but `payment_text` relies on the provider. Add `[:500]`, so that one long text can never fail the saving of a whole check.

## What is fine

- In the row, only the status button can be pressed: verify, the tick box and a "Pay Now" button with the status class are refused, and this is checked again at the moment of the click.
- A Playwright error while reading a message stays inside that row; it does not fail the check.
- New tabs: they are closed after the messages are read, the request guard covers them (it is set on the whole browser context), and the check's own page is kept.
- Site text is read as plain text and shown by React as text, so no HTML from the site can run. The link has a fixed address and `rel="noopener noreferrer"`.
- The migration follows the only head, adds two nullable columns, and the constraint allows null, so old checks stay valid. By reading, downgrade is correct.
- The contract only adds two optional fields and one enum; the models have the same fields and required list, and `schema.d.ts` matches.
- Focus goes to "Back to the challans" and returns to the same row's Pay Challan button, separate from the picture button. Each button's name includes the challan number.
- "Do not pay again" for an unconfirmed payment is the right warning.

## Resolution (owner, 2026-12-24)

- **B-1 fixed.** A pop-up is closed only with a button that says exactly OK or Close, else the X, else Escape. Tested with a "Proceed to Pay" button. On the live site the button said OK on all four challans.
- **B-2 fixed.** After one message that does not come, no other row is asked; a late pop-up is waited for briefly and closed. While pictures are read, only a "no record" pop-up means "no pictures"; any other is closed. Tested with a message that comes after the wait and one that comes later still.
- **S-1 fixed** with B-1, and tested. **S-2 fixed:** the row must contain the challan number.
- **S-3 fixed:** the time for messages is now 8 s instead of 20 s.
- **S-4 fixed:** an unread message is said to be unread.
- **N-1 to N-4 fixed.**
- Open: rows that can be paid online, and rows with "Verify", were seen only in the site's page code, not live.
