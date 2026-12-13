# Review: departments (client Phase 3), frontend

- Branch reviewed: `feat/frontend-departments` at `ca002a0` (local)
- Base: `owner/departments-contract`
- Diff: `git diff owner/departments-contract...feat/frontend-departments` (18 files, +1201 / -24; 510 of the added lines are the regenerated `schema.d.ts`)
- Reviewer: review agent, 13 Dec 2026

## Verdict

**Approve with should-fix items. No blockers.**

The work matches the contract. `schema.d.ts` is exactly what `scripts/gen_frontend_api.sh` produces from the contract: I regenerated it in the scratch worktree and `git status` showed no change. Things I checked that are correct:

- **`api.putForm`** follows `postForm`. It goes through the same `request()`, which adds `X-CSRF-Token` to every non-GET request and only sets `Content-Type: application/json` when there is no `form` (`lib/api.ts:231-234`). The browser therefore sets the multipart boundary itself. The 401/403/CSRF error mapping is the same as for every other call. The form field is `file`, which matches `Body_set_*_logo_put`.
- **Logo image handling.** `failed` is keyed by version (`Logo.tsx:35-40`), so a broken image falls back to initials once and does not loop. A new upload (new version) tries the image again. The size is fixed by the `.logo-*` box, so there is no layout shift. `alt=""` and `aria-hidden` initials are right, because the name is always printed beside the logo. `?v=logo_version` busts the cache, and the backend makes `logo_version` a never-reused sequence id.
- **Cache invalidation after upload or remove.** The prefixes `['service-categories']`, `['services']` and `['service']` cover every list and detail key that shows a logo: the Departments grid, the department page, the admin lists, `['service', id, 'admin']` and the New Job `['service', id]`. No new key collides with an existing one with different data. The new keys all differ from the existing keys in their full form, and the `['service', id]` / `['service', id, 'admin']` / `['service', id, 'requirements']` prefixes all refer to the same service.
- **Access control.** `LogoPicker` and the "Shown under" select only render inside `CategoryDialog`/`ServiceDialog`. Those are used only by `ServicesPage` and `ServiceDetailPage`, which sit under `<RequireAdmin>` (`routes.tsx:59-61`). A test covers employees (`CatalogueLogos.test.tsx:152`). The Departments pages only call the list/detail GETs employees already use. The backend stays authoritative.
- **New Job preselect.** Non-numeric, zero or negative `service_id` gives no request. An unknown or inactive service is not preselected. A service the employee picks always wins over the URL, including one picked while the URL fetch is still pending. Arriving from a department card does not count as unsaved changes, and changing the service does.
- **ServicePicker order.** The only change is that items inside each category group now keep the server's `sort=popular` order (popular, then `sort_order`, name, id). Groups are still ordered by the admin's category order. It also removes an in-place `.sort()` on cached data, which used to mutate the array that `JobEditDialog` shared through the old `['services','active']` key. No existing test changed apart from the expected nav list (`AppShell.test.tsx:35`, Departments added) and fixtures gaining the new required fields. No test was weakened or deleted (rule 10).
- **Accessibility.** Cards are real links inside a `<ul>`. Their accessible name is the department or service name plus the count or fee. They get the global `:focus-visible` ring (`base.css:22`), and the grid collapses to one column on narrow screens (`minmax(11rem, 1fr)`).

There are two should-fix items. Both are cases where an error is not shown to the employee.

## Should fix

### S-1: The Departments grid says "0 services" for every department when the services request fails

`frontend/src/pages/DepartmentsPage.tsx:13-19, 39`

`counts` is built from `services.data ?? []`. The label is blank only while `services.isPending`. If the services request fails (network, 5xx, an expired session caught on that request only), `isPending` is false and `n` is `undefined`. Every card then shows **"0 services"**, and there is no error notice or retry. `services.isError` is never read.

**Failure scenario:** On a slow connection, the categories request succeeds and the services request times out. The employee sees "Income Tax: 0 services", "Passport: 0 services"… This reads as "this centre offers nothing here". They may tell a walk-in customer the service is not available, or call the owner to say the catalogue is broken.

**Fix:** When `services.isError`, leave the meta line blank, or show it once above the grid as an `<ErrorNotice onRetry>`. Never show "0 services" without data. Add a test with the services request returning 500.

### S-2: New Job silently drops a `service_id` that cannot be loaded or is switched off

`frontend/src/pages/NewJobPage.tsx:33, 56-63` (compare the customer case at line 172)

If `GET /services/{id}` fails (404, 403, network, or `1.5` giving a 422) or returns an inactive service, `urlService` is `null`. The page then shows "Choose a service" with no explanation. The customer preselect next to it shows an `ErrorNotice` with retry when its URL fetch fails. For services, a transient network error is indistinguishable from "this service does not exist", and there is no retry.

**Failure scenario:** An admin switches off a service while an employee has the department page open (the department list is not refetched). The employee clicks the card and lands on New Job with nothing chosen and no reason given. They assume the click did not register, go back, and click again, with the same result. The same happens on a flaky connection, where a retry would have worked.

**Fix:**
- When `serviceFromUrl.isError`, show an `ErrorNotice` with retry under step 1, as for the customer.
- When the service loaded but `!is_active`, show a short notice such as "That service is switched off. Choose another."
- Parse `service_id` with the existing `positiveId` helper (`lib/admin.ts`) instead of `Number(...) || 0`, so `1.5` or `1e3` never become requests.

The existing test "does not preselect a switched-off service" (`Departments.test.tsx:130`) should then also assert the notice.

## Nits

### N-1: "Create another job" preselects the same service again

`frontend/src/pages/NewJobPage.tsx:23, 33`. `onAnother` only remounts the wizard, and `?service_id=` stays in the URL, so the next job starts with the same service already chosen. `customer_id` already behaves this way, and keeping the service may even be what a counter wants. Confirm with the owner. If it is not wanted, `navigate('/jobs/new', { replace: true })` in `onAnother`.

### N-2: Clearing a preselected service does not count as unsaved

`frontend/src/pages/NewJobPage.tsx:130-131`. If the employee sets the picker back to "Choose a service" while a URL service exists, then `service` is `null` and `beforeDirty` is false, even though they changed something. The impact is low, because nothing typed is lost. A fix is `pickedService !== undefined && pickedService?.id !== urlService?.id`.

### N-3: The logo picker saves at once inside a Save/Cancel dialog

`frontend/src/components/LogoPicker.tsx:76-90`, used in `CatalogueDialogs.tsx` category and service dialogs. Choosing a file uploads immediately, and "Remove picture" deletes immediately. The dialog's Cancel does not undo either, but the only visible hint is the file-type rule. Add a sentence such as "The picture is saved as soon as you choose it; Cancel does not undo it."

### N-4: The picker preview says nothing to screen readers

`LogoPicker.tsx:74`. The preview `Logo` is decorative, so a screen-reader user can only tell that a picture exists because "Remove picture" is present. Add visually hidden text such as "Current picture: none" / "Current picture set", or make the status text say so.

### N-5: `LogoPicker` keeps its own copy of `version`

`LogoPicker.tsx:23`. `current` is taken from the prop only once. If the dialog stays open while the record is refetched, for example after another admin's change, the picker keeps showing its old version. Today the dialog is recreated on each open, so this is harmless. Mentioned only for later reuse.

### N-6: An unreachable 404 branch

`DepartmentPage.tsx:28`. `departments` is a list request, so it never returns 404. A missing department is already handled at line 32. The branch is harmless and can be removed.

## Checks run

In a detached scratch worktree at `ca002a0` (`/private/tmp/claude-501/s/557903006055/scratchpad/review-fe3`, removed afterwards):

| Check | Result |
|---|---|
| `bash scripts/check.sh frontend`: npm ci | PASS |
| TypeScript build (`tsc` + `vite build`) | PASS (existing >500 kB chunk warning only) |
| ESLint | PASS |
| Vitest | PASS: 40 files, 635 tests |
| `bash scripts/gen_frontend_api.sh` then `git status frontend/src/api` | no change: `schema.d.ts` matches the contract |

No e2e was run, as instructed. S-1 and S-2 were found by reading the code, and both depend on a single condition that can be read directly from it (`isPending` vs `isError`, and `urlService = null`). I did not add throwaway tests for them.

## Contract

No mismatches. Query parameters (`tab`, `active`, `sort=popular`, `category_id`), `CategoryCreate.tab` / `CategoryUpdate.tab`, `logo_version`, the multipart `file` field, and the logo PUT/DELETE/GET routes all match `docs/contracts/openapi.json` on the base branch. No contract change is requested.

## Resolution (13 Dec 2026)

Fixed in 751762b on `feat/frontend-departments`:

| Finding | Outcome |
|---|---|
| S-1 | Error notice with retry when the services request fails; no false "0 services". Test added. |
| S-2 | `service_id` parsed with `positiveId`; load failure shows a retryable notice; a switched-off service says so. Tests added. |
| N-1 | Owner decision: "Create another job" drops `service_id`. Test added. |
| N-2, N-3, N-4, N-6 | Fixed (clearing counts as unsaved; "saved straight away" hint; picture status for screen readers; dead branch removed). |
| N-5 | Left as a note. |

Frontend check after the fixes: 640 tests passed.
