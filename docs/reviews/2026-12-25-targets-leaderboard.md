# Review: targets, leaderboard and bonus (Round 14)

- Backend: `feat/backend-targets-leaderboard` at `74ccc92`
- Frontend: `feat/frontend-targets-leaderboard` at `c45bf4a`
- Contract: `owner/contract-targets-leaderboard` at `290caf5`
- Base: `origin/main` (`cbde33d`)
- Reviewer: the agent that built it, 2026-12-25. There was no second reviewer.

## What was asked, and where it is

| Asked | Where |
|---|---|
| Every employee completes at least 20 jobs a day and 500 a month | Home (my target), Leaderboard, Employees. An admin can change both numbers. |
| A bonus for reaching the month, for completed jobs only | Employees: "Bonus to give", then Give bonus. The amount is set under "Targets and bonus". |
| A leaderboard by completed jobs, with a gold star on top | Leaderboard tab (today, this month, last month) and the top five on Home |
| An admin tab with every employee's status | Employees tab, and one page per employee |

## Ways to cheat that were tried

| Trick | What happens |
|---|---|
| Open an old job again and finish it today | It goes back to its own day. Today does not change. |
| Move extra jobs of a full month into the next one | Same: the job keeps its month. |
| Open a colleague's finished job and finish it yourself | It stays with the colleague, as long as they are on the job. Only an admin can take them off. |
| Finish the same job many times | One job has one credit. The database refuses a second. |
| Finish, collect the bonus, then use the job again next month | Once a bonus was given, its jobs stay in that month for good. |
| Make many jobs for one customer, or jobs without a fee | They count, but before giving a bonus the admin sees how many there are and can open the list. |
| Two people on one job | It counts once, for whoever finishes it. |
| Give the same bonus twice, or two admins at once | Refused by a lock and by the database. |
| An admin gives themselves a bonus | Not possible: admins are not on the board and have no target. |
| An employee opens a colleague's page | Refused (403). The leaderboard shows names and numbers only. |

Each line has a backend test.

## Findings

All were fixed in this round.

**R-1. Two vehicles of one customer were called a repeat.** An owner who renews the insurance of two cars has two honest jobs. "Repeated" now means the same customer, service and vehicle, as section 16 of `decisions.md` says. The vehicle number is shown in the list.

**R-2. A new month hid last month's bonus.** On the 1st, Home showed "0 of 500" and nothing about a bonus that was earned but not given yet. It now says "December: 512 jobs. You earned the bonus. An admin will give it."

**R-3. A job finished meanwhile could be called "handed to someone else".** The number on an employee's own page is refreshed every minute, the list below it was not. The list now follows the number.

**R-4. The targets form could open with old numbers.** It now waits for fresh ones, like the bonus form.

## Added the same day: payments by who issued them

Asked after the owner had tried the round: "inside payment add one more option issued by". Built on top of this round (backend `ca849d3`, contract `ec9ba82`, frontend `120496d`).

- The admin has an "Issued by" list on Payments. It works together with the other filters, and a new column names who issued each payment.
- People who left are in the list too, marked "(inactive)", because their payments stay on record.
- A cancelled payment stays under the person who issued it, marked Cancelled. Status "Issued" leaves those out.
- Employees see neither the list nor the column. The server refuses them the option (403), so a changed address does not help.
- No database change: every receipt already had this person on it. It is the same person the receipt names as "Received by", so employees learn nothing new from the rows.
- The audit log's "Who" list now uses the same component, and works as before.

Nothing was found that had to be fixed.

## Accepted limits

- The target is the same for everyone. It is not reduced for someone who joins in the middle of a month or is on leave.
- A bonus given before the month is over does not grow with later jobs. The form says so.
- If one person finished two jobs in the same instant, exactly at the target, the alert could be missed. The "Bonus to give" list is worked out live, so it is always right.
- The app cannot know whether a job with a fee is real. That is why every counted job is listed for the admin.
- Jobs that were completed before this release count from the status history: for the employee who completed them, else for the employee assigned first.
- "Give bonus" is a record. No money moves.

## Privacy and security

- Every route is checked on the server. Setting targets, giving and undoing a bonus, and the Employees page are for admins only.
- An employee sees their own page, without the money collected and without the "worth checking" marks.
- Changes of the targets and every bonus given or undone are in the audit log, with the old and new values.
- No new dependency.

## Checks run

On `owner/round-14-targets-leaderboard`, all three parts together:

- `check.sh backend`: PASS, 2540 tests; lint, format and the contract check pass.
- `check.sh frontend`: PASS, 1074 tests; build and lint pass.
- `check.sh e2e`: PASS. The browser test now goes from End service to the gold star, the Employees tab, the targets, the bonus and the employee's own page. Its first run failed because a lookup ran before the Employees page had opened; the lookup was fixed, the app was not changed.
- Ownership check: PASS for the backend and the frontend part.

On the trial branch, together with rounds 11, 12 and 13: 1121 frontend tests and the browser test pass. The migrations ran on the trial data, and its one completed job is counted for the right employee.

Every screen was looked at with made-up data: computer, tablet and phone, light and dark, empty lists, past months and forms with errors. The trial site itself was not opened in a browser by the reviewer, because its certificate is self-signed.

After "payments by who issued them" was added, everything was run again:

- `check.sh backend`: PASS, 2542 tests (two new). `check.sh frontend`: PASS, 1077 tests (three new).
- `check.sh e2e`: PASS. The admin now also picks people on Payments: the employee's receipt shows under the employee, not under the admin. A first run could not start because the test database was still at the trial branch's version; it was put back and the test run again.
- On the trial branch: 1124 frontend tests and the browser test pass. On the trial data the payments of all people add up to the whole list, and an employee is refused the option.
- Ownership check: PASS for the backend and the frontend part.
