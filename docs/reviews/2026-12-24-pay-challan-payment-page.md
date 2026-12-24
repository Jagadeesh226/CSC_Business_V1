# Review: going on to the payment page for a challan

- Reviewed: `60a5317..1d8d220` (backend, contract, frontend)
- Reviewer: review agent, 2026-12-24
- Verdict: **not ready to merge.** Three blocking findings, all about starting a payment twice or saying wrongly that none was started. The fixes are small. No path was found that contests a challan, types a CAPTCHA or makes a final payment, or that ticks a different challan.

## Checks actually run

| Check | Result |
|---|---|
| `pytest tests/test_challan_site.py --noconftest -k "payment or goes_up or ticked"` | PASS: 16 |
| `vitest run src/components/ChallanCheck.test.tsx` | PASS: 30 |
| Throwaway script: the real `ChallanRunner._pay` with a stub database and page | B-1 and B-2 reproduced |
| Throwaway script: Playwright `locator.count()` on a page whose script never ends, default timeout 3 s | Still not back after 25 s (S-2) |
| Database tests, the migration itself, lint, contract regeneration | **Not run** (database tests as instructed) |

B-3, S-1, S-3 and the nits come from reading the code. No government site was opened. Paths: `challan_runner.py` is in `backend/app/workers/`, `challan_pay.py` in `backend/app/services/integration/`, `challan_service.py` in `backend/app/services/`.

## Blocking

### B-1 After a failed save, the person is told "The payment was not started" although it was
`challan_runner.py:206-209, 223`. The held page is removed and used before the result is saved. If `_save_payment` raises, the row stays `starting`. The next step finds it again, finds no page, and saves `PAYMENT_PAGE_GONE`.
- Scenario: Pay Now was pressed and the Goa page was reached, then the database connection drops for a moment. Reproduced: Pay Now pressed once, final state `failed`, "The payment was not started: the site's page is no longer open". The e-Challan number is lost. A failed payment is not reused, so a new check can start a second one.
- Fix: record in the database, before touching the page, that the runner took this payment (for example `claimed_at`). A taken payment without a page must get `PAYMENT_INTERRUPTED`, never "not started". Also retry the save a few times with the result kept in memory. Test with a save that fails once.

### B-2 Pay Now is pressed for a payment that was already ended as failed
`challan_runner.py:198-212`. `todo` is read once and its status is not checked again before each payment. One payment can take minutes, and any API poll ends payments older than 4 minutes (`challan_service.py:53`).
- Scenario: two or three payments wait together. While the first runs, a later one passes 4 minutes and its employee is told it failed. The runner then presses Pay Now for it anyway, and `_save_payment` throws the result away (`:236`). Reproduced: the second challan was pressed while its row was `failed`. The site now has a started payment that nobody has a link for. With a second worker, a new check can start another at the same time.
- Related: a single payment picked up at 3:50 is ended while it runs, and its late success is thrown away too.
- Fix: just before each payment, lock its row, check it is still `starting` and young enough, and mark it taken (the same column as B-1). Count the deadline for a taken payment from that moment. Test both cases.

### B-3 A second, older list can start the same challan again after a failure
`backend/app/repositories/challan_repository.py:115-127`, used at `challan_service.py:363`. Payments from another check are reused only when `starting` or `ready`. Failed ones are ignored, including those that failed after Pay Now.
- Scenario: two employees each check the same vehicle within 5 minutes, so two pages are held. The first payment fails after Pay Now ("may have recorded a payment as started ... check again before trying again"). The second employee's list was read before that, yet Accept works and Pay Now is pressed again from the old page. Whether the site refuses it is unknown.
- Fix: refuse with `PAYMENT_TOO_LATE` when any payment for this vehicle and challan number was created after this check's `finished_at` and failed after being taken. A check made after the failure stays allowed. Test it.

## Should fix

### S-1 Payments can hold up the only runner thread longer than the other limits allow
`challan_runner.py:149, 204`. All waiting payments run one after another, before new checks and CAPTCHA answers. Each has two waits of 45 s plus many steps of up to 10 s; the worst case for one is near 4 minutes.
- Scenario: the site is slow and two payments take about 100 s each. A new check waits more than `START_TIMEOUT` (3 minutes) and fails with "Ask the admin to check that the background worker is running", which is untrue. With three, typed CAPTCHA answers can pass the 6-minute `CHECKING_DEADLINE`. One very slow payment can also reach `STALL_SECONDS` (240 s), after which the leases of all open checks run out. The comment "longer than all its steps" at `challan_service.py:53` leaves no room for waiting in the queue.
- Fix: run at most one payment per `step()`. Give `prepare_payment` one overall limit (about 120 s) and report progress between its pages.

### S-2 Some page calls have no time limit
`challan_pay.py:164, 167, 203`. `locator.count()` and `all_text_contents()` ignore the default timeout, so the 45 s limit in `_wait` is not checked while they hang. This breaks the rule at the top of `challan_site.py` ("Every call into the page has a time limit").
- Scenario: a script on the gateway or Goa page blocks. The runner hangs until the 10-minute watchdog stops the worker, and every open check is interrupted.
- Fix: use `session._poll` or `page.wait_for_function` with a timeout. The sites' script rules (CSP) must be respected, as the fixtures do. Otherwise use `locator.wait_for(timeout=...)` with short slices. Add a fixture page that blocks.

### S-3 The "Preparing the payment page" spinner can stay forever
`frontend/src/components/ChallanCheck.tsx:485-491, 498`. `q.error` is never looked at and there is no give-up time, unlike the check itself.
- Scenario: the employee loses access to the vehicle (404), or the API stays down. The last data says `starting`, so the spinner stays and the server is asked every 1.5 s without end.
- Fix: on a 4xx answer, or after about 5 minutes, stop and show "The payment page was not ready. The site may have recorded a payment as started. Check the challans again." Do not say that nothing was started. Test a poll that fails once (recovers) and one that keeps failing.

## Nits

- **N-1** `challan_pay.py:197`: only the pop-up's title is passed on. On this site the title can be just "Challan Status" with the reason in `.swal2-html-container` (see `_STATUS_TEXT_JS`), so the employee may read `The site says: "Challan Status"`. Use title and text, and add that to the `pay-refused` fixture.
- **N-2** `challan_runner.py:267`: a page with a payment just accepted can be closed to make room for a new check, if the request arrives between `_pay` and `_start_new`. The message is true, but the employee must start over. Skip pages that have a `starting` payment.
- **N-3** `challan_runner.py:353-357`: the page is held even when `_finish` finds the check already ended or fails to save. It can never be used and stays open for 5 minutes. Hold it only after a successful save.
- **N-4** `challan_runner.py:477-488`: on a normal worker stop, waiting payments stay `starting` until the 4 minutes are over. End them at once, as is done for open checks.
- **N-5** `challan_service.py:363-367`: a reused payment is returned without comparing amounts. If the new list shows another amount, the dialog shows both. Say so, or refuse.
- **N-6** `ChallanCheck.tsx:498`: after a network error the text says "Please try again", but the only button is "Check the challans again". Asking again is safe here, so offer it.
- **N-7** `challan_service.py:380`: only the request is audited. Recording `ready` or `failed` too would show later whether Pay Now was reached.

## Looked at and found in order

- Only the row whose cell equals the challan number is ticked, all others are cleared, and exactly one tick is required. The amount is compared on both payment pages.
- A double click, or a second request while one is `starting` or `ready`, gives the same payment (start lock plus unique `item_id`).
- The contest question is never answered, browser questions are dismissed, and nothing on the Goa page is typed or pressed.
- The Goa address is checked by exact host and https in the backend, and by origin in the frontend, so there is no open redirect.
- Both routes check access to the vehicle and that the item belongs to the check. Others get 404.
- Held pages count towards the page limit when a new check opens and never block it. They are closed after 5 minutes and at shutdown.
- By reading: the migration matches the model, follows the single previous head, and can be undone.
- "Check the challans again" clears the old view, so an old item is never combined with a new check. Going back and in again keeps the payment.

## Not verifiable here

- Whether the Goa address opens in a different browser without the worker's cookies. The dialog has the empty page as a fallback.
- Whether the site shows a "please wait" pop-up after Pay Now. `_wait` would take it for a refusal and give up after the payment was started.

## Resolution (owner, 24 Dec 2026)

All findings are fixed, each with a test unless noted.

- **B-1** `taken_at` is saved before the page is touched. The result is kept in memory until it is saved, and a taken payment is only ever reported as possibly started.
- **B-2** The row is locked and re-read right before each payment. The time limit runs separately for waiting and for the steps, and a late success is kept.
- **B-3** A list from a check that began before a taken payment failed is refused (409).
- **S-1** One payment per step, 100 s for moving through all its pages. The 100 s limit has no test of its own.
- **S-2** All waits use timed calls; tested with a page that blocks.
- **S-3** The screen stops on a 4xx or after 8.5 minutes with a "may have been started" message.
- **N-1** to **N-7** Fixed as suggested. A pop-up without a button counts as "please wait". N-3 has no test of its own.

Still to be seen on the live site: whether the Goa link opens in the employee's browser (the number and amount are shown for typing them in), and whether paying there returns normally to the e-Challan site.
