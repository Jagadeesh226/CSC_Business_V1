# Review: Phase 6.2 customers, jobs and the New Job flow

- **Branch reviewed:** `feat/frontend-customers-jobs` (6a6c074; fixes in 840a12d and 3d74c05)
- **Builder:** frontend agent (Sonnet 5.5)
- **Reviewer:** independent review agent (Opus 5.5), read-only, mutations, real-browser probe
- **Integration check:** Sonnet 5.5, in a real browser against the real backend and worker
- **Date:** 2026-11-29

## Scope

`frontend/` only. Built on the 6.1 foundation.

- **`/customers`:** search, plus create with possible-duplicate handling that never merges silently.
- **`/customers/:id`, Customer 360:**
  - Overview: edits are confirmed old → new, and only changed fields are sent.
  - Tabs: Jobs, Documents (upload), Vehicles, Receipts, and Activity for admins.
- **`/jobs/new`, the New Job wizard:**
  - Service picker grouped by category, then mobile-first customer match or create, then job details (with a vehicle when the service needs one), then create.
  - Then: checklist upload or reuse, OCR polling every 2 s for up to 3 minutes, fees, assignees (admins), and next actions.
  - An unsaved-changes guard.
- **`/jobs`:** filters kept in the URL. Free-text search stays in the page.
- **`/jobs/:id`:**
  - Status actions from `allowed_next_statuses`.
  - Admin-only: the submit override with a reason, and Cancel with a reason.
  - Checklist, fees, assignments, history, and a read-only payment summary.
- **Other changes:** the router moved to `createBrowserRouter`. `api.ts` gained `patch`, `delete` and `postForm`. Tests fail on any `console.error`.
- **Tests:** 161.

## Findings

| ID | Severity | Finding | Outcome |
|---|---|---|---|
| F1 | **High** | Signing out, or the session ending, with unsaved input on New Job left a blank page. The unsaved-changes guard blocked the move to sign-in. | **Fixed.** The guard never blocks /login or /change-password, or any move once the user is signed out. Tests were added and checked to fail without the fix. Confirmed in a real browser. |
| F2 | Medium | A stale `vehicle_id` was sent after the service or customer changed. | **Fixed.** It is sent only when the service needs a vehicle, and reset on change. |
| F3 | Medium | The customer form sat inside the wizard form. | **Fixed.** The form moved out, and tests fail on React console errors. That also caught an unsupported `<search>` element. |
| F4 | Medium | Admins could not add fees to closed jobs, contrary to the owner rule. | **Fixed.** |
| F5 | Medium | Customer searches, mobile numbers included, went into the address bar and browser history on a shared counter PC. | **Fixed.** Free-text search stays in page state, on the Customers page and the jobs list. |
| F6–F13 | Low | Employee upload rule unexplained; double-submit guard; nav link not clearing search; sideways scroll at 360px; stale document progress after OCR; unsaved dialog without focus trap or inert background; Assign shown on closed jobs; "Create another job" skipping the warning; override offered on any 422. | **All fixed,** with tests. |
| Gaps | — | 12 of the reviewer's 36 mutations survived. | **Covered** by new tests. |
| B1 | Medium | Found in the browser check: the admin "Cancel job" never appeared. It waited for `cancelled` in `allowed_next_statuses`, which the backend never lists, because cancel is a separate admin action. | **Fixed.** Admins see it on any non-final job, employees never. The tests now use realistic backend values: 6 fail on the old code. |

## Owner decision

Customers who already exist are only caught if the mobile number matches while you type. POST /customers created the record first and then returned the possible duplicates, so a duplicate the user rejected stayed in the data. **The owner approved (2026-11-29)** checking for duplicates first: the endpoint returns 409 with the matches and creates nothing, unless the user confirms "create anyway". This is the next step (backend, contract and frontend).

## Integration check (real browser, real backend and worker)

| # | Area | Result |
|---|---|---|
| 1 | Customers: search, create, duplicate notice | **PASS.** The search text never appears in the URL. |
| 2 | Customer 360 | **PASS.** Tabs work with the keyboard. The edit confirmation shows old → new, and the PATCH carries only changed fields. Activity shows for the admin only. |
| 3 | New Job | **PARTIAL.** The wizard creates the job and shows next actions, and the unsaved dialog keeps focus inside. The browser tool cannot set a file input, so uploads went through the API. The real worker then reached "Ready for review". Live polling after an upload is covered by tests only. |
| 4 | F1 fix | **PASS.** Signing out, or the session ending, with unsaved input reaches /login. |
| 5 | Double-click | **PASS.** One job and one fee. |
| 6 | Jobs list | **PASS.** Filters go in the URL; free text does not. |
| 7 | Job detail | **PASS** for status rules, employee limits, the admin override with a reason, and a fee on a completed job. **FAIL** for admin cancel (B1, fixed afterwards). |
| 8 | Another employee's job | **PASS.** "Not found or not assigned". |
| 9 | 360px width | **PASS.** No sideways scroll on any page. |
| 10 | Console and network | **PASS** for the console (no errors). **PARTIAL** for network: the employee made no calls to /users or /audit-logs, but only the last part of the session was captured. |

## Checks run

- `bash scripts/check.sh frontend`: npm ci, TypeScript build and ESLint all PASS.
- `npm test`: 13 files, **161 passed**, stable across repeated runs.
- No contract change and no dependencies added. No files outside `frontend/` changed.
