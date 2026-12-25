# Review: customers' profile pictures (Round 16)

- Backend: `feat/backend-customer-photos`
- Frontend: `feat/frontend-customer-photos`
- Contract: `owner/contract-customer-photos`
- Base: `owner/round-15-service-types`
- Reviewer: the agent that built it, 2026-12-25. There was no second reviewer.

## What was asked, and where it is

| Asked | Where |
|---|---|
| The picture is taken from the uploaded document | The worker finds the photo on it and cuts it out, usually within seconds |
| It is shown at the top middle of the customer page | Above the name, on every tab of the page |
| No photo on the document: one person, like WhatsApp | One person in blue on light blue |
| A picture can be uploaded later | Tap the picture: choose one, take a photo, or remove it |
| It is seen in the Customers tab, left of the name | On computers, tablets and phones |
| Customers added before | The worker looks at their saved documents once |

## The face finder

- OpenCV's YuNet model, 232 KB, MIT licence, downloaded with the owner's permission from OpenCV's own model collection. The file and its licence are in the repository. Its fingerprint (SHA-256) is checked while the image is built and again before it is used.
- It answers "where is a face", never "whose face is it". Faces are not compared and nothing about a face is stored except the small picture.
- OpenCV itself was already installed (the text reader needs it). It is now named in `pyproject.toml` because the app uses it directly. No new package.

## Findings

All were fixed in this round.

**P-1. Most real cards were scanned sideways.** The finder misses or misjudges a face that lies on its side. Every page is now tried at the four right angles and the picture is turned upright.

**P-2. Somebody else's card could have given the picture.** Transfers and tenant verifications bring other people's cards. A later document is used only when its name is the customer's. "Ramesh" and "Rajesh" with one surname count as two people.

**P-3. A name read wrongly would have ruled the card out for good.** When staff confirm the corrected name, the card is looked at again.

**P-4. A second document could be forgotten.** When two documents waited and the first gave the picture, the second was never tried after the first was rejected. It is now.

**P-5. A large page used too much memory** while it was turned four ways. Pages are made smaller first, and only one turned copy is kept.

## Tests changed

Older tests count every background task exactly. An identity card now adds one, so the shared helper counts those apart; all the other counts are as strict as before. The lists of all routes and of all task types got the new entries.

## Limits

- A faint, very small or half-hidden photo is not found; the person logo stays and staff can add a picture.
- For kinds of document without a name to read (passport-size photo, passport, voter ID, learner's licence), the app takes the customer's word that it is theirs. On a job with several people's photos, the first clear one is used. Staff can change it.
- Password-protected PDFs cannot be opened, so they give no picture.
- The picture is shown to everyone who can open the customer, also to an employee who cannot open the document it came from. This follows from showing it in the Customers tab, and is written in `docs/contracts/decisions.md`, section 17.
