# Review: Back in the frame and on a document (Round 37, 30 December 2026)

Branches: `owner/round-37-back-links`, `feat/frontend-back-links`.

The owner asked for two things: no Back button in the row of tabs on computers, and a link on the page of a document that returns to the
page the document was opened from. It always went to the list of documents.

## Changed

- **Frame.** No Back on any screen. Phones and tablets had none since Round 33. The browser and the phone have their own, and it works.
- **Document.** The link at the top says where it goes: "Back to the job", "Back to the customer", "Back to Documents". It uses the
  browser's history, so the page before opens as it was, with its filter and at the same place. A document opened directly (a
  notification, a bookmark) goes to Documents. The link is also there when a document cannot be opened.

## Controls that repeated another one

The owner then saw a second "Back to the job" button after a document was verified, and asked to find and remove the like in the full app.
Every page of the trial site was scanned for addresses offered twice, and the messages after an action were read in the code. Removed,
because the same page has another control that does the same:

| Page | Removed | Stays |
|---|---|---|
| Document, after it was checked | the Back button | the link at the top |
| Document | "Download this file" under the preview | Download. An older version has its own "Download version 1" |
| Customer, Documents tab | Preview in every row | View or Review in the same row |
| Customer | "Upload document" at the top, which opened the Documents tab | the Documents tab |
| New Job, after it was created | "Add document", which scrolled up | the Documents part of the page |
| Job, after a payment | "Open receipt" | the receipt number in the table below |
| Home | "unassigned open jobs" in the line of numbers | "Unassigned jobs" under Work to do |

After a document was checked, the page now goes to its top. On a phone the link back was hidden under the bar otherwise.

## Not changed

- The six shortcuts on Home. Some open the same page as a tab, but on a phone those tabs are behind More.
- "All jobs", "All customers" and "All vehicles" at the top of those pages go to the lists they name.

## Tests

`BackLink.test.tsx` (was `BackButton.test.tsx`) tested the button in the frame. Its rules (the page before with its filter, the place on the page, opened directly,
signing out) are now tested through the link and the browser's own Back. New: no Back in the frame on computers, a document that cannot be
opened, and opening the link in another tab. `NewJob.test.tsx` and the browser test use the browser's Back where they used the button.
Tests that named a removed control now check that it is gone and that the one that stays works.
