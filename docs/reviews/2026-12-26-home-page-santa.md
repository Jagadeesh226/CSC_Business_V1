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

After trying it on the trial site the owner asked for these changes, and said the rest is fine:

| Asked | Where |
|---|---|
| A ball that is let go must burst | `letGo` in `engine.ts`: set down on the snow it stays, let go above it falls and bursts |
| A third ball on a snowman must break it | `snowmanUnder`, `knockDown` |
| The snow melts continuously | `thaw` in `heap.ts`, `moveDrops` |
| A ball or a snowman that is kept melts after some time | `moveFigures`: a ball within a minute, a snowman in about two |
| The line must be one single line | shorter lines in `lib/motto.ts`, `fitOnOneLine` |
| Less space between the line and the numbers | `pages.css`: 24 px on a computer, before about 75 |

## Decisions

- The line changes once a minute, and only while the page is looked at. It waits while a dialog is open or someone holds a snowball. A press on Santa brings the next line.
- Every third line is about the person's own day: what is left of today's target for an employee, how many jobs the team finished for an admin. These are numbers the page already shows. Before the first finished job an admin gets a general line instead.
- Santa and the snowmen belong to the snow: December to February, or when someone turns the snow on. The line stays all year and then fades to the next one.
- With "reduce motion" set on the device nothing flies. The line changes at once.
- A ball counts as set down when it is let go within 22 px of the snow. Without that difference no snowman could be started, because every ball would burst.
- The snow on each card melts down over about 55 seconds and gathers again in 25, each card at its own time. The card Santa stands on keeps at least a third, and a ball can always be rolled there.
- Seven of the ten general lines, and the admin's own line, are shorter than in the approved design. At their old length one line on a phone would have needed letters of about 11 px.
- Snowmen step aside when a new line would run behind them.
- A quick throw still breaks the ball, as before. On a phone a tap on the snowman drops the third ball.
- The six everyday pages are one row of buttons. Departments left that row because it is in the tabs. Payments, Reminders and Exports moved into it from the Quick actions card, which is gone.
- The small words on the four cards (Filter, Clear, Call, Today) are gone, as in the approved design. The cards lead to the same lists.

## Findings

**P-1. The row of buttons was a second navigation landmark.** An existing test found it. Someone using a screen reader would have met two menus. It is a named group now; the test was not changed. Fixed.

**P-2. The hint for the snowball was squeezed into one word a line** beside a message of three lines on a 360 px phone. Fixed.

**P-3. Older tablet and phone rules still applied** to the numbers card, which had a wrong margin on phones and its numbers under the words on tablets. Fixed.

**P-4. A snowman stood under the end of a longer new line** until Santa had landed. It now moves as the line is written. Fixed.

**P-5. No ball could be rolled from a spot that had been used a few times**, more so with the thaw. A new test found it. Fixed.

## Tests

- Four tests described the old layout (small words, three buttons, Quick actions card). They were rewritten for the approved one and check the same things: the order of the numbers, every link, and that no link is there twice.
- New: which line comes when, the own line at its limits, the flight, the snow switch, reduced motion, and the hint. The snowman is tested with the real snow code on a pretend page: a ball set down, dropped and thrown, the third ball, taps on a phone, words that must stay readable, the thaw, both ways of melting, and leaving and reopening Home. After the feedback the tests of the old rules (a ball let go anywhere stays, melting after two minutes) were changed to the new ones.
- In a real browser with invented data: 360, 390, 768, 820, 1024, 1100, 1440 and 1920 px, light and dark, admin and employee, snow on and off, reduced motion, and another page opened in the middle of a flight. No errors and no sideways scrolling.

## Limits

- The lines are in the code. Changing them needs an update of the app.
- A test keeps every line to 42 letters. A longer one would still stay on one line, with smaller letters.
- It was not tried on a real phone or on an old, slow computer. The snow already draws less by itself when a computer cannot keep up.
