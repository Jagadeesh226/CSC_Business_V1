# Review: new Home page with a motivational line, Santa and snowmen (Round 21)

- Frontend: `feat/frontend-home-page`
- No backend, database or contract change, and no new dependency
- Base: `main` after pull request 210
- Reviewer: the agent that built it, 2026-12-26. There was no second reviewer.

## What was asked, and where it is

| Asked | Where |
|---|---|
| One motivational line that keeps going somewhere on the page | `HomeScene.tsx`, the lines in `lib/motto.ts` |
| Santa with reindeer in a corner, standing on something like the picture above a typing box | `SantaSleigh.tsx`, on the card with the four numbers |
| The owner's choice for how the line moves: "Santa brings it" | `lib/sleighRide.ts` |
| Snowballs that become a snowman when one is put on another | `lib/snow/engine.ts`, `figure.ts`, `paint.ts` |
| A design first, built only after approval | The design was approved on 26 December |

## Decisions

- The line changes once a minute, and only while the page is looked at. It waits while a dialog is open or someone holds a snowball. A press on Santa brings the next line.
- Every third line is about the person's own day: what is left of today's target for an employee, how many jobs the team finished for an admin. These are numbers the page already shows. Before the first finished job an admin gets a general line instead.
- Santa and the snowmen belong to the snow: December to February, or when someone turns the snow on. The line stays all year and then fades to the next one.
- With "reduce motion" set on the device nothing flies. The line changes at once.
- A lone ball melts after two minutes and a snowman after half an hour. At most six are kept.
- Snowmen step aside when a new line would run behind them.
- A quick throw still breaks the ball, as before.
- The six everyday pages are one row of buttons. Departments left that row because it is in the tabs. Payments, Reminders and Exports moved into it from the Quick actions card, which is gone.
- The small words on the four cards (Filter, Clear, Call, Today) are gone, as in the approved design. The cards lead to the same lists.

## Findings

**P-1. The row of buttons was a second navigation landmark.** An existing test found it. Someone using a screen reader would have met two menus. It is a named group now; the test was not changed. Fixed.

**P-2. The hint for the snowball was squeezed into one word a line** beside a message of three lines on a 360 px phone. Fixed.

**P-3. Older tablet and phone rules still applied** to the numbers card, which had a wrong margin on phones and its numbers under the words on tablets. Fixed.

**P-4. A snowman stood under the end of a longer new line** until Santa had landed. It now moves as the line is written. Fixed.

## Tests

- Four tests described the old layout (small words, three buttons, Quick actions card). They were rewritten for the approved one and check the same things: the order of the numbers, every link, and that no link is there twice.
- New: which line comes when, the own line at its limits, the flight, the snow switch, reduced motion, and the hint. The snowman is tested with the real snow code on a pretend page: two balls, a thrown ball, two taps on a phone, words that must stay readable, melting, and leaving and reopening Home.
- In a real browser with invented data: 360, 390, 768, 820, 1024, 1100, 1440 and 1920 px, light and dark, admin and employee, snow on and off, reduced motion, and another page opened in the middle of a flight. No errors and no sideways scrolling.

## Limits

- The lines are in the code. Changing them needs an update of the app.
- The longest line in the list was checked at every width above. A much longer one could need a fourth line on a small phone and would then move the page.
- It was not tried on a real phone or on an old, slow computer. The snow already draws less by itself when a computer cannot keep up.
