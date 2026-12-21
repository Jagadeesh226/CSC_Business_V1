# Review: Home and Customers layout, service search box, reminder stages

- Branch reviewed: `feat/frontend-home-customers-layout` at `213ff2d` (commits `3e7400a`, merge `5be4aa7` of `owner/contract-customer-list-reminder-stages`, `213ff2d`)
- Base: `origin/feat/frontend-emerald-redesign` (`f3dc329`), reviewed separately. Only the new diff is reviewed here.
- Diff: `git diff origin/feat/frontend-emerald-redesign...feat/frontend-home-customers-layout -- frontend` (26 frontend files, +1375/-438), plus the owner's contract change (`open_job_count`, `vehicle_registration`, reminder `stage`).
- Reviewer: review agent, 2026-12-21

## Checks run

`bash scripts/check.sh frontend` on a `git archive` export of `213ff2d` (deleted afterwards): **exit code 0**.

- npm ci: PASS
- TypeScript build: PASS
- ESLint: PASS
- Vitest: PASS, 64 files, 944 tests

I compared the owner's sample (`ui-ref2/home-top.jpg`, `customers.jpg`) with the author's screenshots (`ui-shots2/*`, 375/768/1280, light and dark). I also worked out nav and pill contrast from `tokens.css`.

## Findings

### Blocking

**B-1. Vehicles › Expiries says "no valid mobile number" for dates 21–30 days away.** `frontend/src/pages/VehiclesPage.tsx:396`, `frontend/src/components/WhatsAppLink.tsx:44`

- Problem: the wording changed to "reminders start 20 days before the date", but the test that picks it is still `notYet={x.days_left > 30}`. With the backend on `feat/backend-customer-list-reminder-stages` (`STAGES = (20, 10, 5)`, `_row_link` returns no link beyond 20 days), a row 21–30 days out has no link, and `notYet` is false.
- Scenario: insurance expires in 25 days and the customer's mobile is valid. The Expiries row says "No link: no valid Indian mobile number is known for this vehicle." Staff then try to fix a number that is not wrong. The same false message appears between stages: after the 20-day reminder is marked done, the row has no link until 10 days.
- Fix: use `notYet={x.days_left > 20}`. Better still, the server should say why there is no link (for example `link_reason: 'not_yet' | 'stage_done' | 'no_number'`); that is a contract request for the owner. Add a test for a row with 25 days left. The existing test only covers 67 days, so it passes with either threshold.
- Note: this page was meant to stay unchanged. The copy change is in scope (owner's 20/10/5 decision), but it left the logic inconsistent.

### Should fix

**S-1. Recent jobs: "Showing N of M jobs" means different things on different tabs.** `frontend/src/pages/DashboardPage.tsx:273-279, 342`

- Problem: on All and Pending, `total = rows.length` of the dashboard's `recent_jobs`. The backend caps that at 10 (`dashboard_repository.recent_jobs(limit=10)`). On Overdue and Follow-ups, `total` is the real `/jobs` total. All shows up to 10 rows; the remote tabs show up to `RECENT_LIMIT = 6`.
- Scenario: the centre has 40 pending jobs. The Pending stat card says 40, but the Pending tab says "Showing 3 of 3 jobs" (only 3 of the 10 most recent are pending). Overdue says "Showing 6 of 7 jobs". Staff will read "3 of 3" as "only 3 pending".
- Fix: on the local tabs, drop "of M" or word it as "Latest N". Or fetch Pending from `/jobs?status=pending&page_size=6` like the remote tabs, so the totals are real. Use the same row limit on every tab.

**S-2. Removing `.title-help h1, .title-help h2 { margin: 0; }` changes unchanged pages.** It used to sit near the end of `frontend/src/styles/base.css`; the remaining rule is `base.css:619`.

- Problem: the h1 cases are still covered by `.page-head h1 { margin: 0 }`. The two h2 cases are not:
  - `VehicleScreenshotPanel` ("Update from a vehicle document", Vehicles)
  - `ExportsSection` ("Request an export", Reports)
- Those h2s now get the global `margin: 0 0 var(--space-3)` inside an `align-items: center` flex row, and `.title-help` adds its own bottom margin as well.
- Scenario: on Vehicles and Reports, the "?" help button sits off-centre from its heading, and there is extra space under the heading. Vehicles was meant to be unchanged.
- Fix: restore the rule (in `pages.css` if base is being trimmed). Add those two panels to the screenshot harness.

**S-3. Clicking anything in the service popup other than an option closes it.** `frontend/src/components/ServiceCombobox.tsx:186`

- Problem: options and the toggle `preventDefault` on mousedown, but the popup container, the department titles and the padding between groups do not. A mousedown there blurs the input with `relatedTarget = null`, and `onBlur` calls `close()`.
- Scenario: someone browsing the list taps or clicks the "POLICE" heading, or the gap between groups. The list vanishes and the typed query is lost. On desktop, clicking the popup's scrollbar does the same in browsers that do not focus scrollers.
- Fix: add `onMouseDown={(e) => e.preventDefault()}` on `.combo-popup`, and check that touch scrolling of the list still works.

### Nits

**N-1.** `ServiceCombobox.tsx:75`: the comment "Never submits a form from this box" is not quite true. With the list closed and no typing, Enter falls through to implicit form submission. That is consistent with the other text fields on New Job, but fix the comment, or always prevent Enter.

**N-2.** At 375px the placeholder is cut off ("Search or choose a servic"), because the input reserves `padding-right: 5.5rem` for clear and toggle even when no clear button shows (`pages.css:565`). Use the smaller padding when there is no value, or shorten the phone placeholder to "Search services".

**N-3.** On phones, tapping the box opens the list and the on-screen keyboard together. `max-height: min(22rem, 55vh)` can sit behind the keyboard on short phones. Consider `inputMode="search"` / `enterKeyHint="search"`, and test on a real iPhone. When nothing has been typed, the toggle could open the list without focusing (no keyboard).

**N-4.** Customers on desktop: the row action icons have `opacity: 0` until hover or focus (`pages.css:545`). Keyboard focus shows them and touch screens always show them, which is good. But a mouse user who has not hovered cannot tell the actions exist, and the icons are still clickable while invisible. This matches the sample's clean look. The owner should confirm.

**N-5.** Customers: a row with no valid mobile used to say "No WhatsApp"; now it just shows no icon (`CustomersPage.tsx:205`). This was intended and the test was updated to match, but nothing tells staff why the icon is missing.

**N-6.** Recent jobs: the Overdue and Follow-ups tabs use the default `sort=newest`, so they list the newest overdue jobs, not the most overdue. Consider a due-date sort if `JobSort` has one. While a remote tab is loading, the footer reads "Showing 0 of 0 jobs".

**N-7.** `.role-label` is no longer revealed at 800px and wider (base.css). Admins no longer see "(Admin)" by their name on desktop. This matches the sample, but it changes AppShell on every page. Say so in the PR.

**N-8.** The `.filters-customers` rules are now dead CSS (`base.css:623`, `pages.css:160-161`, `responsive.css:270-271`).

**N-9.** Home: unassigned open jobs moved from an attention hero card to a plain item in the today strip, and the admin loses the slate "Assign" emphasis. Recent jobs lost the Completed and Cancelled filters and the "Last activity" column. All of this matches the owner's sample, so it is not a defect, but list it in the PR so the owner knows.

## Tests: honest or weakened?

No assertion was weakened to hide a bug. Every removed or changed assertion follows an intended UI change:

- **CustomersPhase2**: the `Visits = 12` check went with the Visits column, and "No WhatsApp" text went with the text. Assertions for the New job link href and for clicking the whole row were added. The dash check for missing `vehicle_registration` and `open_job_count` is reasonable.
- **Dues**: `queryByText(/due/)` was replaced with a class check (`money-clear`). That is a slightly weaker *text* check, but the class carries the meaning now. A "none" pill test was added.
- **Departments, NewJob, NewJobAddService**: switched from `selectOptions` to `chooseService` or `serviceBox`. `service_id` in the POST body is still asserted (`state.posted.service_id`), so the right service is still sent. The add-service refetch test still proves the chosen service and the other fields survive.
- **Dashboard**: the "Showing all jobs." text assertions were swapped for "Showing 0 of 0 jobs" and for "your own jobs" being absent. A full test was added for the recent-jobs tabs (checks the `due=overdue` and `follow_up_due=true` params, the badges, the View all href, and `aria-pressed`). Hide-zeros persistence and workload placement are also tested.
- **New `NewJobServiceSearch.test.tsx`**: `groupServices` unit tests, plus the ARIA attributes (`aria-expanded`, `aria-controls`, `aria-activedescendant`, `aria-selected`), arrow keys, Enter, Escape, browsing from the toggle, and an end-to-end create with `service_id: 4`.
- **Reminders**: stage pill tones and the help copy are covered.
- **Gaps**: no test for B-1 (21–30 days), S-3 (mousedown on a group title), or the S-1 totals.

## What's fine

- **Recent jobs network use**: the remote tabs send only contract parameters (`due=overdue` or `follow_up_due=true`, `page_size=6`, within `max 100`). The query is `enabled` only on those tabs. Loading, error with Retry, and empty states are all handled. Employee scoping matches the dashboard: `job_service._repo_filters` sets `visible_to` for non-admins, the same rule as `dashboard_service`.
- **Home links**: every link and action on Home is still reachable:
  - quick buttons
  - the 4 stat cards (one link each, with the cue hidden from screen readers)
  - the today strip, including Unassigned for admins
  - all 9 Work to do rows (with Hide zeros)
  - Birthdays, with `#birthdays` focus and WhatsApp wishes
  - Quick actions and Team workload (admin only)
- **Customers list**: search (hidden label and hint kept), sort (`aria-label="Sort"`), pagination, the pending-payments pill and dialog, the per-row eye expander (`aria-expanded`/`aria-controls`), WhatsApp, New job and Documents all work. Icon-only links have accessible names ("New job: Ravi Kumar") and are at least 2.25rem, or the full target size below 1024px.
- **ServiceCombobox** follows the APG pattern:
  - `role=combobox` on the input with `aria-expanded`, `aria-controls`, `aria-autocomplete="list"` and `aria-activedescendant`
  - a labelled listbox with labelled groups
  - a polite live region for the result count, and a described-by hint
  - Escape restores the chosen name
  - the toggle is `tabIndex=-1` and the clear button is in the tab order
  - options get the full target size on coarse pointers
- **New Job**: the fee and required documents still show after choosing (tested). Preselection by `service_id`, switched-off services, Retry, and "clearing counts as unsaved" all still work.
- **Contrast** (worked out from tokens):
  - nav underline and current tab, light: emerald #2f746f on #fafaf8 = 5.2:1
  - same, dark: #5cc0b4 / #6fcabe on #131d19 = 7.9:1 / 8.9:1
  - muted tabs: 5.9:1 light, 8.1:1 dark
  - pending pill: 4.9:1 light, 6.8:1 dark
- **Layouts**: from the author's screenshots, 375, 768 and 1280 look right in both themes. Phone customers use the card layout with actions in reach. Tablet stat cards are two per row. The Home grid goes to two columns only at 1280px or wider.
- **Unchanged pages**: Jobs, Departments, Documents and Payments have no source changes in this diff. Vehicles and Reminders have only the 20/10/5 copy and the stage pill. Unchanged pages are hit only by B-1 and S-2 above (plus the intended nav restyle).
- **No new dependencies.** The contract change is the owner's (`owner/contract-customer-list-reminder-stages`); `schema.d.ts` matches it.

## Resolution (owner, 21 Dec 2026)

Fixed in `feat/frontend-home-customers-layout` c623044.

- B-1: Vehicles uses 20 days for "no link yet"; test at 25 days.
- S-1: every Recent jobs tab shows at most 6 rows; Pending, Overdue (most overdue first) and Follow-ups use the jobs list and show the real total; All shows "Showing N jobs"; empty footer while loading.
- S-2: `.title-help` heading margins restored.
- S-3: pressing inside the open service list keeps it open (test fails without the fix).
- Nits N-1 to N-6 and N-8 fixed; N-7 kept (role still in the user menu); N-9 listed in the PR.

Checks: frontend 947 passed.
