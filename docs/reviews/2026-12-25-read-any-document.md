# Review: an RC or any other document for a new customer (Round 20)

- Backend: `feat/backend-read-any-document`
- Frontend: `feat/frontend-read-any-document`
- Contract: one description, on `owner/round-20-read-any-document`
- Base: `owner/round-19-salary-pay` at `f027e1e`
- Reviewer: the agent that built it, 2026-12-25. There was no second reviewer.

## What was asked, and where it is

"Some people might come with RC or any vehicle related documents ... make it compatible with any documents."

| Cause found | Now |
|---|---|
| The customer form did not know a vehicle's papers | RC, insurance, PUC, permit, fitness and tax papers are recognised there (`document_kind.classify`) |
| Lines with "Owner" were skipped on purpose | `person_reader` knows whose paper it is from its label: owner, insured, permit holder, elector, account holder, head of family, surname and given names, and more |
| Values were looked for in reading order only, which mixes two columns | The value is taken from the place of the boxes: same box, to the right, under the label |
| "Ricardo" was refused because it contains "card", "Dobariya" because it contains "dob" | Printed words count as whole words only |
| A photo two or three degrees off put a label and its value on different rows | The tilt is taken out first (`ocr_local.page_tilt`) |
| An RC used for a new customer would not have added the vehicle | It gets the vehicle reading of a normal upload |

## Decisions

- On a vehicle's papers the owner comes first. On other papers the owner comes last, and never on a rent agreement: that owner is the landlord.
- Every name and address waits for a person's check, as before. A paper that does not say whose name is on it gives none.
- The form says that the name is the vehicle owner's, because someone else may be at the counter.
- No date of birth or gender is taken from a vehicle's papers (on a policy they are the nominee's), and a mobile number only from its own label, not the agent's.
- A screenshot of a vehicle app stays "other document" on the customer form: its owner name is starred.
- Saving the document as another type adds no vehicle.

## Security

- No new route, field or permission. The vehicle details read are not in the answer to the customer form.
- A vehicle that belongs to another customer is not moved: it waits for a person (`conflict`). Tested.
- Nothing read is logged. All samples are invented and drawn by the tests.

## How it was tested

- 38 invented papers drawn in different layouts (8 RCs, 10 other vehicle papers, 20 of any other kind), read with the real engine. 18 were used while writing the reader; 20 were drawn afterwards.
- Of those 20, 15 were right the first time. Four showed a gap that is fixed ("Issuing Authority" beside an address, "ADD" with a colon in a box of its own, "in full" after a label, "Customer:"), and one has no label at all and stays empty.
- The first 18 also as poor photos: small, blurred, compressed, unevenly lit, on a table, seen from the side, turned by 90 degrees. 122 of 126 were right the first time, all of them after fixes for mixed-up letters.
- 528 combinations of common first names and surnames, and 147 surnames on an RC, go through the name rules. One surname is still refused: "Addresswala", because it begins like a label.

## Findings

**D-1. "Sameer" and "Nilesh" would have been refused** because of the words "same" and "nil". Whole words now. Fixed.

**D-2. More details of the RC than a normal upload keeps** went to the vehicle reading, which gave staff more to check. The same fields now. Fixed, with a test that compares both ways.

**D-3. A PUC with "Registration No" and no other vehicle word** was not taken for one. Fixed.

## Limits

- Drawn papers are cleaner than worn ones. No real customer document was used, so real RCs still have to be tried.
- Handwriting and names printed only in Devanagari or Kannada are not read.
- The owner on the RC may have sold the vehicle. The app cannot know.
