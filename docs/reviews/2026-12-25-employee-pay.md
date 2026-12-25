# Review: salary, monthly pay and the new leaderboard (Round 19)

- Backend: `feat/backend-employee-pay`
- Frontend: `feat/frontend-employee-pay-leaderboard`
- Contract: `owner/contract-employee-pay`
- Base: `main` at `52cbcab`
- Reviewer: the agent that built it, 2026-12-25. There was no second reviewer.

## What was asked, and where it is

| Asked | Where |
|---|---|
| The admin puts the salary of each employee in the Employees tab | Salary column, `SalaryForm`, `PUT /performance/employees/{id}/salary` |
| A fixed bonus, for example ₹500 for 500 jobs | "Targets and bonus"; the extra for each job above is only shown where it was set before |
| Extra money, a compliment, an improvement needed | `PaySlip`, `POST /performance/employees/{id}/pay` |
| At the end of the month, click anywhere on a row and know what to pay, bonus included | The row opens the employee's page, with "Pay for <month>" on top |
| A button in the row itself | "Pay" opens the same form over the list |
| Everybody sees the bonus that was paid, on the leaderboard | Bonus card, and a chip beside each name in "Last month" |
| A better looking leaderboard | A podium for the first three places, lanes to the target for the rest |

## Decisions

- A salary counts from the month chosen until another one is set. Months that are over keep theirs.
- The app works out the bonus; nobody types it. An admin who wants to give something without the target reached uses extra money.
- The bonus and extra money are one amount on the leaderboard. The salary, the compliment and the improvement are never sent to colleagues.
- Until a month is paid, employees do not see their salary in the app.
- Months that are over and not paid stay on top of the list, three months back. Without this a month would be out of sight as soon as the next one starts.
- The older bonus routes stay, marked deprecated, because the contract does not allow removing a route. No screen uses them.

## Security

- The new routes are for admins only and are in the permission matrix. An employee asking for a colleague's page is refused as before.
- An employee's own page does not carry a salary before it is paid (`EmployeeStatus.pay` is null for them). Tested.
- Paying twice is impossible: the person's row is locked, and the database allows one standing pay for a person and month. A repeated request gets 409, so nothing is recorded twice.
- The admin sends the total they saw. If a job or a salary changed it in the meantime, the server refuses it.
- Setting a salary, paying and undoing are audited, without the text written to the employee.
- Amounts are decimals from the screen to the database; the screen adds them up in paise, not in floating point.

## Findings

**P-1. A warning from SQLAlchemy** about how the latest salary for each person was read. Rewritten. Fixed.

**P-2. "Pay" for someone without a salary showed ₹0.** The form now asks for the salary first, and the list shows no amount. Fixed.

**P-3. Two people sharing a place stood under each other on the podium**, which made it very tall. They stand side by side now. Fixed.

**P-4. The form did not say that extra money is visible to colleagues.** An admin could have used it for something private. It says so now. Fixed.

## Limits

- It is a record. The app moves no money, and does not know whether it was paid in cash or by UPI.
- No leave, advances or deductions: extra money can only be added. A lower amount needs a changed salary for that month, and the usual one set again for the next.
- Going back to the version before this one (`alembic downgrade`) keeps the bonuses and drops salaries, extra money and improvements.
- The podium is not used while more than five people share the first three places; everybody is in the lanes then.
