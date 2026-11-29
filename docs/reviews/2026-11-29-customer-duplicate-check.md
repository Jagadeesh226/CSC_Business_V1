# Review: check for duplicate customers before creating

- **Owner decision:** 2026-11-29. Customers are checked first; nothing is created on a possible duplicate unless staff confirm.
- **Branches:** `feat/backend-customer-duplicate-check` (47414c4, fixes in be7182f), `owner/contract-customer-duplicate-check` (1134847) and `feat/frontend-customer-duplicate-check` (18c98e0, built on the contract branch)
- **Backend:** Opus 5.5. **Frontend:** frontend agent (Sonnet 5.5). **Review:** independent review agent (Opus 5.5), read-only, mutations and probes. **Combined check:** real browser, with both branches merged in a temporary worktree.
- **Date:** 2026-11-29

## Behaviour

POST /api/v1/customers first looks for a customer with the same name or the same phone number.

- **What counts as the same:** names are compared ignoring capitals and extra spaces. Phones are compared on the last 10 digits.
- **Possible duplicate found:** nothing is created. The response is **409** `{detail, possible_duplicates}`, listing at most 10 matches.
- **Creating anyway:** `allow_duplicate: true` creates the customer, for example a family member sharing a phone. The audit entry is `{"confirmed_despite_duplicates": [ids]}`, with `more_not_listed` when there were more than 10.
- **Two counters at once:** the check and the insert are serialised per name and per phone with advisory locks, so two counters cannot both create the same person.

In the frontend, the Customers page and the New Job wizard share one form. On a 409 it shows the matches; focus moves there and they are announced. Staff can:

- **"Use this customer":** opens their profile, or selects them in the wizard.
- **"It's a different person, create anyway":** resends with `allow_duplicate: true`.
- **"Go back and edit".**

## Findings

| ID | Severity | Finding | Outcome |
|---|---|---|---|
| F1 | Medium | Deploy order: the old frontend expected 201 with duplicates, so the backend alone would stop staff creating a family member who shares a phone. | **Handled.** The frontend update ships in the same set of PRs; merge them together. |
| F2 | Medium | Spacing inside names, such as "Ravi  Kumar", hid duplicates. | **Fixed.** Spaces are collapsed and trimmed, and PostgreSQL lowercases both sides. The lock key uses the same normalisation. |
| F3 | Low (proposal) | Editing a customer (PATCH) into a duplicate is not checked. | **For the owner.** It would need another contract change. |
| F4 | Low | Python and PostgreSQL lowercase some Unicode differently. | **Fixed** by F2: both sides are lowercased in SQL. |
| F5 | Low | The summaries were built after the rollback. | **Fixed.** |
| F6 | Low | The race test covered only an identical name and phone. | **Fixed.** Cases added for the same phone with different names, and the same name in a different case without a phone. Both mutations are now caught. |
| F7 | Low | Matches were capped at 10 silently. | **Fixed.** The audit notes `more_not_listed`. |

## Mutation checks

| Area | Result |
|---|---|
| Backend | Caught: no locks, `allow_duplicate` ignored, old error body, no audit details, the first 10 digits used instead of the last 10, no phone match, a case-sensitive name match, locking the name only, a case-sensitive lock key, no space collapse, no "more" flag. Removing the rollback before raising is equivalent: the session rolls back on close anyway. |
| Frontend | The 6.2 tests that expected duplicates after a 201 were replaced with tests of the new rule, not weakened. |
| Race test | Fails without the locks, because each counter is slowed after its check so both check before either saves. With the locks it passes every time. It cleans up the rows it commits: the test DB had 0 customers and 0 users after every run. |

## Combined check (real browser, both branches merged)

1. **Ravi Kumar exists.** On the Customers page, a new "Sita Kumar" with Ravi's mobile shows "This customer may already exist — Nothing has been saved yet". Ravi is listed with a masked phone, his ID and the date added. Focus is on the heading. The list still shows 1 customer.
2. **"It's a different person, create anyway"** creates Sita Kumar (customer 254) and opens her profile. The audit entry is `{"confirmed_despite_duplicates": [253]}`.
3. **Clean-up:** servers stopped, test data removed, and the temporary worktree deleted.

## Checks run

- `bash scripts/check.sh backend`: **856 passed**, Ruff clean. The contract check passes once the contract PR merges.
- `bash scripts/check.sh frontend`: PASS. `npm test`: **169 passed**.
- The contract diff is additions only: `CustomerCreate.allow_duplicate`, `CustomerDuplicateConflict` and the documented 409, plus the approved behaviour change.
