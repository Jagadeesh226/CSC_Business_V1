# Review: only Cash, UPI and Card (Round 17)

- Backend: `feat/backend-payment-types`
- Frontend: `feat/frontend-payment-types`
- Contract: `owner/contract-payment-types`
- Base: `main` (da87473)
- Reviewer: the agent that built it, 2026-12-25. There was no second reviewer.

## What was asked, and where it is

| Asked | Where |
|---|---|
| Only Cash, UPI and Card as payment types | The Method box of "Record payment", and the Type filter of the Payments page |
| | The server refuses any other type for a new payment (422) |

## Decisions

- Bank transfer, Cheque and Other can still be read. A payment saved with one of them keeps its type in lists, receipts, PDFs and reports. Changing old records would falsify the accounts.
- The database is unchanged, so there is no migration.
- In the contract, a new payment's `method` is now `NewPaymentMethod` (three values). `PaymentMethod` (six values) stays for reading and for the list filter.

## Findings

**P-1. An unconfirmed payment kept in the browser could have an old type.** After an unclear answer the page keeps the attempt, with its key, for up to a day. With a type that is no longer offered, the box would have looked like "Cash" while sending the old type. It is now really cash, with the same key, so the server answers if the payment was already recorded and nothing is taken twice. Fixed, with a test.

## Tests changed

The tests of the cheque, bank transfer and "other" reference rules were removed together with those rules. New ones check that the server refuses these three types, that the page offers exactly three, and that old payments still show.
