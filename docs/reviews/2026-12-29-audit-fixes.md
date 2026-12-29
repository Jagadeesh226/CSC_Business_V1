# Review: fixes after the audit of 29 December 2026 (Round 31)

Branches: `owner/round-31-audit-fixes`, `feat/backend-audit-fixes`, `feat/frontend-audit-fixes`. Built on Round 30
(`owner/round-30-export-category`).

## What was asked

The owner had the whole application checked on the trial site for "any bugs, any issues, something not proper", and asked for
everything found to be fixed. All rules that are new or changed are in `docs/contracts/decisions.md`, section 27.

## Fixed, and how it was checked again

Each problem was first shown to happen, then fixed, then tried again the same way.

| Problem | Before | Now |
|---|---|---|
| Five people open a page full of pictures together | Stopped for 30 seconds, then errors | 5, 15 and 30 people: all answered within 0.4, 0.6 and 1.0 second |
| Strangers could send files of any size | 40 MB taken in full on several addresses | Refused on every address: at once when the size is announced, otherwise at the limit |
| Cancelling a paid job | No warning, not listed anywhere | The amount is named before and after, and the job is in "Money to give back" until the payment is voided |
| Vehicle dates with nobody responsible | Nobody was told | Every active admin is told; also when the responsible person has left |
| Overdue job without any remark | Nobody was told | One notice for each due date |
| Year typed with two digits | Saved as the year 26 | Completed in the box (27 becomes 2027); the server refuses years outside the range |
| One UPI transaction ID on two payments | Taken silently | Asked about, naming the receipt and the job; can be recorded all the same |
| Phone: New Job button over "Create job" | 64 % of the button could be pressed | 100 % (360 x 740) |
| New job text when the session ends | Lost | Kept in memory for the same person only |
| Second tab after somebody else signed in | Still showed the first person | Signs out, then shows the new person |
| Dates over two lines | On many tables | 22 pages at 360, 768, 1024 and 1280 px: no broken date, no page wider than the screen |
| Half a picture as a document | Accepted | Refused with what to do |
| Vehicles, Download Excel | Ignored the category | Follows it |
| Jobs | No department filter | Department filter |
| Background work page | Watched two of the four daily tasks | All four |
| Browser tabs | All had the same name | Each has the name of its page |
| Packages with published security notices | 14 in the screens, 3 updated on the server | 0 reported in the screens |

## Found and fixed during the review

- `body_limit.py`: the new limit of ten files at the same time counted everybody together. A stranger who kept ten slow uploads
  open would have stopped all uploads of the shop. It counts for each address now. The new test fails with the old count.
- The date fix had missed the profit report, the customer page, receipts and the Background work page at phone width.
- "Create job" was at the end of a long form, so on a phone it came into view only far down. It stays at the bottom of the
  screen from the start.

## Existing tests whose rule changed on purpose

No test was removed, skipped or made easier. These tested the old rule:

| Test | Old rule | New rule |
|---|---|---|
| `test_unassigned_vehicles_notify_no_one` | Nobody is told | `..._notify_the_admins` |
| `test_inactive_employees_are_not_notified` | Nobody is told | The admins are told, the employee is not |
| `test_assigning_a_vehicle_later...` | Nobody before the assignment | The admins before, only the new person after |
| `test_nobody_to_tell_means_no_reminder` | No reminder without a responsible person | Kept, for when there is no active admin either |
| Daily jobs in `test_ops_monitoring.py`, `test_phase5_flows.py` | Two daily tasks | Four |
| `CancelledJob`, `Payments`, `Shortcuts` (screens) | Old wording and body | "Money to give back", `allow_used_reference: false` |

## Contract

Only additions: `category_id` on `GET /jobs`, `allow_used_reference` on a new payment, `reference_used` in its `409`. Nothing is
removed or renamed. One meaning is wider: `payment=overpaid` now also lists cancelled jobs with money received. No database
change.

## Known limits

- There is no refund record. When the shop keeps the money of a cancelled job (a cancellation charge), the job stays in "Money to
  give back" until an admin voids the payment.
- Card codes are not compared, because they are short and can repeat.
- Pillow has one published notice without a fixed version. It is about a feature the application does not use.
- An attack from very many addresses at once is not something the application itself can stop.
- Everything was tried with invented data. The live site is unchanged.
