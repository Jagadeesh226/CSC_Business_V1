# Review: reading papers better (Round 32, 29 December 2026)

Branches: `owner/round-32-reading-fixes`, `feat/backend-reading-fixes`, `feat/frontend-reading-fixes`.

## What was asked

The owner asked for a check of what the application reads from papers on the trial site, and then for all six problems found to
be fixed. All rules that are new or changed are in `docs/contracts/decisions.md`, section 28.

## Fixed

| Problem | Before | Now |
|---|---|---|
| Wrong expiry date that looks sure | A period over two lines, a row of dates on a smart card, or dates in columns gave the start or issue date, not marked | The date beside or under its own label, or the end of the period. Doubtful ones are marked |
| Older Goa RC card and book | "E. NO." and "CH. NO." were not known: printed words were taken as numbers, or nothing | Engine and chassis number are read |
| Address proof on a job | An older, simpler reader than in the new-customer form | The same reader. It always waits for a person |
| A number on a PAN card that is not in the form of a PAN | The box was empty | Shown and marked. If a second look finds a real PAN, that one is taken, marked |
| Policy and PUC | Two boxes for the same date, one always empty | One box |
| Papers read before a fix | Kept the old reading | Read again in the background, while nobody has confirmed them |

## How it was measured

Only invented papers and invented data were used.

- 37 invented papers (Aadhaar, PAN, driving licence, RC, policy, PUC and others) were drawn, turned into nine kinds of photo
  (clean, tilted, sideways, from an angle, a small WhatsApp copy, blurred, dark, with glare, small in a big photo) and read by the
  real reader:

  | 837 values | Old rules | New rules |
  |---|---|---|
  | Right | 706 | 834 |
  | Wrong, but looks sure | 18 | 0 |

  Two of the other three are left empty and one is marked. The new rules were written with these papers at hand, so real papers
  will do less well than this.
- 14,400 randomly arranged policies, licences, PUC and fitness certificates, permits and tax receipts, 5,400 of them slightly
  crooked, were given to the old and the new rules as text with positions:

  | Expiry date | Old rules | New rules |
  |---|---|---|
  | Right | 12,171 | 14,400 (168 of them marked) |
  | Wrong, but looks sure | 2,186 | 0 |
  | Wrong and marked | 43 | 0 |

- 5,400 of the same papers without any expiry date: the old rules offered another date every time, marked. The new ones leave the
  box empty 5,170 times and offer another date, marked, 230 times.
- `test_reading_layouts.py` was also run on the old rules: 66 of its 89 tests fail there, so they do catch the old mistakes.

## Found and fixed during the review

The random papers showed three mistakes in the first version of the new rules, before it was on any site:

- A licence with a transport validity (TR) and an unmarked validity gave the transport one, and it looked sure.
- A value with a word like "test" in it ("12 Test Road") was taken for a date's label, so the date next to it was not used.
- A paper without an expiry date was offered its own start or birth date, marked. A person can confirm that by mistake.

## Reading again: what it may not do

Each point has a test in `test_read_again.py`:

- What a person confirmed or rejected, archived papers, and papers used only by cancelled jobs are not read again.
- It never creates or changes a vehicle. Something offered for a vehicle and not yet accepted shows the new values.
- If the paper cannot be read again, the old reading stays, and the paper keeps waiting for its check the whole time.
- One paper at a time, and only while no other paper waits to be read, so a new upload never waits behind old ones.
- It is in the audit log like every reading, without any value.

## Database and contract

- Migration `f2a3b4c5d6ea` takes the second date box away from document types that have both. It changes only the list of fields
  of the type. Readings that are already stored are not touched. Going back does not put the box back.
- The API contract is unchanged.

## Known limits

- Of a PDF, only the first three pages are read.
- A PDF with a password is refused at the upload, as before.
- On a blurred or very small photo a value can still be missing. It is left empty or marked.
- The number at the end of the reader's version in `ocr_local.py` must be raised when the rules change again. Otherwise the
  waiting papers are not read again.
- Real papers can look different from every invented one. Every reading still waits for a person.
