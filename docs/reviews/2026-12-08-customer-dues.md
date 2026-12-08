# Review: Customer dues, balance_due and billing report

- Contract branch: `owner/contract-customer-dues`, commit `d2db379`
- Backend branch: `feat/backend-customer-dues`, commit `79c540a`
- Frontend branch: `feat/frontend-customer-dues`. At review time it holds only the contract commit `d2db379`. No frontend code to review yet.
- Base: `origin/main` at `244e89c` (merge base of both branches)
- Owner rules checked against: 8 Dec 2026. A balance is fees minus non-voided payments, as on the job page. Dues: any status except cancelled, balance above zero. Admins see all; employees see only jobs they are actively assigned to. Billing report: jobs created in the period (Asia/Kolkata days), cancelled left out. Received is paid so far on those jobs; pending is the sum of max(balance, 0). Admin only. Report views are not audited.
- Reviewer: independent review agent. Static reading of both branches. The generated OpenAPI of the backend branch was compared with the contract. No backend tests run, because the test databases were in use by another run.

## Summary

The backend does what the owner asked.

- One SQL definition of a job's money is used everywhere. `job_repository.money_columns()` returns the same correlated subqueries the job list's payment filter uses: active fees (`deleted_at IS NULL`) and payments with `status = 'received'`. These match `payment_repository.totals_for_jobs`, which feeds the job page's payment summary. Each sum is its own scalar subquery, so there is no fees × payments fan-out.
- Dues: `status != 'cancelled'` and `fees > paid`. Completed jobs count. Overpaid and no-fee jobs do not, and an overpaid job does not lower another job's due. Each due job is passed through the same `summarize()` as the job page.
- Record-level access: one helper, `dues_visible_to`, decides. Admin sees all. An employee sees only jobs with an active assignment (`job_repository.visible_to`, the same condition the job list uses). It is applied in GET /dues (page, totals and per-job list), `balance_due` on the customer list, customer detail, PATCH response, and both duplicate-summary paths of POST /customers. I found no path where an employee sees money from a job they are not on.
- Search and `customer_id` only narrow the customer set. They are applied after the visibility filter on jobs, so they cannot widen it. A `customer_id` the viewer has no dues for returns an empty 200, not 404, so it does not reveal whether the customer exists.
- Paging: count and total come from the same joined set and conditions as the page. Order is total due desc, then name, then id, so it is stable.
- No N+1. The customer list adds one query per page. GET /dues makes three queries per page.
- Billing: day boundaries use the same `_start()` and `timezone(Asia/Kolkata, ...)` as the collections report. Admin only through `AdminUser`. No audit write.
- Masking: dues show only `phone_masked`, from the same `mask_phone` as the customer list. No Aadhaar, PAN, chassis or engine fields are returned.
- Contract: additive only (465 lines added, 0 removed). The backend's `app.openapi()` equals the contract branch's `openapi.json` exactly.
- Permission matrix: GET /dues is STAFF and listed as open to employees; GET /reports/billing is ADMIN and listed as must-be-admin.

No blocking findings. Three substantive ones:
- **S-1:** billed is not received + pending when a job is overpaid. The owner expects it to add up. The note does not say it will not, and the response has no figure to explain the gap.
- **S-2:** `viewer=None` means "admin" in the new balance code. Today every caller passes a viewer, but the default fails open.
- **S-3:** several access paths the owner cares about have correct code but no test.

## Findings

### Blocking

None.

### Substantive

**S-1: Billed does not equal received + pending when a job is overpaid** (backend `repositories/report_repository.py:54-90` `billing_by_day`, `:81` `greatest(balance, 0)`; `schemas/report.py:64-71` `BILLING_NOTE`; test `tests/test_dues.py:360-395` `test_billing_today`)

Pending is the sum of max(fees − paid, 0), as the owner asked. Received is the full amount paid. So:

billed = received + pending − overpaid, where overpaid = sum of max(paid − fees, 0).

Whenever a job in the period is overpaid, received + pending is larger than billed.

Scenario (the backend's own test):
1. Four jobs today: 450 (paid 200), 300 (paid 300), 100 paid 100 then fee cut to 60 (overpaid by 40), 250 (payment voided), plus a completed 100 job.
2. Report: billed 1160, received 600, pending 600.
3. 600 + 600 = 1200. The owner sees a 40 gap with no line explaining it.

An overpaid job is common in this flow: the fee is cut or a fee is removed after the customer paid, and the refund is handled outside the CRM.

The note says "a job paid more than its fees adds nothing to pending". That is true, but it does not say the three numbers will not add up, and there is no figure the UI can show for the 40. The frontend card is not written yet, so I could not check its wording.

Fix direction (owner to choose):
- Preferred: add an optional `overpaid` figure (total and per day) to `BillingReport` and `BillingDay`, so the card can show "Paid in excess: 40" and billed = received + pending − overpaid holds visibly. This needs a contract change.
- Or, with no contract change: add one sentence to `BILLING_NOTE`, for example "When a job is paid more than its fees, received plus pending is more than billed by that extra amount." The frontend card should show the note.
- Add a test asserting the relation on the mixed case, so it stays explained.

**S-2: A missing viewer gets admin-level balances** (backend `services/customer_service.py:51-54` `dues_visible_to`, `:121-122` `get_customer(..., viewer=None)`, `:130-136` `list_customers(..., viewer=None)`)

`dues_visible_to(None)` returns None, which the repository reads as "no visibility filter". `get_customer` and `list_customers` default `viewer` to None.

Scenario: a later caller (a worker, an export, a new route) calls `customer_service.get_customer(db, id)` without a viewer and returns the result to an employee. `balance_due` then includes every job of the customer, not only theirs. Nothing fails, and no test catches it.

Today the only callers are the routes, and they all pass the user. So this is latent, not a live leak. But this is money and record-level access, and the safe default is cheap.

Fix direction:
- Make `viewer` a required argument in `get_customer`, `list_customers` and `dues_visible_to`.
- Or treat None as "sees nothing": return `{}` from `_balances` when there is no viewer.

**S-3: Access paths with correct code but no test** (backend `tests/test_dues.py`; `services/customer_service.py:180`, `:208`, PATCH via `_read`)

`test_employees_see_only_dues_on_their_jobs` covers GET /dues, customer detail and the customer list. Not covered:
- POST /customers by an employee that hits the duplicate check: the 409 `duplicates` and the 201 `possible_duplicates` should show only the employee's dues. If someone changes `actor` to None there, admin totals leak and nothing fails.
- PATCH /customers/{id} by an employee: the response's `balance_due`.
- GET /dues by an employee with a registration-number search for a vehicle they may not see.
- A job with one soft-deleted fee and one active fee (today only "all fees deleted" is tested).
- GET /reports/billing writes no audit row (only GET /dues is tested).

Fix direction: add these tests. For each access test, check it fails when the visibility argument is dropped.

### Notes

**N-1: Each dues request computes money for every open job, three times** (backend `repositories/dues_repository.py:14-41` `_due_jobs`, `:60-85` `list_debtors`, `:88-103` `due_jobs_for_customers`)

`list_debtors` runs the count/total query and the page query. Both evaluate fees and paid for every non-cancelled job, then filter `fees > paid`. `due_jobs_for_customers` does it again for the page's customers. The subqueries use the `job_id` indexes on `job_fees` and `payments`, so this is fine at a centre's volume (a few thousand jobs a year). Completed jobs stay in the scan forever. If the page ever gets slow, compute the per-job money once in a CTE for both count and page. No action now.

The billing query filters `jobs.created_at`, which has no index. A full scan of `jobs` per report view is fine at this size.

**N-2: The page and its job lists are two snapshots** (backend `services/dues_service.py:46-55`)

`list_debtors` and `due_jobs_for_customers` are separate statements under READ COMMITTED. If a payment lands between them, a customer can show `total_due` 250 with an empty or shorter `jobs` list. It is rare and fixes itself on reload. Optional: compute each customer's total and count from the job rows of the page, or run both in one query.

**N-3: `total` and `customer_count` are always equal** (backend `schemas/dues.py:57-66`)

Both are the number of matching customers. That is fine and matches the contract. Worth one comment so a later change does not make them drift.

**N-4: `by_day` leaves out days with no jobs** (backend `services/report_service.py` `billing`)

Same as the collections report. The frontend should not assume one row per day in the range.

**N-5: A past period's billing changes later** (backend `schemas/report.py:64-71`)

Billed uses fees as they are now; received counts later payments; a job cancelled later drops out entirely. The note covers the first two. Consider adding "a job cancelled later is no longer counted", so the owner is not surprised when last month's total falls.

**N-6: Frontend not reviewed**

`feat/frontend-customer-dues` contains only the contract commit. The dues button, per-row eye, customer detail section and billing card need a follow-up review. Things to check then: the billing card shows the note (S-1); an employee sees no hint that other jobs exist; `balance_due` "0.00" shows as nothing owed, not as an error.

## What I verified

- `git fetch`; both branches compared with `origin/main` at `244e89c`, which is their merge base.
- Contract diff is additions only: `BillingDay`, `BillingReport`, `CustomerDues`, `DueJob`, `DuesListResponse`, optional `balance_due` (default "0.00") on `CustomerRead` and `CustomerSummary`, and the two GET routes. No field, route or status code removed or renamed. IDs are integers.
- The backend branch's `app.openapi()` equals the contract branch's `openapi.json` (whole document). Checked by importing the app from an extracted copy of the branch with the main checkout's virtualenv; no database used.
- Money: `money_columns()` is the same pair of subqueries as `payment_condition`; both match `totals_for_jobs` (active fees, received payments). Payment status is only `received` or `voided` (check constraint). Fee amounts are `Numeric(12, 2)`, non-negative, so SQL sums are exact and the `quantize` calls do not change values.
- Visibility: `job_repository.visible_to` is `_actively_assigned`, the employee filter of the job list. Assignments end only on explicit removal or bulk removal, not on completion, so an employee keeps dues on completed jobs they worked on.
- Every place `CustomerRead` or `CustomerSummary` is built goes through `_summary` or `_read` with the viewer, except the new customer in `CustomerCreated`, which has no jobs.
- Day boundaries: `billing_by_day` uses `_start()` (aware midnight in Asia/Kolkata) for the range and `timezone(Asia/Kolkata, created_at)` for the day, like `payment_totals`. The backend test checks 23:59 and 00:00 India time.
- Permission matrix entries and the owner-rule lists were updated for both routes.
- Not run: backend tests and `scripts/check.sh` (the test databases were in use). No frontend checks: no frontend code on the branch yet.

## Round 2: backend fixes and frontend

- Backend fix commit: `c5d32cd` on `feat/backend-customer-dues`
- Contract fix commit: `dccc779` on `owner/contract-customer-dues`
- Frontend: `feat/frontend-customer-dues` at `08a910d` (commits `3a51db6`, `7992e87` merge of the contract, `08a910d`), diffed against `244e89c`, the parent of `d2db379`
- Static reading of the backend. No backend tests run (the test database was in use). Frontend tests, lint and type check run on an extracted copy of `08a910d`.

### Summary

All backend findings that needed action are resolved. The contract change is additive. The frontend matches the contract, shows money only through `formatMoney`, never calls the billing report for employees, and shows only masked phones. No blocking findings. One should-fix (a test gap) and seven notes.

### Backend fixes: status

| Finding | Status | Evidence |
|---|---|---|
| S-1 billed ≠ received + pending | Resolved | `report_repository.py` `billing_by_day` adds `sum(greatest(-balance, 0))` as `overpaid`, per day; the report sums it. `BillingReport.overpaid` and `BillingDay.overpaid` added (contract `dccc779`, required in responses only). The note now says "Billed = received + pending − overpaid." `tests/test_dues.py:358` `assert_billing_adds_up` checks the relation for the period and every day, and that pending and overpaid are never negative. Used in `test_billing_today` (overpaid 40), the overpaid-only test (70) and `:487`, a two-day case with one normal and one overpaid day. |
| S-2 missing viewer means admin | Resolved | `customer_service.py`: `dues_visible_to`, `_balances`, `_read`, `search_filters` take `User`, not `User \| None`. `get_customer(..., *, viewer: User)` and `list_customers(..., viewer: User)` are keyword-only with no default, so a call without a viewer fails with a TypeError. The only callers are the customer routes and `dues_service`, and they all pass the user. |
| S-3 untested access paths | Resolved | `:543` employee 409 and 201 duplicate summaries show 200, admin sees 500, new customer 0.00. `:562` PATCH response 200 vs 500. `:573` registration search for a vehicle the employee cannot see returns nothing (precondition checked: the vehicle is 404 for them), while their due still shows. `:606` one deleted fee and one active fee: dues, job page, `balance_due` and billing all show 75 billed, 50 owed. `:522` billing writes no audit row. Each access test would fail if the viewer were replaced by an admin, because the expected amounts differ (200 vs 500). |
| N-3 `total` = `customer_count` | Resolved | Comments in `schemas/dues.py` and `dues_service.py`. |
| N-5 past periods change | Resolved | The note now says "Later fee changes, payments or cancellations change past periods." |
| N-1, N-2, N-4 | No change | No action needed, as before. The frontend handles an empty `by_day`. |

The backend's generated `app.openapi()` again equals the contract at `dccc779` exactly. The frontend branch's `docs/contracts/openapi.json` is byte-identical to `dccc779`.

### Frontend: what it does

- Customers page: a "Pending payments" button with the count and total (from `GET /dues?page_size=1`). It opens a dialog with search, paging, one section per customer (name linked, masked phone, total) and a jobs table (job linked, service, date, fees, paid, balance).
- Customer list: a Balance column. Only rows with a balance above zero show "₹… due" and an eye button. The eye opens a row below with that customer's due jobs (`GET /dues?customer_id=`).
- Customer detail: a "Balance due" section with the total and the due jobs, shown only when `balance_due` is above zero. No `/dues` call when it is zero (tested).
- Reports: a "Billed vs received" card under Collections, using the same applied dates. It shows billed, received, pending, and overpaid only when above zero, a per-day table (Overpaid column only when a day has some), and the server's note.

### Frontend: checks against the request

- **Contract:** `src/api/schema.d.ts` is byte-identical to what `openapi-typescript` generates from `dccc779`. The new types (`DueJob`, `CustomerDues`, `DuesListResponse`, `BillingReport`) come from it. Query parameters used (`page`, `page_size`, `search`, `customer_id`, `date_from`, `date_to`) are all in the contract.
- **Money:** every amount goes through `formatMoney`, which returns "-" for a missing or non-numeric value, never "NaN". Visibility decisions use `hasBalance`, which treats a non-numeric value as no balance. Nothing does arithmetic on money in the browser; all figures come from the server.
- **Billing for employees:** `ReportsPage` renders `CollectionsSection` (and so `BillingCard`) only when `me.role === 'admin'`, after `me` has loaded. The existing employee test now also checks that no `billing` URL is fetched.
- **Private data:** only `phone_masked` is shown. No Aadhaar, PAN, chassis or engine data. The dues dialog and rows show names and job numbers, as the customer and job lists already do.
- **Dialog and eye:** the existing `Dialog` makes the page inert, keeps Tab inside, closes on Escape and returns focus to the button. The trigger has `aria-haspopup="dialog"`. Each customer is a labelled region. The tables have hidden captions and `scope="col"`. The eye button has a per-customer `aria-label` and `aria-expanded`, and the SVG is `aria-hidden`. Pagination is the shared component with its own label. Typing in search resets to page 1.
- **Stubs vs real shapes:** the dues and billing stubs have every required field of the contract with the right types. In the overpaid stub, 7500 = 4300 + 3500 − 300, so it is a shape the server can return. Two harmless differences: see R2-N1.
- **Would the tests catch a wrong value:** for billing, yes. The summary line and each day's cells are compared as exact strings in order, with distinct values (3500 pending, 300 overpaid). Swapping pending and overpaid, hiding overpaid, or showing it at 0 all fail. For dues, only partly: see R2-SF1.

### Blocking

None.

### Should-fix

**R2-SF1: The dues tests do not check which column a value is in** (frontend `src/pages/Dues.test.tsx:54` "opens a dialog listing…", `:102` "renders the 450 fee with 200 paid as 250 due")

Both tests look for "₹450.00", "₹200.00" and "₹250.00" anywhere in the row (`getByText`, `toContain`). If `DueJobsTable` put `paid` under Balance and `balance` under Paid, both tests would still pass.

Fix direction: compare the row's cells in order, as `Reports.test.tsx` already does, for example `['JOB-0021', 'RC renewal', '05-12-2026', '₹450.00', '₹200.00', '₹250.00']`.

### Notes

**R2-N1: Two stub details differ from the server** (frontend `src/pages/Dues.test.tsx:24-33`, `src/test/fixtures.ts:21`)

- `phone_masked: 'XXXXXX3210'`. The server's `mask_phone` returns `'******3210'`. The `X` form comes from the existing shared fixture, so this is not new. Using the real form would let a test catch a UI that re-masks or reformats the value.
- The `dues()` helper sets `total_due: '1250.00'` for a single customer owing 250. Harmless, because only the button test reads it, and it passes explicit values.

**R2-N2: The dialog's search hint leaves out registration numbers** (frontend `src/components/PendingPayments.tsx:51`)

The hint says "Customer name or mobile number." The server also finds customers by vehicle registration, as the contract describes. Suggest "Name, mobile number or vehicle number."

**R2-N3: A page that runs past the end says nobody owes anything** (frontend `src/components/PendingPayments.tsx:40`, `:67`)

On page 2 of the dialog, if a payment elsewhere drops the list to one page, the next fetch returns no items. The dialog then says "Nobody has a payment pending." while the pager says "Page 2 of 1". Rare. Fix: when `page > total_pages` and `total_pages > 0`, go back to the last page.

**R2-N4: Money views are not invalidated after a payment, fee change or cancel** (frontend `components/PaymentsPanel.tsx:88-90`, `FeesPanel.tsx:63-64`, `StatusPanel.tsx:38-39`)

These invalidate `['job', id]` and `['jobs']`, but not `['dues']`, `['customers']`, `['customer', id]` or `['reports', 'billing']`. Today this is fine: those views are on other pages, and the default `staleTime` of 0 refetches them when the page mounts. If a dues view and a payment form are ever on one page, add the invalidations.

**R2-N5: The eye button could point to the row it opens** (frontend `src/pages/CustomersPage.tsx:121`)

`aria-expanded` is there, so screen readers hear "expanded" and "collapsed". Optional: add `aria-controls` with an id on the expanded row. The label could also change to "Hide pending payment for …" when open.

**R2-N6: The Pending payments button computes all dues on every customers page view**

`GET /dues?page_size=1` still runs the full count and total (backend N-1). Fine at this size. Worth knowing if the customers page ever feels slow.

**R2-N7: The overpaid comments name only one cause** (backend `schemas/report.py:81`, `:95`, and the note)

They say "after a fee was lowered". A deleted fee does the same. Optional wording: "after a fee was lowered or removed".

### What I verified in round 2

- `git fetch`; `79c540a..c5d32cd` and `d2db379..dccc779` read in full. The frontend diff is against `244e89c`.
- Backend: every caller of `get_customer`, `list_customers`, `search_filters` and `dues_visible_to` passes a `User`. The `overpaid` SQL mirrors the pending SQL and uses the same subquery, so billed = received + pending − overpaid holds exactly for each job, and so for each day and the period.
- `app.openapi()` of an extracted `c5d32cd` equals the contract at `dccc779` (main checkout's virtualenv, no database).
- Frontend on an extracted copy of `08a910d`, using the main checkout's `node_modules`: `vitest run` 32 files, 534 tests passed. `eslint .` passed. `tsc -b` printed only the 16 known "Cannot find type definition file for '<name> 3'" errors, from stray iCloud duplicate folders in the shared `node_modules/@types`; none in `src/`.
- `src/api/schema.d.ts` is byte-identical to `openapi-typescript` output for `dccc779`. `openapi-typescript` is not in the main checkout's `node_modules`, so `npx` fetched it from the npm registry into its cache for this one check. Nothing was added to the project.
- Not run: backend tests and `scripts/check.sh` (the test database was in use).

## Resolution

Final commits:

| Branch | Commit |
|---|---|
| owner/contract-customer-dues | dccc779 |
| feat/backend-customer-dues | c5d32cd |
| feat/frontend-customer-dues | e46a066 |

### Round 1 findings

- **S-1:** fixed in c5d32cd and dccc779. `overpaid` was added to the report and to each day, so billed = received + pending − overpaid. The frontend shows it only when it is above zero (08a910d).
- **S-2:** fixed in c5d32cd. `viewer` is now required.
- **S-3:** fixed in c5d32cd with the tests listed in round 2.
- **N-3:** fixed with comments.
- **N-5:** fixed by the note text.
- **N-6:** the frontend was reviewed in round 2.
- **N-1, N-2, N-4:** accepted. The sizes are small, and the frontend does not assume one row per day.

### Round 2 findings

- **R2-SF1:** fixed in e46a066. The dues tests now compare each row's cells in order. Swapping Paid and Balance makes 2 tests fail.
- **R2-N1:** fixed. The stub phones now use the server format.
- **R2-N2:** fixed. The search hint now mentions vehicle numbers.
- **R2-N3:** fixed. The dialog moves back to the last page, and a test covers it.
- **R2-N5:** fixed. The eye button has `aria-controls` and a Hide label when open.
- **R2-N4, R2-N6, R2-N7:** accepted as they are.

### Combined checks

Run on main with all three branches merged, in a worktree outside the Desktop:

| Check | Result |
|---|---|
| Backend | 1644 passed, contract in sync |
| Frontend | 535 passed |
| e2e | passed |

### Trial browser check (8 Dec 2026, Chromium)

| Screen | Seen |
|---|---|
| Customers | "Pending payments: 2 customers, ₹450.00"; the dialog lists customers and their jobs; the row eye expands; Escape closes the dialog |
| Customer page | "Balance due" section |
| Reports | "Billed ₹1,465.00 · Received ₹1,015.00 · Pending ₹450.00", the per-day table and the note |
