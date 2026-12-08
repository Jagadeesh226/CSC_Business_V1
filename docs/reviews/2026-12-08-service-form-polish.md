# Review: feat/frontend-service-form-polish

- Date: 2026-12-08
- Reviewer: review agent
- Branch under review: `feat/frontend-service-form-polish`
- Commits: `80906ff` (Part A), `d8ff26b` (Part B), `90eb6ee` (Part C) on top of `dcdd486`
- Scope: frontend only (49 files, +1767 / -931)

## Verdict

**Approve with should-fix items.** Nothing here corrupts data or leaks admin-only actions to employees. The contract use is correct, and every dashboard tile link shows the same number the tile counts. Four should-fix items:

- one regression in the service-creation flow (lost-response recovery was dropped);
- one gap in the owner's "link to the catalogue in a new tab" flow;
- one retry loop;
- one accessibility gap on the tile links.

All four are small. Fix them before merge or in a short follow-up.

## Checks actually run

The checks ran in a temporary detached worktree at `90eb6ee`, using the branch worktree's `node_modules` through a symlink:

| Check | Result |
|---|---|
| `npx vitest run` | 36 files, **565 passed**, 0 failed |
| `npx tsc -b --noEmit` | clean |
| `npx eslint .` | clean |

`bash scripts/check.sh frontend` was not run. The commands above are what it wraps for the frontend, apart from `vite build`.

## 1. Correctness against `docs/contracts/openapi.json`

| Use | Contract | Result |
|---|---|---|
| `POST /api/v1/services` body (`CatalogueDialogs.tsx:248-259`) | `ServiceCreate`: `category_id`, `name`, `code` (required); `description`, `fee_type`, `default_service_fee`, `requires_vehicle`, `sort_order`. `additionalProperties: false` | OK. No extra fields. |
| `PATCH /api/v1/services/{id}` (edit `CatalogueDialogs.tsx:221-232`; activate/deactivate `ServiceDetailPage.tsx`, body `{is_active}`) | `ServiceUpdate` has every field sent, including `is_active` | OK |
| `POST /api/v1/services/{id}/document-requirements` (`CatalogueDialogs.tsx:275-284`) | `RequirementCreate`: `document_type_id` (required), `is_required`, `allow_multiple`, `description`, `sort_order` (0-10000) | OK. `sort_order` is `(i+1)*10` over active types, so it stays under 10000 unless there are more than 999 types. |
| `PATCH /api/v1/jobs/{id}` (`JobEditDialog.tsx:34-41`) | `JobUpdate`: `title`, `description`, `due_date` (date or null), `vehicle_id` (int or null) | OK |

### Dashboard tile links and their counts

I traced each linked tile to its backend counter and to the `/jobs` filter. `JobsPage.tsx:68-79` already reads every param used.

- **Work-queue job tiles.** These are `readiness=missing_documents`, `ready_to_submit`, `ready_to_resume`, `payment=due|overpaid` and `unassigned=1`. `queue_service.work_queue` counts them with `job_repository.count_jobs(visible_to=…, **same filters)`, and that is the same `_job_filters` that `list_jobs` uses. The counts match by construction, for admins (all jobs) and for employees (assigned jobs).
- **Overdue and Due today.** `dashboard_repository.job_counts` uses `is_open AND due_date < / == today`. The list's `due` filter adds `status NOT IN FINAL_STATUSES` and the same date test. They match.
- **Status tiles.** Pending, In progress, Waiting for documents and Submitted are counted with `Job.status == X` in the viewer's scope, and the list uses `status=X` in the same scope. They match.
- **Unassigned open jobs and Unassigned jobs.** Both are admin-only. `unassigned_open()` uses the same "open and no active assignment" condition as `unassigned=True`. They match. Employees never see these tiles (`DashboardPage.tsx:84-89,115-117`), and `JobsPage` ignores `unassigned` for employees anyway.
- **Documents to review → `/documents`.** That page is the review queue, counted by the same `queue_repository.count` call. They match.
- **Reminders to send → `/reminders`.** The page defaults to `status=open`, and `counts_for` counts open reminders. They match.
- **Unread notifications → `/notifications`.** The page defaults to `unread` (`NotificationsPage.tsx:15`). They match.
- **Search text.** `useTypedText` clears the typed search on a new navigation, so a stale search cannot shrink the list that a tile opens.

The tiles left unlinked (Open jobs, Created today, Completed today/this month, vehicle readings, captcha lookups) have no matching list filter. Leaving them as plain numbers is correct, and it is tested.

**No tile shows a different count from the list it opens.**

## 2. Service creation flow

The flow is `createAndAddDocuments`, `CatalogueDialogs.tsx:238-303`.

What is right:

- `busy` (a ref) blocks a double submit, and `created` makes sure the service is never posted twice once its 201 has arrived.
- After the service is created, its fields are locked (`fieldset disabled={locked}`). Saved documents are ticked and locked, and "Try again" posts only the missing ones. Tests cover this.
- The services list is refreshed straight after the service is created, so a partial failure still shows the service in the list.
- **Code generation is valid** against `backend/app/schemas/catalogue.py:17-21`. The backend upper-cases the code, then checks `^[A-Z0-9_-]{2,50}$`. `serviceCodeFromName` upper-cases the name, turns any run of other characters into `_`, trims, cuts to 50 characters and trims again, so every result it returns matches the pattern. A name that gives fewer than 2 usable characters (for example Hindi or Telugu only, or one letter) gets a visible `SERVICE_XXXXXX`. A code typed by the admin is checked against `CODE_PATTERN` (`/^[A-Za-z0-9_-]{2,50}$/`), which the backend accepts after upper-casing.

### S1 (should-fix): the "lost response" recovery was dropped, and retrying hits a dead end

`CatalogueDialogs.tsx:259-264`.

The old `AddServiceForm` handled one case explicitly. If a code conflict (409) came back, it looked for an active service with the same name in the same category and reused it, because an earlier try might have succeeded with its answer lost. The new dialog keeps no such step.

Scenario:

1. The admin adds "Passport photo" with Aadhaar and Photo ticked.
2. The `POST /services` reaches the server and commits, but the Wi-Fi drops before the answer comes back.
3. `created` stays `null`, the fields stay editable, and a generic error is shown.
4. The admin presses **Add service** again. The backend checks the code first (`catalogue_service.py:178`), so the reply is 409 "A service with this code already exists.", shown at the Code field.
5. If the admin changes the code, the reply becomes 409 "A service with this name already exists." (`:182`).
6. If the admin then changes the name, for example to "Passport photo 2", a **second, near-duplicate service** is created.

In every branch, the documents the admin ticked are **never attached** to the service that really exists, and nothing says so.

The backend's unique code and case-insensitive unique name stop an exact duplicate, so this is not a data-integrity break. It is still a regression against what the owner asked for ("partial-failure handling"), and nothing tests it now. The old test "reuses the service when the first answer was lost and the code now clashes" was deleted along with `AddServiceForm`.

Fix: on a 409 from `POST /services` while `created` is null, `GET /api/v1/services` and look for a service with the same name (case-insensitive), the same category and the same code that is active. If one exists, treat it as `created` and carry on with the documents. If only an inactive one exists, say so and do not attach anything. Port the old test.

### S3 (should-fix): a lost answer on a document POST makes "Try again" fail forever

`CatalogueDialogs.tsx:274-288`.

Scenario: the POST for Photo commits, but its answer is lost. Photo is reported as failed. On **Try again** the backend replies 409 "This service already lists this document type." (`catalogue_service.py:341-343`), and every later retry does the same. The admin can only press Close.

The old form re-read the existing requirements before retrying. Fix: treat that 409 as success (`done.add(t.id)`), or `GET …/document-requirements` before a retry and skip the types already listed.

### Notes on this flow

- **N1.** Two different names can map to the same code, for example "PAN card – new" and "PAN card new" both give `PAN_CARD_NEW`. The second one now gets a 409 at the Code field, where the old form added a suffix automatically. That is acceptable because the code is visible and editable, but the message could suggest "change the code".
- **N2.** Clearing the Code field by hand quietly replaces it with a random `SERVICE_XXXXXX` on submit (`:309-314`). It is visible after the fact, but surprising. Consider showing "Enter a code" instead, once the admin has edited the field.
- **N3.** The old form would not save while document types failed to load. The new dialog shows the error (`:422`) but still lets **Add service** run, so the service is created with no documents. The admin can see the error, so this is low risk.

## 3. Edit job

These are the backend rules (`job_service.update_job`, `:351-383`):

- A job the viewer may not access returns 404 (employees must be actively assigned).
- Cancelled jobs are refused for everyone.
- `FINAL_STATUSES` jobs are refused for non-admins, so employees cannot edit completed jobs.
- A field is applied only if it differs from the stored value (`exclude_unset` plus a diff), and the audit lists only the changed fields.
- A non-null `vehicle_id` goes through `_check_vehicle`: the vehicle must belong to this customer and be active.

How the frontend compares:

- **Permissions match.** The button shows when `readOnly` is false (`JobDetailPage.tsx:57,79-85`), and `readOnly` is `cancelled || (closed && !isAdmin)`. Employees only ever see jobs they are assigned to, so the access rule is respected. Tests cover a cancelled job (both roles), a completed job (employee hidden, admin shown) and an open job (employee shown).
- **The vehicle must belong to the customer.** The list is `GET /vehicles?customer_id=<job customer>`, which returns active vehicles by default. The backend enforces ownership as well. For employees, `vehicle_repository.visible_to` includes every vehicle of a customer they have an open job for, so the list is complete.
- **Clearing sends the right null.** An empty due date sends `due_date: null` (tested). "No vehicle" sends `vehicle_id: null`. When the vehicle field is hidden, `vehicle_id` is left out, so it stays unchanged.
- **Unchanged fields.** `title`, `description` and `due_date` are always sent, but the backend's diff means unchanged values are neither written nor audited.
  - **N4.** `title.trim()` and `notes.trim() || null` are sent. If a stored description has leading or trailing whitespace, or a trailing newline from an import, saving an unrelated change quietly rewrites it and audits `description`. This is low impact. Sending only the fields that changed would avoid it.
- **N5.** Whether the vehicle field shows depends on `GET /services?active=true` (`JobEditDialog.tsx:19-25`). If that query fails, or the service has since been deactivated, a job with no vehicle shows no vehicle field and gives no hint why.
- **N6.** "No vehicle" is offered even when the service needs a vehicle. The backend accepts it, and New Job does not enforce a vehicle either, so this is consistent. The owner may want a warning there.
- **N7.** The "Job details saved." notice (`JobDetailPage.tsx:88-92`) never clears. It stays through later edits, and it is still on screen after a later edit fails.
- **N8.** `decodeURIComponent(hash.slice(1))` (`JobDetailPage.tsx:37`) throws a `URIError` on a malformed hash such as `/jobs/21#%E0`, from inside an effect, which can blank the page. Wrap it in try/catch. This takes a crafted URL, so it is a note.

## 4. Role leaks

No leaks found.

- The catalogue link in New Job is admin-only (`ServicePicker.tsx:79-86`), and tests check both roles.
- `/services` and `/services/:id` sit under `RequireAdmin` (`routes.tsx:54-56`).
- The Admin nav group is shown to admins only, and tests check this.
- The unassigned and overpaid tiles are admin-only.
- Employees get "Exports" in the nav and as the page title. The "Reports are for admins" notice is gone and the collections report is never fetched, which is tested.
- Edit job is never offered where the backend would refuse it (see 3).
- Employees may add a vehicle from New Job. The backend allows this and makes the employee responsible (`vehicle_service.py:264-282`), and the new hint "You will be responsible for this vehicle." is accurate.
- "You are assigned so you can keep working on it. An admin can change this." is shown only to employees.

## 5. Accessibility

What is right:

- **Badges.** The text is always shown. All five token pairs pass AA by my calculation: success `#17692f/#e6f4ea`, warning `#8a4b00/#fff4e0`, danger `#b42318/#fdecea`, info `#1f4fb4/#e8effc` and neutral `#4a5568/#eef2f7` all come out at roughly 5.5:1 or better. The `role="status"` wrapper for "reading…" is kept in `ChecklistPanel`.
- **Icons.** They are `aria-hidden="true"` and `focusable="false"` and are never the only label. Tests check this.
- **Nav.** The landmark is still `nav aria-label="Main"`. Groups are `role="group"` with `aria-labelledby` pointing at the visible headings, and New Job is the first link. Page headings are unchanged (`h1` per page; "Documents needed" is an `h2`).
- **Dialogs.** These reuse `Dialog`: focus moves to the first field, Tab is trapped, Escape is blocked while saving, and focus returns to the opener. The wide Add-service dialog scrolls inside itself (`pages.css:117-127`).
- **Target size.** `.btn-quiet` keeps `.btn`'s `min-height: var(--target-size)`. The document picker's checkboxes use `label.check`, which has a 44px minimum height. The per-type controls carry visually hidden names such as "Required: Photo" and "Note for Photo (optional)".
- **Header.** On narrow screens the role label is now hidden only visually, so the user-menu button still announces "(Employee)" or "(Admin)".

### S4 (should-fix): tile links do not include the number

`DashboardPage.tsx:33`.

The whole tile is clickable through the `.tile a::after` overlay, but the link's accessible name is only the label. A screen-reader user tabbing through hears "Overdue, link", "Pending, link" and so on, with no counts, and the "(needs attention)" text is outside the link too. Put the value inside the link, for example `<Link to={t.to}><span className="visually-hidden">{t.value} </span>{t.label}</Link>`, or set `aria-label={`${t.label}: ${t.value}`}`. Also consider moving the "(needs attention)" text inside the link.

### Notes

- **N9.** The catalogue link opens a new tab without saying so (`ServicePicker.tsx:82`). Add "(opens in a new tab)", visible or visually hidden.
- **N10.** The focus ring disappears on hover for focused quiet and primary buttons. `.btn-quiet:hover { box-shadow: none }` (`base.css:74`) and `.btn-primary:hover { box-shadow: var(--shadow-hover) }` (`:82`) come after `.btn:focus-visible`, so they override the ring. Add `:focus-visible` to those hover rules, or put the hover shadow on `:hover:not(:focus-visible)`.
- **N11.** `activeTone(false)` is `danger`, so every "Inactive" badge (services, categories, users, requirements) is red like an error. `neutral` would read better. This is a style choice.
- **N12.** No issue: the nav label "Documents to review" matches the page `h1` (`DocumentsPage.tsx:50`).

## 6. Test quality

I compared every changed test file against `dcdd486`. **No test was weakened.**

- **`^Edit(?! job)` regex** (`Jobs.test.tsx`, `CancelledJob.test.tsx`). The new "Edit job" button would otherwise match `/Edit/` or `/^Edit/`. The narrowed regex still finds the fee Edit button, and `CancelledJob.test.tsx` adds an explicit `queryByRole('button', {name: 'Edit job'})` null check. In `Jobs.test.tsx` the employee "no fee Edit" check stays meaningful, and an employee seeing "Edit job" on an open job is intended and tested in `JobEdit.test.tsx`.
- **`Services.test.tsx`.** The label changes follow the new wording. The "notice gets focus after add" assertion was replaced with "the new service page opens", because the behaviour changed on purpose. The 409-at-Code test was kept. The variable-fee test no longer types a code (it is automatic now), and the new `ServiceDialog.test.tsx` asserts the generated code exactly (`PASSPORT_PHOTO_2_COPIES`).
- **`NewJobAddService.test.tsx`.** 19 tests were deleted, and they all tested the removed in-wizard form. The replacements assert there is no add button or form for either role, and that admins get the link with the right `href`, `target` and `rel`.
  - The "lost answer" and "taken code retries with a suffix" tests have no equivalent for the new dialog (see S1).
  - **N13.** `setup()` still carries dead options and routes (`postService`, `postRequirement`, `existing`, `reqListCalls`, the POST routes). Remove them.
- **`Guards`, `session`, `Reports` and `Receipts` tests.** Only the wording changed, and each still asserts the same behaviour. `Reports.test` adds a negative check.
- **New tests are meaningful.**
  - `ServiceDialog.test.tsx`: exact request bodies, partial failure followed by Try again posting only the missing document, no documents posted after a refused service, locked fields, and edit, deactivate (with confirmation) and activate on the service page.
  - `JobEdit.test.tsx`: exact PATCH body including `due_date: null`, vehicle change, role and status visibility, and the payments anchor.
  - `Shortcuts.test.tsx`: every tile `href`, the unlinked tiles, a tile actually driving the `/jobs` query, and the customer row's New job link.
  - `NewJob.test.tsx`: Add vehicle keeps the other fields, selects the new vehicle, and the job posts `vehicle_id: 77`.
  - `AppShell.test.tsx`: groups, icons `aria-hidden`, avatar.
- **Missing tests (should add with S1/S3):**
  - a lost service response followed by a retry;
  - a requirement 409 on retry;
  - clearing the vehicle sends `vehicle_id: null`.

## 7. Visual regressions in CSS

- **Receipt printing is unaffected.** The app has no `@media print` styles. Receipts print from the server-rendered PDF inside an iframe (`ReceiptPrint.tsx:77`), so app CSS never reaches it.
- **Narrow screens.**
  - `.page-head` and `.actions` wrap, so "Edit job" and the "Edit service / Deactivate service" pair drop under the heading. Tiles use `minmax(11rem, 1fr)`, which still fits at 320px.
  - The header wraps and now carries the avatar and the search icon. It is still fine at 320px.
  - `.card` padding grew to `--space-5`, and dialogs are `.card`. At 375px the dialog keeps about 300px of content width, which is fine.
  - **N14.** `.badge` uses `white-space: nowrap`. Inside tables this is fine (`.table-wrap` scrolls), but in `ChecklistPanel` rows outside a table a long badge such as "Uploaded, no check needed" can push past the card edge at 320px. Allow wrapping below about 480px, or set `max-width: 100%` with `white-space: normal`.
  - **N15.** Upper-case `th` with letter-spacing makes every table wider, so there is more sideways scrolling on phones. This is cosmetic.
- **Dialogs.** No regression. They still scroll, and `.plain-fieldset` resets the fieldset's default border and min-width so nothing overflows.
- **Row hover.** `tbody tr:hover` applies to every table, including the payment and fee tables. It is harmless.

## S2 (should-fix): the catalogue link never refreshes the New Job service list

`ServicePicker.tsx:20-24,82`; `App.tsx:6`.

The owner chose "admins get a link to the Service catalogue in a new tab" so that a half-filled New Job form is kept. But the global `refetchOnWindowFocus: false`, together with `staleTime: 5 min` on `['services','active']`, means the new service **does not appear** when the admin switches back to the New Job tab. The only ways to get it are waiting five minutes or reloading, and reloading loses the form, which is the very thing the new tab was meant to protect.

Scenario: an admin is halfway through a job for a walk-in customer and finds that "Udyam registration" is missing. They add it in the new tab and come back, and it is not in the Service list.

Fix: set `refetchOnWindowFocus: true` on the services query in `ServicePicker`, or add a small "Refresh list" button next to the link. Add a test for whichever is chosen.

## Summary of findings

| ID | Grade | Where | Finding |
|---|---|---|---|
| S1 | should-fix | `CatalogueDialogs.tsx:259-264` | Lost-response recovery dropped. A retry gets a 409 dead end, a workaround can create a near-duplicate service, and the ticked documents are never attached. |
| S2 | should-fix | `ServicePicker.tsx:20-24,82`; `App.tsx:6` | A service added in the new catalogue tab never shows in the open New Job form without a reload, which loses the form. |
| S3 | should-fix | `CatalogueDialogs.tsx:274-288` | A lost answer on a document POST makes every "Try again" fail with 409. |
| S4 | should-fix | `DashboardPage.tsx:33` | Tile link names lack the count ("Overdue, link"). |
| N1-N3 | note | `CatalogueDialogs.tsx` | Code collisions, a cleared code silently made random, saving allowed while document types failed to load. |
| N4-N8 | note | `JobEditDialog.tsx`, `JobDetailPage.tsx` | Trim rewrites whitespace, vehicle field depends on the services query, "No vehicle" for vehicle services, sticky saved notice, `decodeURIComponent` throw. |
| N9-N11 | note | various | New-tab warning, focus ring lost on hover, Inactive shown as danger. |
| N13 | note | `NewJobAddService.test.tsx` | Dead setup options. |
| N14-N15 | note | `base.css` | Badge nowrap outside tables, wider upper-case headers. |

There are no blocking findings. The contract use, the tile-to-filter counts, the Edit job permissions and the role gating are all correct. No tests were weakened, and frontend tests, typecheck and lint pass at `90eb6ee`.

## Resolution

| Finding | Outcome |
|---|---|
| S1 lost reply on create | Fixed in 5855832. On a 409 the dialog re-reads the services and reuses the active service with the same name and category, then posts the ticked documents. If only a switched-off service has that name, it says so and attaches nothing. Tests ported and added. |
| S2 new service not seen in New Job | Fixed: the services query refetches on window focus (staleTime 0). The test keeps the form's values. |
| S3 requirement 409 on retry | Fixed: "already lists" counts as added. Tested. |
| S4 tile link names | Fixed: names include the count ("Overdue: 2"). |
| Notes | All fixed in 5855832: save blocked while document types fail to load, Edit job notes kept as typed, hash decode guarded, saved notice clears, focus rings kept on hover, Inactive badge grey, badges wrap on narrow screens, dead test setup removed, "(opens in a new tab)" added. |
| Trial finding (owner's look) | The "+" on the nav "New Job" button was grey on blue. Fixed in 5855832 to use the button's white text colour. |
| e2e spec | counter-flow used the old link name "Update status". Updated to "Open job" in a6eb109. e2e passes. |

Checks at 5855832: frontend 575 tests passed, e2e passed.
