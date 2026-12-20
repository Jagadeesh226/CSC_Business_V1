# Review: Editorial Emerald redesign (`feat/frontend-emerald-redesign`)

- Date: 2026-12-21
- Reviewer: review agent
- Branch reviewed: `feat/frontend-emerald-redesign`, commits 95cc387, 3042dc5, 6c65458 and e4a02c6, on top of `origin/main` e3d47f9
- Scope: the full visual redesign (tokens, top bar, Home layout), the folded "?" help (`components/Help.tsx`), the Light/Dark/Auto theme (`public/theme-init.js`, `lib/theme.ts`, `components/ThemeSwitch.tsx`), and `/customers?new=1`
- Verdict: **Fix B-1 before merging.** The rest can merge as is or be fixed in a follow-up.

## Checks run

| Check | Result |
|---|---|
| `bash scripts/check.sh frontend` on the branch tip (exported with `git archive`, then `npm ci`) | **exit 0**: npm ci, TypeScript build, ESLint and tests all pass (62 test files, 918 tests) |
| Built `dist/index.html` | `<script src="/theme-init.js">` comes before the module script and the CSS link. `dist/theme-init.js` is present. Vite prints no warning about the classic script |
| Contrast of the token pairs (WCAG formula, my own script) | Results in the table below |
| Playwright run against the built app with the author's API mock, at 375×812, 768×1024 and 1280×900, in light and dark | Horizontal overflow on 19 routes: **none** while help is closed. Help popups: see B-1. Focus rings: see the accessibility section |
| `localStorage` made to throw (page init script) | No page errors. The dark device setting is followed, and the toggle still switches the theme for the visit |
| `/customers?new=1` end to end | The form opens. See S-3 for what happens to the URL afterwards |
| Print media with the dark theme on `/jobs/21` | Body text works out to `#e8eeea` (see S-2) |

Test changes: the branch only adds `ThemeSwitch.test.tsx`. No existing test was edited, skipped or deleted.

### Contrast (verified)

| Pair | Light | Dark |
|---|---|---|
| Text on page | 13.6 | 15.5 |
| Muted text on page / card / sunk | 5.7 / 6.2 / 5.3 | 8.6 / 7.8 / 6.5 |
| Link on page / card | 5.0 / 5.5 | 9.4 / 8.6 |
| Primary button text on fill (and on hover) | 5.5 (7.7) | 8.2 (10.0) |
| Text on forest bar / muted text on forest | 12.0 / 7.3 | 15.7 / 9.1 |
| Danger / warning / success / neutral text on own tint | 4.9 / 5.3 / 5.7 / 6.0 | 6.8 / 7.9 / 8.0 / 7.6 |
| Mint ink on mint | 10.5 | 9.1 |
| Control edge on white / on page | 3.4 / 3.2 | 3.8 / 4.2 |
| White on accent fills 1–8, the RTO gradients and WhatsApp | ≥ 5.1 | same fills |
| **Selected page tab against its track** | **1.17** | **1.20** |
| **Current nav tab background against the nav** | **1.09** | **1.40** |

All text and control pairs pass AA in both themes. The two bold rows are state indicators, covered in S-1.

## Blocking

### B-1: Help popups open off-screen, and on phones they widen the page

- Where: `frontend/src/styles/base.css:634-642` (`.help-body` uses `left: 0`, and `.page-head .help-body` uses `right: 0`, with `width: max-content; max-width: min(22rem, 80vw)`). Used at `pages/RemindersPage.tsx:31`, `pages/NotificationsPage.tsx:81`, `pages/ServicesPage.tsx:175`, `pages/VehiclesPage.tsx:310`, `pages/CustomerDetailPage.tsx:436`, `components/ExportsSection.tsx:82` and `components/VehicleScreenshotPanel.tsx:85`.
- Problem: the "?" sits right after a short page title at the left of the page, but inside `.page-head` the popup is pinned to the button's right edge and grows leftwards. I measured the left edge of the open popup at each width:
  - Reminders: x = −139 px (375 wide), −171 px (768) and −171 px (1280)
  - Notifications: −119 / −147 / −147 px
  - Service catalogue: −67 / −86 / −86 px

  The start of every line is cut off, and it cannot be scrolled into view. Outside `.page-head` the popup grows rightwards instead. On a 375 px phone, Vehicles → Expiries then puts it at x = 188 to 488 px, which makes the document 488 px wide and gives the whole page a sideways scroll.
- Scenario: on any width, an employee taps "?" next to "Reminders" to find out when reminders are sent. They read "ates you need to chase… a validity date is within…", which is unreadable. Screenshot: `help-reminders-1280.png` in the reviewer's scratchpad.
- Fix: anchor the popup so it stays inside the viewport. The simplest option is to drop the `.page-head .help-body { right: 0 }` override, keep `left: 0`, and set `max-width: min(22rem, calc(100vw - 2rem))`. Then clamp it with `left: max(0px, …)`, or on phones (`max-width: 767.98px`) make `.help-body` `position: fixed; left: 1rem; right: 1rem; width: auto`. Add a Playwright or Vitest check that the open `.help-body` has `getBoundingClientRect().left >= 0` and `right <= innerWidth`.

## Should fix

### S-1: The current nav tab and the selected page tab lost their strong visual cue

- Where: `base.css:326-328` (`.nav a[aria-current='page']` and `.nav-more-toggle[data-current]`) and `pages.css:54,66` (`.tabs`).
- Problem: on `main`, both had a 3 px primary underline (`inset 0 -3px 0 var(--color-primary)`, 5.2:1 against the nav). Now the current nav tab is a mint pill on the nav background at 1.09:1 in light, and the selected page tab is a white pill on a track at 1.17:1 (1.20:1 in dark). The selected state is still announced, because `aria-current="page"` and `aria-selected` are unchanged. Visually, though, it now depends on a slight change in weight and text colour (mint ink against muted text is 1.9:1). That is below the 3:1 that WCAG 1.4.11 asks for a state indicator, and it is hard to see on a low-quality shop monitor.
- Scenario: on a customer's page, staff can't tell at a glance whether they are on Overview or Documents.
- Fix: bring back a non-colour cue. For example, add `box-shadow: inset 0 -2px 0 var(--color-primary)` to the current nav item, and on page tabs give the selected pill a `1px solid var(--color-control)` edge (3.4:1), or use the forest fill that the Recent-jobs pills already use.

### S-2: Printing a page in dark mode gives almost invisible text

- Where: `responsive.css:456-458` (the only print rule) together with the `:root[data-theme='dark']` tokens.
- Problem: under `@media print`, body text stays `#e8eeea`. Browsers drop backgrounds by default, so a job or customer page printed with Ctrl+P while dark mode is on comes out as pale grey on white paper. Receipts are not affected, because they are server PDFs.
- Fix: add `@media print { :root, :root[data-theme='dark'] { color-scheme: light; --color-text: #1f2a26; --color-text-muted: #5f625c; --color-bg: #fff; --color-surface: #fff; /* … */ } .header, .nav { display: none; } }`, or put the light token block under `@media print` as well.

### S-3: `?new=1` stays in the URL, so the empty form keeps coming back

- Where: `pages/CustomersPage.tsx:38`
- Problem: the param is read once and never removed. After Cancel, the URL is still `/customers?new=1`, and reloading opens the form again (verified). After saving, the app goes to `/customers/:id`, so pressing Back reopens an empty New-customer form. Opening the form this way also leaves focus on `<body>`, which keyboard users won't expect.
- Fix: once the param has been read, remove it: `setParams((p) => { p.delete('new'); return p }, { replace: true })` in an effect. Move focus to the `#new-customer-heading` heading or the first field. Add a test for `renderApp('/customers?new=1')`.

### S-4: Help popups don't close with Escape or a click outside, and they cover the controls

- Where: `components/Help.tsx`, `base.css:625-642`
- Problem: `<details>` is keyboard-friendly to open, and the `<summary>` is announced as a button with its expanded state, which is good. But the popup is absolutely positioned over the filters and table (z-index 15, which is also above the sticky nav's 4). It only closes by pressing "?" again, so a sighted user who opened it has to find the small "?" again.
- Fix: in `Help`, add a `keydown` Escape handler that sets `open = false` and returns focus to the summary, plus a `pointerdown` listener outside the popup that closes it. Lower the z-index below the sticky nav, or close the popup on scroll.

## Nits

- **N-1** `pages/NotificationsPage.tsx:81`, `RemindersPage.tsx:31`, `ServicesPage.tsx:175`: `<span className="title-help">` wraps an `<h1>` and a `<details>`, which is invalid nesting (a span can only hold phrasing content). Use a `<div>`, as `ExportsSection` does.
- **N-2** `lib/theme.ts:70-91`: `onSystem` is a new closure on every `subscribe`, but it is only added when `size === 1` and removed when `size === 0`. If the subscriber that added it isn't the last to leave (for example, the menu is opened on a phone and the window is then widened past 768 px), the remove call gets a different function and the listener leaks. It is harmless, since it re-applies the same theme. Also, nothing subscribes on `/login`, so in Auto mode a change of the device setting isn't followed there until reload. Fix: hoist `onSystem` to module scope, or add the media listener once at module load.
- **N-3** `DashboardPage.tsx:106-120` and `335-340`: "New customer" and "Renewals due"/"Vehicle renewals" appear both in the hero buttons and in Quick actions. Since the client asked for less on screen, keep one set.
- **N-4** `DashboardPage.tsx:245-249`: the pill counts ("Completed 1") cover only the handful of recent jobs, while the strip above says "Completed this month 14". Drop the counts, or label the card "Latest 6".
- **N-5** `base.css:459-460`: for employees, the strip has 3 items in a fixed 4-column grid, which leaves an empty quarter. Use `repeat(auto-fit, minmax(0, 1fr))` or set the column count from the item count.
- **N-6** Birthdays moved from the top of Home to the sidebar. On phones it now comes after Work to do and Team workload, a long scroll before "Send wishes on WhatsApp". The `#birthdays` deep link and heading focus still work.
- **N-7** Dead CSS and tokens: `.home-scope`, `.chip-date`, `.link-quiet`, `.customers-filters`, `.help-end` (`base.css`), `--area-home*` (`tokens.css:80`) and `:root { --area… }` (`base.css:586`) aren't used anywhere. `pages.css:117` re-declares `.bell-count` font-weight. `base.css:586` says `data-area` "stays for tests": `AppShell.test.tsx:116-118` now asserts an attribute that has no visible effect. Remove the attribute and its assertions together, or note that they are kept on purpose.
- **N-8** Text removed rather than folded: "Choose a department, then the service…" (`DepartmentsPage`), "Choose a service to start a new job." (`DepartmentPage`) and "All vehicles you may see…" (`VehiclesPage` Excel). The WhatsApp-column warning lost the word "full" ("full mobile number" became "mobile number"). Each is a small loss, but the WhatsApp one weakens a privacy warning, so keep "full".
- **N-9** `pages.css:183` and `base.css:256` hard-code `#ffffff` and `#b14b25`, which is fine because they are fixed fills. `responsive.css:40,45`: the table-edge fade `rgba(20,30,26,.16)` can't be seen on dark surfaces, so add a dark value.
- **N-10** `statusTone.ts` maps `pending` to `danger`, so every Pending badge is terracotta. That is the colour this design reserves for "urgent", so Home shows several "urgent-looking" rows that are just open jobs. This predates the branch, but the new palette makes it stand out. `warning` (amber) or `info` (mint) would suit it better.
- **N-11** No tests cover `Help` (its name, its expanded state, and its text still being in the DOM) or the Home quick links. Worth adding together with the B-1/S-4 fixes.

## Looks fine

- **Nothing functional lost.** Every tile link is kept (pending, follow-ups, due today, overdue, unassigned, and the 7–9 work-queue tiles), each with the same `to` filter. "Needs attention" is still read out. Created and completed counts are still plain text. Recent jobs (with job, customer and status links), Team workload, Birthdays with the WhatsApp action, the scope/as-of line, the user menu (change password, sign out), More, New Job, search and Ctrl/⌘K are all present. No route, API call or field changed. The "Dashboard" h1 is still there for screen readers.
- **Theme script.** It is CSP-safe: an external file under `script-src 'self'`, with no inline script, and a test guards that. It is a synchronous script in `<head>` before the CSS, so there is no flash. `try/catch` covers a `localStorage` that throws (verified), and `main.tsx` re-applies the theme if the script is blocked. Vite copies `public/theme-init.js` to `dist/`. `infra/web.Dockerfile` copies `dist` to `/srv`, and the Caddy catch-all serves it with `Cache-Control: no-cache` (revalidated, not stale after a deploy). It is not under `/assets`, so it doesn't get the immutable year-long cache, which is correct. There is no service worker. Setting `style.colorScheme` through the CSSOM is allowed (and `style-src` has `'unsafe-inline'` anyway).
- **Theme switch accessibility.** The toggle is a real button with a fixed name ("Dark mode") and `aria-pressed`. The account-menu choice is a `fieldset`/`legend` radio group (with the inputs layered over the segments, so they are keyboard and screen-reader operable), and it shows the focus ring through `:has(input:focus-visible)`. Escape and clicking outside close the menu as before.
- **Focus.** On the forest bar the ring is a 2 px forest gap plus 4 px white or on-forest (12:1 and 15.7:1), and I checked it on the bell in both themes. In the nav and content it is a 2 px surface gap plus 4 px primary (5.2:1 light, 7.6:1 dark). Whole-tile focus is drawn through `:has()` with a fallback. `outline: 2px solid transparent` keeps rings in Windows forced-colours mode.
- **Reduced motion.** All animations and transitions are switched off, hover lifts are cancelled, and `countUp` already checks the media query.
- **Dark mode surfaces.** Logos and the e-Challan CAPTCHA keep a white backing (`--logo-backing`). `color-scheme: dark` gives native selects, date pickers and autofill dark styling (I checked the date field on New job). PDF `<object>`s and receipt frames use the browser's own viewer. There are no charts.
- **Layout.** There is no horizontal overflow on 19 routes at 375, 768 or 1280 in either theme while help is closed. Dialogs (z 60) and the palette (z 50) sit above the sticky nav (z 4) and the bottom bar (z 30). The phone header compacts to icons and keeps its accessible names.
- **Security criteria (AGENTS.md).** No change to authorization, document access, exports or masking. The only new storage is the theme choice (no personal data), and no data goes into URLs beyond `new=1`. No dependencies were added. No contract change.

## Resolution (owner, 21 Dec 2026)

Fixed in `feat/frontend-emerald-redesign` commit f3dc329 (on e4a02c6).

- B-1: help notes open rightwards from the "?", capped to the screen width and shifted left at the right edge; under 768 px they are a full-width sheet above the bottom bar. A Playwright sweep of every help on Reminders, Notifications, Service catalogue, Vehicles → Expiries, the vehicle page and the customer Vehicles tab at 375/768/1280 px in both themes found no note off screen and no sideways scroll. Positioning rules are tested in `Help.test.tsx`.
- S-1: the current top tab, "More" and the selected page tab have a 3 px emerald underline (about 5:1 or more in both themes).
- S-2: print uses the light colours in either theme and hides the top bar, tab row and help.
- S-3: `?new=1` is read once, removed with a replace, and focus goes to the form's first field (tested).
- S-4: Escape and outside click close a help note and return focus to the "?"; the note sits under the sticky tab row.
- Nits fixed: heading wrapper, theme listener (one per query; Auto follows device changes on the sign-in page), Home quick links no longer repeat, today strip has no empty column for employees, "full mobile number" restored, table-edge fade in dark, unused CSS and tokens removed, tests for Help and the Home links.
- Owner decision: Pending pills stay terracotta (the client's earlier rule: Pending red, Completed green, Cancelled grey).
- Not done: Birthdays position on phones, recent-jobs filter counts.

Checks: frontend 928 passed on f3dc329.
