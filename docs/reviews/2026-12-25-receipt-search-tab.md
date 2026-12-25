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
| Asked after seeing it: no DUPLICATE COPY on another copy, and a professional look | `receipt_pdf.py`, `ReceiptPrint.tsx` |

## Decisions

- Phones and touch tablets have no Tab key. They keep a small "Use" button; without it nobody could take a suggestion there.
- DUPLICATE COPY is gone, as the owner decided after hearing what it was for. Two prints of one receipt cannot be told apart on paper. They carry the same receipt number, and every print is still counted and audited.
- CANCELLED stays under the name, because a cancelled receipt must not pass as a good one.
- The colours are dark enough to read on a black-and-white printer.
- The receipt's page in the CRM still shows the job and the time. Only the printed paper was asked about.
- `CENTRE_NAME` is still used in WhatsApp messages. `CENTRE_ADDRESS` and `CENTRE_PHONE` were only for receipts and are not read any more; a server that still sets them is not disturbed.
- The search box is the Service box of New Job, made general, so there is one component to maintain. The tests of the Service box pass unchanged.
- The search knows a few other spellings and short names (aadhar, license, dl).

## Findings

**P-1. The boxes were taller than needed on a computer** because of the space kept for the button. That space is now kept only where there is a button. Fixed.

**P-2. A very long name with a very long description went to a second page** in the new layout. An existing test found it. The layout was tightened; the test was not changed. Fixed.

## Limits

- On a computer nothing on the screen says that Tab fills in the grey text. That is what was asked for; staff need to be told once.
