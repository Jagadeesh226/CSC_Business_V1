# Review: additional incentive for each job (Round 25)

Branches: `owner/contract-additional-incentive`, `feat/backend-additional-incentive`, `feat/frontend-additional-incentive`.

## What was asked

1. Targets a day and a month stay. Instead of one bonus a month, the admin sets an amount per job for each department, chosen
   from a drop-down.
2. The amount counts only when the required number of jobs was done. Somebody who reached the daily number on 20 days and not on
   the others still gets the amount for those 20 days.
3. In Pay the amount is worked out and filled in, and the admin can change it.
4. Nothing about it on the leaderboard: nobody knows the sum before the month is over.
5. "Bonus" is called "additional incentive" everywhere.

## How it is worked out (the second line confirmed by the owner on 27 Dec 2026)

| Case | What earns |
|---|---|
| A day at or above the daily target | Every counted job of that day, at the amount of its department |
| The month at or above the monthly target | Every counted job of the month, also on days below the daily target |
| A day below the daily target, month not reached | Nothing |
| A department without an amount | Nothing; Pay says "no amount set" |

## Checked

| Area | Result |
|---|---|
| The rule above, at one job below and exactly on each target | Pass |
| The worked-out amount is kept beside the amount paid; both are in the audit log | Pass |
| A changed amount can be higher, lower, 0, or given when nothing was earned; negative amounts are refused | Pass |
| Two admins, or jobs finished while Pay is open: a total that no longer matches is refused, and nothing is paid | Pass |
| Employees never receive the amounts per job, the running sum or the worked-out amount, from any route | Pass |
| The leaderboard shows no money, even when the server's answer has some | Pass |
| Only admins set amounts and pay | Pass (permission matrix) |
| Months that are over keep their rule, also the older fixed amount | Pass |
| The database change goes up and down | Pass |
| Contract: only additions; `bonus` stays the name inside the API | Pass |
| Phone, tablet and computer, light and dark | Pass (invented data) |

## Found and fixed during the review

- `performance.css`: the longer column name pushed the Pay button out of view on a 1280 px screen. Headings of two words now take
  two lines, and the whole table fits.
- `pay_service.py`, `target_service.py`: the audit log page shows the names of the details as they are stored, and still said
  "bonus". New entries say `additional_incentive`, `incentive_worked_out` and `incentive_per_job`. Older entries are not changed.

## Phone fixes added to this round (asked by the owner on 27 Dec 2026)

Found while showing the owner every page on a phone (37 screens, no page wider than the phone):

- `CommandPalette.tsx`: search fills the screen on a phone and had no button to close it. It has one now, on phones only; Tab
  goes between the box and the button and never to the page behind.
- `AuditLogPage.tsx`: a wide table with dates broken over four lines. On phones and upright tablets each entry is a card, like
  the other lists. The table on a computer is unchanged.
- `responsive.css`: text showed below the bar with Save and Cancel while a dialog was scrolled. Checked on the targets, job and
  vehicle dialogs, light and dark.

## Known limits

- The amounts start empty. Until the admin enters them nobody earns an additional incentive.
- The fixed amount set before ends with this month. Months that were already over keep it.
- An amount belongs to a department, not to a single service.
- Old notifications and old audit entries keep the word "bonus".
