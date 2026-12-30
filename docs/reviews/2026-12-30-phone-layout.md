# Review: phone and tablet layout (Round 33, 30 December 2026)

Branches: `owner/round-33-phone-layout`, `feat/frontend-phone-layout`. Only the screens change.

## What was asked

The owner sent a picture of New Job on a phone: the service search box stuck out of its card. The owner also asked to remove the
Back button at the top on phones and tablets.

## Fixed

- **Service box.** Its layout column had no upper limit, so the browser gave the text box the width it prefers. That depends on the
  letters of the phone, so it was 5 px too wide on a computer's test view and about 25 px on the owner's Android phone. The same
  limit is now on every form field and suggestion box.
- **Back.** The app's own frame shows Back only on computers. Phones and tablets have their own. A tablet held sideways is as wide
  as a small computer, so a screen that is only touched counts as a tablet too. "Back to the job" on the page of a document stays.
- **Titles of bordered boxes** ("Fill from a document") ran across the box's edge on a phone. They are inside the box now.
- **Vehicles.** The line with a validity date and "Expired" could leave its card on a phone. It wraps now.
- **Phones of 320 px.** Long amounts, pay buttons and dates with a time wrap instead of pushing the page wider.

## How it was checked

Letters as wide as on Android phones, with text 8 % larger, on the trial site's data: 31 pages in seven sizes (320, 360 and 412 px;
768, 820, 1180 and 1280 px, touched). Before, at 360 px, two pages had something sticking out, up to 93 px. Now none in any size,
and Back is on none. On a computer (1366 px) the position and width of every field, button, cell and tab is the same as before.

The earlier checks missed the box, because they only looked whether the page became wider than the screen, with a computer's letters.

## Tests

- `BackButton.test.tsx`: "is in the top bar on a phone" is replaced by two tests of the new rule (phone, tablet).
- `Vehicles.test.tsx`: the same text is now read from the row, because the date has its own element.
