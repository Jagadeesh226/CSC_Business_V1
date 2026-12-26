# Review: forgotten pages, empty customer details, Back on every page (Round 22)

Branches: `owner/contract-add-page`, `feat/backend-add-page`, `feat/frontend-back-and-pages`.

## What was reported, and why it happened

1. **No way to add a page after "Upload".** A document could only be replaced as a whole.
2. **The address of the back side was missing on the customer.** It was read correctly and confirmed, but the review page
   copied a value to the customer only when a small tick box was ticked by hand, and nothing said so.
3. **No way back after a review.** The New Job page kept the created job only in memory, so even the browser's own
   back button gave an empty form.

## Checked

| Area | Result |
|---|---|
| Adding a page needs the same rights as replacing the file; other people's records answer the same as before | Pass (permission matrix, record access tests) |
| A page is added only to the version the person sees; a newer one gives 409 | Pass |
| Size (10 MB) and page (20) limits hold for the joined file; the old version is kept | Pass |
| Adding a page is audited; the document must be checked again before it counts as verified | Pass |
| A detail the customer already has is never replaced unasked, also when two people save at once (`only_if_empty` under the row lock) | Pass |
| A document with another person's name ticks nothing | Pass |
| The Back trail keeps page addresses only (no search text), for one browser tab, and is forgotten on sign out | Pass |
| Back never leaves the app; opened directly it goes up to the list, then Home | Pass |

## Found and fixed during the review

- `OcrReviewForm.tsx`: the box "Not on the customer yet" could show for a moment after the detail was saved, because the
  customer was refreshed last. Now refreshed first; a test fails without the fix.
- Admin tab row at 1280 px: "Employees" was cut off beside the new Back button. The tabs are a little closer together now.

## Added on 26 Dec: UPI ID box, snow caption, a test that failed once

- The server already refused a UPI ID that is not exactly 12 digits; the box on screen now takes digits only and stops at 12.
  A longer pasted number (for example a payment app's own T... number) is refused, not cut to 12, which would have saved a wrong ID.
- The caption about rolling a snow ball is removed from Home, with its styles and the value it kept in the browser.
- GitHub's screen check failed once in `PhoneNav.test.tsx`: `useTyping.ts` marked the page a moment after hiding the bottom bar.
  Both now happen in the same step; the test itself was not changed.

## Known limits

- The back side carries no name, so it cannot be told apart from another person's back side. The person verifying sees the
  tick and the address before saving.
- The front and back sent as two documents still work; adding the page to the first one is better, because both are then read together.
- "Save to the customer" on an already verified document asks the server for the customer again just before saving, but
  does not lock the record. Two people saving an address in the same instant: the last one stays (both are in the audit log).
- Tablets in portrait: the tab row still scrolls sideways, as before.
- Checked with drawn cards, not with a real Aadhaar.
