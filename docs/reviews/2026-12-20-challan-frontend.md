# Review: e-Challan frontend ("View challan")

- Date: 2026-12-20
- Branch reviewed: `feat/frontend-challan-check` (1c4c6fe schema, 5eb9ddd feature), diffed against `owner/challan-contract`
- Backend compared: `feat/backend-challan-check` d6ed244 (`challan_service.py`, `challan_runner.py`, `challan_repository.py`)
- Files: `frontend/src/components/ChallanCheck.tsx` (new), `ChallanCheck.test.tsx` (new), `pages/VehiclesPage.tsx`, `pages/CustomerDetailPage.tsx`, `pages/VehicleDetailPage.tsx`, `pages/VehiclesTab.test.tsx`, `styles/pages.css`, `api/schema.d.ts`

## Checks run

`bash scripts/check.sh frontend` on a `git archive 5eb9ddd` export (scratch dir, deleted afterwards): **exit 0**.
npm ci PASS, TypeScript build PASS, ESLint PASS, tests PASS (58 files, 869 tests).

## Verdict

No blocking bugs. Two should-fix items affect the main flow: focus after the CAPTCHA appears or changes, and "New picture". Fix them before merging. The rest are small.

## Blocking

None.

## Should fix

### S-1 Focus is never put in the CAPTCHA box, and is lost after a wrong answer or after closing a picture
`ChallanCheck.tsx:301` (`data-autofocus`), `Dialog.tsx:45`, `ChallanCheck.tsx:174`, `ChallanCheck.tsx:192-194`

- Problem: `Dialog` reads `data-autofocus` only once, when it mounts. At that moment the body shows "Opening…" because `check` is still null until the POST answers, so focus goes to **Close**. When the CAPTCHA step appears later, nothing focuses the input. After a wrong answer, `CaptchaStep` remounts (`key={captcha_version}`). The input that had focus is removed and focus falls to `<body>`. The same happens when "Close picture" swaps `PictureViewer` back to `Results`: the "View picture" button that opened it no longer exists.
- Scenario: the employee clicks View challan and starts typing the letters. The typing goes nowhere. After a wrong answer the employee types the next attempt, and that goes nowhere too. With focus on `<body>`, **Escape no longer closes the dialog** because `onKeyDown` is on the dialog element. Tab also starts outside the dialog. The tests don't catch this because `user.type` clicks the input first.
- Fix: in `CaptchaStep`, focus the input on mount with a ref and `useEffect(() => ref.current?.focus(), [])`. Because of the key, this also runs after every new picture. In `ChallanDialog`, remember which item's picture was opened. On "Close picture", focus that row's "View picture" button, or the dialog heading with `tabIndex={-1}`. Add a test: after the poll shows the CAPTCHA, `document.activeElement` is the input, without clicking it first.

### S-2 "New picture" shows no loading state, and the old picture stays answerable
`ChallanCheck.tsx:266-270, 319`, `ChallanCheck.test.tsx:130`

- Problem: the backend's `request_new_captcha` only sets `refresh_requested = True` and returns the check unchanged: same `captcha_version`, same `captcha_png`. The runner bumps `captcha_version` some seconds later (`challan_runner.py:222`). So after the 202, `CaptchaStep` is not remounted. The old picture stays visible, the input and **Get details** are re-enabled, and nothing says a new picture is coming. The test mocks `new-captcha` returning `captcha_version: 4` straight away, which the real backend never does.
- Scenario: the employee clicks New picture, sees the same letters, and types them. The backend either returns 409, which the brief says it will ("a new picture is loading"), so the employee sees a confusing error. Or, on d6ed244, which has no such check in `answer()`, it accepts the answer. The runner then types old letters into a refreshed CAPTCHA, and one of the 3 tries is lost.
- Fix: after `fresh` succeeds, set local `waitingNew = true`. Then hide or dim the picture, disable the input and both buttons, and show "Loading a new picture…" (also in the live region). The state clears itself when the poll brings a new `captcha_version`, because the key remounts `CaptchaStep`. Change the test mock so `new-captcha` returns the same version and only a later GET returns the new one.

### S-3 A poll that was already in flight can overwrite the answer's result
`ChallanCheck.tsx:257-265` (`onDone` → `setQueryData`), `ChallanCheck.tsx:104`

- Problem: the poll runs every 1.5 s. If a GET is in flight when the employee presses Enter, the POST `/answer` reply (`checking`) is written with `setQueryData`. Then the older GET reply (`waiting_captcha`, same version) arrives and replaces it. TanStack Query does not drop a fetch result because the data was set by hand after the fetch started.
- Scenario: the employee submits, sees "Reading the challans…", and the CAPTCHA form flashes back with an empty box for about 1.5 s. If they type again in that window, they get a 409 "No CAPTCHA is waiting". The same can happen after "New picture".
- Fix: in both mutations add `onMutate: () => qc.cancelQueries({ queryKey: checkKey(check.id) })`, so the stale GET is cancelled before the POST. Optionally, ignore a GET reply whose `updated_at`/version is older than the cached one.

### S-4 The 3-minute give-up does not match the server's timings
`ChallanCheck.tsx:17, 110-114`; backend `START_TIMEOUT = 3 min`, `PICTURE_TIMEOUT_MS = 30 s`, `LEASE = 90 s`

- Problem, case 1, `starting`: the server fails an unclaimed check after exactly 3 min from `created_at`, with a useful message ("Ask the admin to check that the background worker is running"). The client also gives up at 3 min, counted from when it first saw the status. On a new check the two race. The client usually wins and shows "The e-Challan site is taking too long", which hides the real cause (the worker is down).
- Problem, case 2, `checking`: the server has no overall limit while the runner keeps its 90 s lease. Reading a long list can legitimately take more than 3 min, because each picture can take up to 30 s plus the page time. For example, 4 challans × 2 pictures ≈ 4–5 min. The client stops polling and tells the employee the site is too slow while the check is still working.
- Scenario: a vehicle with several challans that have pictures. At 3:00 the dialog says "taking too long". The employee clicks Try again, which resumes the same open check, so it does recover. But the message was wrong, and the employee may leave first.
- Fix: for `starting`, give up a little after the server, for example at 3 min 30 s, so the server's `failed` message is shown. For `checking`, either drop the client limit, since the server's lease ends dead checks with `failed`, or slow polling to about every 10 s after 3 min and keep saying "Still reading…" instead of stopping. Update the "stops after about three minutes" test.

## Nice to have

### N-1 A failed first poll is a dead end
`ChallanCheck.tsx:157-162`. If GET `/challan-checks/{id}` fails before any data arrives (network or 5xx after the 3 default retries), the dialog shows the error with no **Try again** button. Polling quietly continues. Add the same Try again button as the other error states.

### N-2 Closing the dialog keeps a server slot busy for up to 5 minutes
`ChallanCheck.tsx:38-41`. There is no cancel endpoint. An employee who opens View challan and then closes it leaves a `waiting_captcha` check open until it expires, and only `CHALLAN_MAX_OPEN` (3) can be open at once. Reopening resumes it, which is good. But three quick open-and-close actions on different vehicles cause 429s for everyone for 5 minutes. This needs a contract change ("POST …/cancel"), so it is for the owner to decide. At least say "Closing does not stop the check; it ends by itself in 5 minutes" in the dialog.

### N-3 Live-region chatter
`ChallanCheck.tsx:229-231` plus `Loading` (`Status.tsx:13`, its own `role="status"`) plus the `role="alert"` errors. Each state change can be announced two or three times: "Opening the e-Challan site." plus "Opening the e-Challan site…", or "The check did not finish." plus the alert text. Use `<Loading>` without its status role here, or drop the extra announcement for states that already have an alert.

### N-4 CAPTCHA picture errors and expiry at 0:00
`ChallanCheck.tsx:282-286, 311-314`. The `<img>` has no `onError`. If the picture returns 404 (expired, or between versions), a broken-image icon shows with alt "CAPTCHA picture". Add `onError` to show "Picture not available, press New picture". When the countdown reaches 0:00, disable Get details and say "Time is up, waiting for the site…". The next poll will show the server's `expired` message.

### N-5 `maxLength={6}` is a guess
`ChallanCheck.tsx:308`. If the e-Challan CAPTCHA is ever longer than 6 characters, the extra letters are cut off without warning and a try is wasted. Confirm the length from the portal pages captured during the lookup session, or allow about 10.

### N-6 "Last checked" line
`ChallanCheck.tsx:56-63`. `no_records` uses `formatDate` while `done` uses `formatDateTime`. Use the same format for both. "Last check did not finish" has no time. When the newest check is still open, the line disappears even if an older finished result exists. Asking for `limit=5` and taking the first final one would keep it.

### N-7 Results table column order
`ChallanCheck.tsx:341-359`. The row header (challan number) is the 6th cell. On phones, `TableWrap` cards read best when the identifying cell comes first. Put Challan number first. A null `total_amount` would read "- to be paid". It cannot happen for `done` on the current backend, but a fallback ("Amount not shown") would be safer.

### N-8 Removed assertion in `VehiclesTab.test.tsx:613`
The old line `expect(screen.queryByText(/Challan/i)).toBeNull()` guarded against the challan list that was removed in the December client changes. It had to go, because the page now has a "View challan" button and a "Last checked" line. The change is justified. The CAPTCHA and lookup guards stay, and `ChallanCheck.test.tsx` covers the vehicle-page button (`open()` uses `/vehicles/5`). Coverage of "no old challan table on the vehicle page" was lost, though. Add `expect(screen.queryByRole('table', { name: /challan/i })).toBeNull()` and assert the one `View challan for KA01AB1234` button instead. No test covers the button on the customer's Vehicles tab (`CustomerDetailPage.tsx:473`). Add one.

### N-9 StrictMode double start in dev
`ChallanCheck.tsx:96-98`. In development the mount effect runs twice, which sends two POSTs. The backend's start lock makes the second return the same check, so nothing breaks. A `startedRef` guard would keep dev logs and audit rows clean (the second POST does not audit, since it returns the existing check).

### N-10 Small duplication
`secondsLeft` (`ChallanCheck.tsx:242-246`) repeats the time-zone handling in `lib/format.ts` (`hasZone`). Export and reuse it.

## What's fine

- **Polling lifecycle:** `useQuery` stops when the dialog unmounts (tested). `refetchInterval` stops on final statuses and after a stall. "Try again" switches to a new query key, so late replies for the old check cannot reach the new one. Background tabs don't poll (TanStack default).
- **CAPTCHA basics:** `key={captcha_version}` clears the input and the error on every new picture (tested). The form submits on Enter. Double submit is blocked by `busy` in both the button and the submit handler. `autoComplete="off"`, `autoCapitalize="off"`, `spellCheck={false}`. A 409 shows the server's message, and the next version change clears it. The `?v=` query beats caching, and the server sends `no-store`.
- **Blob URLs:** `PictureViewer` creates the object URL only if the request was not aborted, and revokes it in the effect cleanup on picture change and on unmount. No leak. 404/410 show the 7-day message (tested).
- **Errors:** 429 uses `Retry-After`. 422 hides Try again. Server `message` is shown for `failed`/`expired` (all tested).
- **Money:** `formatMoney` parses the decimal strings and formats ₹ with 2 decimals. Fine for display.
- **Rows:** the button sits inside `ClickableRow`. `isPlainRowClick` ignores button clicks and portal clicks, so neither the button nor anything inside the dialog navigates to the vehicle page.
- **Accessibility basics:** the accessible name "View challan for {registration}" contains the visible label. The dialog is named, traps Tab, and restores focus to the opener on close. The table has a caption, column headers and a row header. "View picture for challan …" names are unique. The picture has a descriptive alt.
- **375 px:** the results use `TableWrap` cards on phones, the CAPTCHA picture scales to 100% (max 20rem), and the picture viewer caps height at 60vh.
- **AGENTS.md security:** the CAPTCHA loads over the cookie session (`credentials: 'include'`) and pictures through `getBlob`, so no URL acts as a credential. No secrets or `.env` access. Aadhaar/PAN masking is not relevant here, and the owner has dropped masking. Audit of starts and picture views is on the backend. No new dependencies. `schema.d.ts` is regenerated from the contract branch and type-checks.

## Resolution (owner, 20 Dec 2026)

Fixed in `feat/frontend-challan-check` commit 860abec (on 5eb9ddd); no contract change.

- S-1: the CAPTCHA input takes focus when the step appears and on every new picture; closing a picture returns focus to its "View picture" button; focus never falls to the body. Tested with `document.activeElement`.
- S-2: after "New picture" the dialog shows "Loading a new picture…" and disables the form until `captcha_version` changes; a 409 on answer says so and keeps polling. The test mock now changes the version only on a later poll.
- S-3: in-flight polls are cancelled before each POST; a held-back stale poll no longer brings the form back (tested).
- S-4: "starting" gives up at 3.5 min (after the server's 3 min); "checking" polls up to 9 min, every 3 s after the first minute, with "Still reading the challans…" (the server's own limit is 6 min after the answer).
- N-1, N-3, N-4, N-6, N-7, N-8, N-10 fixed. N-2 (cancel endpoint), N-5, N-9 not done.

Checks on the combined build: frontend 914 passed, e2e passed.
