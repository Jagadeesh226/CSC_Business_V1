# Review: Phase 6.5 vehicles, expiries, reminders, lookups, notifications and exports (frontend)

- Branch: `feat/frontend-vehicles-expiries` at `f2b6435` (4 commits over `origin/main`, frontend only)
- Scope: `git diff origin/main..HEAD`, 34 files. Covers `VehiclesPage`, `VehicleDetailPage`, `VehicleFormDialog`, `VehicleExpiriesPanel`, `RemindersPanel`/`RemindersPage`, `VehicleLookupsPanel`, `CaptchaPrompt`, `WhatsAppLink`, `NotificationBell`/`NotificationsPage`, `lib/notifications.ts`, `ExportsSection`, `lib/vehicles.ts`, the `api.ts` additions (`put`, `getFile`, `filenameFrom`), routes and tests
- Checked against: the owner-approved Phase 4/5/6 rules, `backend/app/services/vehicle_service.py`, `reminder_service.py`, `lookup_service.py`, `workers/lookup_handler.py`, `report_export_service.py`, `schemas/report_export.py`, and the vehicles, reminders, vehicle_lookups, exports and reports routes

## Verdict

**Changes requested: 1 blocker, 2 should-fix, several minor items, 2 owner decisions.**

Most of the work is careful and matches the backend:
- Lists always mask chassis and engine numbers, even when the server sends them in full.
- Revealed values are never stored in a TanStack cache or the URL, and never logged. They live only in `useReveal` state, are dropped on unmount, and are hidden after an edit.
- WhatsApp links are used only when the server gives one, and open with `target="_blank" rel="noopener noreferrer"`.
- `include_whatsapp=false` is sent explicitly. This matters because the **backend default is `true`** for both `GET /reports/vehicles.xlsx` and `POST /exports`.
- Polling for lookups and exports runs only while something is in progress, and pauses while the tab is hidden.
- CAPTCHA blob URLs are revoked.
- Downloads happen only on click.
- The permission display (who may reveal, edit numbers, assign, deactivate) matches `vehicle_service`.

The blocker is a data leak of revealed numbers between vehicles. I reproduced it with a test.

## Findings

### B1 (blocker): revealed chassis and engine numbers carry over to the next vehicle page

- `frontend/src/pages/VehicleDetailPage.tsx:40-44, 58-59, 96-101`, with `frontend/src/lib/hooks.ts:57-85` (`useReveal`)
- **Cause:** `/vehicles/:id` keeps the same `VehicleDetailPage` instance when only `:id` changes, and `useReveal` never resets when `vehicleId` changes. So `shown = full.data ?? v` keeps showing the **previous** vehicle's full numbers under the new vehicle's heading.
- **Failure scenario:**
  1. An employee responsible for vehicle 5 reveals its numbers.
  2. They open vehicle 3 with Ctrl+K. Back/forward or any in-app link from one vehicle to another does the same.
  3. Vehicle 3's page now shows vehicle 5's full chassis and engine numbers.
  4. This happens even when the employee is not responsible for vehicle 3. On that page there is no "Hide numbers" button (only the "Only an admin or the employee responsible..." hint), so the numbers stay until the person leaves the page.
  5. The full values are now shown against the wrong vehicle, and anyone looking at the screen could copy them as vehicle 3's.
- **Verified:** I added a temporary probe test with the vehicle 5 reveal stub, Ctrl+K to vehicle 3 (assigned to someone else), and `expect(getByText('MA3EXAMPLE654321'))` on vehicle 3's page. It **passed**, which confirms the bug. I then deleted the probe, and `git status --porcelain` showed only `.claude/`.
- **Suggested fix:**
  - Remount per vehicle: render an inner `<VehicleDetail key={vehicleId} />` from the route component. This also resets the `saved`, `editing`, `showClosed` and `reminderPage` state, the panel notices, and the `activeId` ref in `VehicleLookupsPanel`. All of these carry over to the next vehicle today.
  - Also guard the display: `shown = full.data?.id === v.id ? full.data : v`.
  - Add a regression test for exactly this navigation.

### S1 (should-fix): untested safety behaviour (mutants that survive)

Each of these changes left the whole targeted test file green:
- **M8:** removing `full.hide()` after an edit save (`VehicleDetailPage.tsx:186`). Without it, the old revealed numbers stay on screen after the numbers were replaced.
- **M18:** `canNumbers = true` (`VehicleFormDialog.tsx:61`). This shows the chassis and engine inputs to an employee who is not responsible for the vehicle. The backend would refuse with 403, but the UI rule is untested.
- **M11:** removing `URL.revokeObjectURL` after an export download (`ExportsSection.tsx:269`). The same check exists for the vehicles Excel download (M10, killed), but not here.

Suggested fix: add one test for each.

### S2 (should-fix): an expired CAPTCHA tells the person to "Start a new lookup" while the button stays disabled

- `CaptchaPrompt.tsx:81-85` and `VehicleLookupsPanel.tsx:62`
- `list_lookups` does not expire late CAPTCHAs. Only `GET /captcha`, the answer POST and the worker maintenance pass (`expire_unanswered`) do. So after the client countdown reaches 0:
  - the lookup is still `waiting_for_captcha`
  - "Look up details" stays disabled (`!!running`)
  - polling continues every 2.5 s until the worker sweeps it
- The wait is short when workers are running. When no worker is running, the lookup stays stuck, the message is wrong, and polling never stops while the tab is open.
- **Suggested fix:** when `expired` becomes true, request the CAPTCHA image once. The backend then expires the lookup and returns 404, and the next poll shows "Expired". Alternatively, stop polling and say "Ending this lookup..." instead of "Start a new lookup" until the status changes.
- Related: a CAPTCHA that has already expired on the client is still fetched on mount (`CaptchaPrompt.tsx:25-43`). That fetch is harmless, and it actually triggers the server-side expiry.

### Minor

- **m1:** URL filters are passed through unchecked.
  - `VehiclesPage.tsx:127-128, 276-277`: `?category=foo`, `?bucket=x` or `?type=x` become 422 errors, and `?assigned_to=abc` sends `NaN`.
  - `RemindersPage.tsx:10`: `type` is not checked (`status` is).
  - Fix: check each value against `CATEGORIES`, `BUCKETS` and `EXPIRY_TYPES` and use a positive integer, as `RemindersPage` already does for `status`.
- **m2:** The bell's accessible name, "Notifications, N unread", does not contain its visible text "Alerts" (`NotificationBell.tsx:10-11`). This fails WCAG 2.5.3 (label in name), so a voice-control user saying "click Alerts" gets nothing. Use "Alerts, N unread" or change the visible text to "Notifications". The `99+` cap is also untested (M22 survived).
- **m3:** `WhatsAppLink.tsx:9` renders any server string as `href`. React 19 blocks `javascript:` URLs, and the backend only builds `https://wa.me/...`. Still, for defence in depth, render the link only when `link.startsWith('https://wa.me/')`.
- **m4:** "Request again" (`ExportsSection.tsx:249`) re-sends the stored filters, which include `include_whatsapp: true` if the first request had it. The person gets no chance to see or change that, and the full mobile numbers are exported again. Consider showing the filters, or opening the form prefilled.
- **m5:** The CAPTCHA countdown and export expiry use the client clock (`CaptchaPrompt.tsx:55-57`, `ExportsSection.tsx:50`). With clock skew the UI may lock the answer early, or keep offering it after the server deadline has passed. The server is authoritative, so this is only cosmetic. `pastExpiry` uses `Date.parse` instead of `toMillis`, so it would read a timestamp without an offset as local time. The backend does send offsets today.
- **m6:** The "Show inactive vehicles" checkbox only affects the main list. The customer's Vehicles tab (`CustomerDetailPage`) uses the backend default `is_active=true`, so inactive vehicles are silently hidden there.
- **m7:** In `CaptchaPrompt`, the `expired` guard in `submit` (`:61`) is redundant with the disabled input and button, and is untested (M16 survived). The `if (save.isPending)` guard in `SetDateDialog` is also untested (M12). I measured double submits directly (see below), and none got through, so these guards are belt-and-braces only.

### Owner decisions

- **O1:** Revealed numbers stay on screen indefinitely while the page is open, including while the tab is hidden or the person is away. Should they hide automatically after a few minutes, or when the tab is hidden?
- **O2:** The backend defaults `include_whatsapp` to `true` (`schemas/report_export.py:36`, `routes/reports.py:71-77`), but the owner rule says it should default to off. The UI is correct because it always sends `false`. Any other client, including a future one, gets the full mobile numbers by default. This needs a backend and contract change, which only the owner can approve.

## What I checked and ran

- `cd frontend && npm test`: exit 0, 23 files, **333 passed**.
- `bash scripts/check.sh frontend`: exit 0, "All required checks passed".
- Probe for B1, a temporary test file: passed, confirming the leak. Deleted afterwards.
- Double-submit probes on "Request export": `user.dblClick`, and two synchronous `fireEvent.click`s with a 50 ms server delay. Each produced exactly **1** POST, so no duplicates got through. Deleted afterwards.
- Mutation testing: 22 mutants, each applied in place, run against the relevant test files, then restored byte-for-byte (sha1 checked after each).
  - **Killed (16):**
    - M1: list mask bypass
    - M2: `rel` removed
    - M3: Excel WhatsApp default on
    - M4: export WhatsApp default on
    - M5: CAPTCHA URL not revoked
    - M6: lookup poll always on
    - M7: export poll always on
    - M9: export poll in background
    - M10: Excel URL not revoked
    - M13: reveal not gated
    - M14: 410 ignored
    - M15: past expiry ignored
    - M17: bell focus refetch removed
    - M19: lookup-finished invalidation removed
    - M20: reminders invalidation removed
    - M21: file-name path stripping removed
  - **Survived (6):** M8, M11, M12, M16, M18, M22 (see S1, m2 and m7).
- Read-through checks:
  - No `console.log`/`debug`/`info` in the source.
  - `reveal=true` appears only in the request URL, never in a cache key or the address bar.
  - Revealed values are never put into the edit form.
  - `formatDate` does not shift plain dates (no UTC parsing).
  - `days_left` and buckets come from the server's `business_today`.
  - Notification targets are built from server integer ids and fixed internal paths only.
  - `filenameFrom` strips path parts.
  - The bell refreshes every 60 s, pauses when the tab is hidden and refetches on focus.
  - The query cache is cleared on logout and session end (`useAuth.ts`, `Guards.tsx`), so the `['exports']` and `['notifications']` keys cannot leak between users.
- Afterwards, `git status --porcelain` showed only `.claude/` and this report.
