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
