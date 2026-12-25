# Review: receipt heading, document search, no Tab button (Round 18)

- Backend: `feat/backend-receipt-heading`
- Frontend: `feat/frontend-tab-search-receipt`
- Contract and deploy guide: `owner/contract-receipt-heading`
- Base: `owner/round-17-payment-types`
- Reviewer: the agent that built it, 2026-12-25. There was no second reviewer.

## What was asked, and where it is

| Asked | Where |
|---|---|
| "Tab to use" is still a button under the follow-up remark; remove it everywhere | `SuggestBox`: one component serves every box with suggestions, so it is gone from all of them on a computer |
| A search in "Save this document as" for a new customer | `DocumentTypeCombobox`: type to search, or open the list |
| Receipt: TS COMPUTERS on top, nothing else there, no "PAYMENT RECEIPT" | `receipt_pdf.py`, setting `receipt_heading` |
| Receipt: no job number, no time in the date | `receipt_pdf.py` |

## Decisions

- Phones and touch tablets have no Tab key. They keep a small "Use" button; without it nobody could take a suggestion there.
- DUPLICATE COPY and CANCELLED stay, because a reprint or a cancelled receipt must not pass as a new one. DUPLICATE COPY moved to the end, so the top is the name alone. CANCELLED stays under the name.
- The receipt's page in the CRM still shows the job and the time. Only the printed paper was asked about.
- `CENTRE_NAME` is still used in WhatsApp messages. `CENTRE_ADDRESS` and `CENTRE_PHONE` were only for receipts and are not read any more; a server that still sets them is not disturbed.
- The search box is the Service box of New Job, made general, so there is one component to maintain. The tests of the Service box pass unchanged.
- The search knows a few other spellings and short names (aadhar, license, dl).

## Findings

**P-1. The boxes were taller than needed on a computer** because of the space kept for the button. That space is now kept only where there is a button. Fixed.

## Limits

- On a computer nothing on the screen says that Tab fills in the grey text. That is what was asked for; staff need to be told once.
