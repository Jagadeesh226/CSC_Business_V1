# Review: frontend UI refresh (row clicks, single New Job, RTO/department tiles, livelier look)

- Date: 2026-12-14
- Reviewer: review agent
- Branch reviewed: `feat/frontend-ui-refresh` (local), commits `fabc0fd`, `8e3e6e5`
- Base: `origin/main` at `0076bd8`
- Diff: `git diff origin/main...feat/frontend-ui-refresh` (33 files, +867 / -161, all under `frontend/`)

## Verdict

**Approve with changes requested. No blockers.** The row-click work is careful: it reuses one shared
guard (`lib/rowClick.ts`), and every new clickable row still has a real link to the same record. All
new text colour pairs pass 4.5:1 (I computed them; see below). Reduced motion turns off all CSS motion
and the JS count-up. The greeting uses IST. No test was weakened. Fix S-1 before the client sees it,
because it hides the OCR "reading" message from sighted staff. S-2 and S-3 are small.

## Scope checked against the client requests

| Request | Status |
|---|---|
| Whole-row click on record lists, starting with Home's jobs | Done for Home recent jobs, due jobs, reminders, vehicles, expiries, customer documents/vehicles/receipts, services, audit log, notifications (card). Not done for customer Activity rows (N-5). |
| Only the header "New Job" (page buttons removed on Home and Jobs) | Done. Tests check both pages. |
| RTO panels: gradient headers, category/service subtitles, tinted tiles; same tiles on Departments | Done (`RtoServicePanels.tsx`, `ServiceTile.tsx`, `DepartmentsPage.tsx`, `DepartmentPage.tsx`). |
| Livelier look: gradient top bar, area colours, greeting, count-up tiles, hover lift, fade-in, skeletons, empty art | Done. |
| Contrast at least 4.5:1, no motion under prefers-reduced-motion | Met for text. Comment errors in N-2. |

## Findings

### Blockers

None.

### Should fix

**S-1. The skeleton hides progress messages that staff need to see, including the OCR "reading" state.**
`frontend/src/components/Status.tsx:9-18`. `Loading` now shows only grey bars, and the label moves into
`.visually-hidden`. That is fine for a short "Loading jobs..." flash, but some callers use the label as
a progress message:
- `pages/DocumentReviewPage.tsx:354` "Reading the document. This updates by itself." (OCR can take
  many seconds)
- `pages/DocumentReviewPage.tsx:257` "Checking the jobs this document belongs to..." (the Verify
  actions wait on this)
- `pages/DocumentReviewPage.tsx:352` "Loading the new version..."

*Failure scenario:* an employee uploads an Aadhaar card and opens Review. Until OCR finishes they see
shimmering bars with no words. They cannot tell whether the page is broken or waiting, so they reload or
leave. Upload/OCR progress is a named UX priority in `frontend/AGENTS.md`.
*Fix:* give `Loading` an option to show its label as visible text (for example `<Loading label=... visible />`,
rendering the hint text above the bars), and use it in these three places. Alternatively, show the
label visibly whenever it is not a default "Loading ..." string. Add a test that the OCR message is not
inside `.visually-hidden`.

**S-2. Dashboard tile links lose their focus indicator in browsers without `:has()`. Area tints
disappear without `color-mix()`.**
`frontend/src/styles/base.css:323-324`: `.tile a:focus-visible { box-shadow: none; }` always removes the
link's own ring. The replacement ring comes only from `.tile:has(a:focus-visible)`. Firefox before 121
(including Firefox ESR 115, which old Windows 7/8.1 counter PCs often run) and Safari before 15.4 do not
support `:has()`. On those browsers a keyboard user tabbing through the Home tiles sees **no focus at
all**. This is a regression; on `main` the link kept its ring.
`color-mix()` (base.css:273-274, 365-366, 373, 429; pages.css:190-191) needs Chrome 111, Firefox 113 or
Safari 16.2. Below those versions the tile, compact-tile and row-hover backgrounds and the active-tab tint
fall back to transparent. Text stays readable, so this is cosmetic only.
*Fix:* put the suppression inside `@supports selector(:has(a))`, for example
`@supports selector(:has(a)) { .tile a:focus-visible { box-shadow: none; } }`. For the tints, either
precompute the 7–10% tints as hex tokens in `tokens.css` or add a solid fallback declaration before each
`color-mix()` one.

**S-3. Colours are now defined outside `tokens.css`, which breaks the "tokens in one place" rule, and
two copies must be kept in step.**
`frontend/AGENTS.md` says "Define design tokens in one place", and `tokens.css:1` says it is "the only
place colours ... are defined". New hex literals appear in:
- `lib/accent.ts:7` (8 accents)
- `components/RtoServicePanels.tsx:12-13` (`#0f766e`, `#c2410c`)
- `styles/pages.css:177-178` (RTO gradients that repeat those accents)
- `styles/base.css:280-286` (7 tile tones, mostly duplicates of the `--area-*` tokens)
- `styles/base.css:135` (`th` background `#f1f4f9`)
- `styles/base.css:397` (skeleton greys)

*Failure scenario:* someone changes the Sarthi colour in the TSX but not the CSS gradient, so the header
and its tiles no longer match. Nobody re-checks contrast because the colour is outside the file with the
contrast notes.
*Fix:* move these into `tokens.css` as custom properties (`--tone-*` can mostly reuse `--area-*`). Have
`RtoServicePanels` and `accentFor` return `var(--accent-n)` names instead of hex values.

### Notes

**N-1. The count-up replays every time Home is opened again.** `lib/countUp.ts:17` animates once per
mount. A refetch does not replay it, and final and changed values are correct: once `progress >= 1` the
live value is shown, and while counting the number scales from the live value. But going to Jobs and back
re-mounts the tiles with cached data and counts up from 0 again. If the client finds this distracting,
keep a module-level "already animated this session" flag.

**N-2. Two contrast comments are wrong (the colours themselves pass).**
- `tokens.css:44` says white is "at least 7:1" on every gradient stop, but `--gradient-primary` starts
  at `#2557c7`, which is **6.43:1**.
- `lib/accent.ts` says "at least 4.5:1". That is true, but `#a16207` is only 4.92:1, close to the limit.

Correct the comments so a future edit doesn't rely on them.

**N-3. The RTO panel subtitle takes the first described category's description.**
`RtoServicePanels.tsx:38`. If the Vahan tab has several categories (for example Registration and
Permits), one category's description is shown as the description for the whole panel. Consider using
the description only when the tab has exactly one active category, or add a separate tab description
later.

**N-4. Row clicks now create "document_viewed" audit entries from more places.** The Customer > Documents
rows (`CustomerDetailPage.tsx:278`) and audit-log rows for documents (`AuditLogPage.tsx:172`) now open
`/documents/:id`. That page calls `GET /documents/{id}`, which audits `document_viewed`
(`backend/app/services/document_service.py:272`). A misclicked row now leaves an access record. This is
permission-safe: the targets are the same as the existing links in those rows, and the backend enforces
access. It is worth telling the owner, because audit reviewers may see more views than before.

**N-5. "Every record list": customer Activity rows are still plain.** `CustomerDetailPage.tsx:553` is an
audit-style list like the Audit log, but its rows don't open their record. The catalogue Categories
and Document types tables and the Users table have no detail route, so leaving those plain is correct.

**N-6. Dead code.**
- `ClickableRow`'s new `id` prop (`ClickableRow.tsx:11`) is never passed.
- The icons `home`, `rupee`, `calendar` and `inbox` (`Icon.tsx`) are unused.

Remove them, or use them in a follow-up.

**N-7. The page fade-in is inconsistent.** `.content > *` (base.css, "page-in") runs only when React
mounts a new root element. Most pages share a root `<div>`, so going from one list to another often does
not fade. This is harmless; just don't count on it.

## Things checked and found correct

- **Row-click guard** (`lib/rowClick.ts`). A click does nothing (row does not open) when any of these is
  true:
  - it is not a left click, or a modifier key is held (Ctrl, Cmd, Shift or Alt; the link inside still
    handles new-tab clicks)
  - it comes from a portal (dialogs portal to `body`, so the `contains` check excludes them; existing
    `ClickableRow.test.tsx` covers this)
  - its target is inside `a, button, input, select, textarea, label, summary, details, [role=...]`, or
    a focusable element
  - it is a double-click
  - it ends a text selection

  Every new row also has a real `<Link>` to the same target, so keyboard and middle-click access are
  unchanged. Rows with no record get no `to`, so they get no cursor and no navigation: audit rows with
  `entity_id: null`, unknown entity types, and reminders inside a vehicle page. Expanded audit JSON sits
  inside `<details>` and is ignored.
- **Notification cards.** A card click goes through `isPlainRowClick`, then clicks the card's own link,
  so `followed(n)` still marks the notification read. The link's own click bubbles back to the `<li>`,
  where `closest('a')` stops a loop. "Mark as read" is left alone. Both cases are tested.
- **Audit-log row targets.** These come from the same `LINKS` map as the existing `recordLink`, so the
  targets match exactly. The page is admin-only, and the backend enforces record access.
- **Count-up and screen readers.** While counting, the visible number is `aria-hidden`, and the real
  value is in a visually-hidden span. The tile link's `aria-label` always has the real value. Nothing is
  a live region, so intermediate numbers are never announced. If reduced motion is on, or
  `matchMedia`/`requestAnimationFrame` is missing, the real value shows at once. Unmount cancels the
  frame.
- **Greeting.** Uses `Intl` with `Asia/Kolkata` (`hourCycle: 'h23'`, with `% 24` as a guard). Tests pin
  UTC instants at 00:30Z, 06:29Z/06:30Z, 11:29Z/11:30Z and 20:00Z (next day in IST). `<time dateTime>`
  uses the existing `todayInIndia`.
- **Reduced motion.** The global `@media (prefers-reduced-motion: reduce)` sets `animation: none
  !important; transition: none !important` on `*, ::before, ::after`. It also resets hover and active
  transforms. This covers the skeleton shimmer, toast, dialog/menu pop-in, page fade and tile lift. The JS
  count-up checks the same query.
- **Skeleton and errors.** `isPending` and `isError` are never true together, so the skeleton never hides
  an error. `role="status"` and the label text are kept, and `findByText('Loading ...')` tests still
  work. It is a `span` with `display: grid`, so it is valid wherever the old `<p>` was used. No caller
  puts it inside a `<p>`, `<td>` or `<button>`.
- **`Empty` became a `<div>`.** No caller puts it inside a `<p>` or other phrasing parent (checked all
  usages).
- **Print.** The receipt is printed from the server PDF in an iframe (`ReceiptPrint.tsx:77`), so app
  CSS never reaches it. It stays plain black and white. The app has no `window.print()` of its own
  pages and no `@media print` rules, on `main` or here.
- **Dialogs, menus and toasts.** `.dialog`, `.palette`, `.menu-list` and `.nav-more-list` are placed
  without transforms, so the pop-in `transform` does not disturb their position. The toast animates
  `.toast`, not the `translateX(-50%)` region. The header now has `position: relative; z-index: 5`; the
  user menu (`z-index: 20`) stays above content, and dialogs (60) and the palette (50) are portalled
  above it.
- **`tbody td { color: var(--color-text) }`.** No CSS rule sets colour on a `tr` for cells to inherit.
  The only classed cells (`.num`, `.task-error`) have higher specificity, so nothing changes colour by
  accident.
- **Performance.** There is no `filter` or `backdrop-filter`. Table rows have only a 150 ms
  background-colour transition. The fade runs once on `.table-wrap`, not per row. Shadows are on the
  wrapper and the tiles (about 8), not on every row.
- **Layout (static review; not rendered).** At 1366 px the two RTO panels sit side by side, each about
  640 px wide with 3 tile columns. At 768 px the panels stack (`minmax(min(100%, 25rem), 1fr)`), and the
  nav is the toggle menu (below 800 px). The tab bar's `flex-wrap` is unchanged, so it does not overflow.
  The dashboard tiles' `minmax(12rem, 1fr)` gives 3 columns at 768 px. I did not run a browser at these
  sizes.
- **e2e locators** (`frontend/e2e/counter-flow.spec.ts`). They use the header "New Job" through
  `getByRole('navigation')`, and roles and names that this branch does not change. `getByRole('status')`
  filters by exact text, so the extra status from `Loading` does not match. Nothing is expected to break.
  I did not run e2e (the owner runs it).
- **Tests (rule 10).** One assertion was replaced: `Shortcuts.test.tsx` "has a New job button next to the
  title ... btn-primary". The button it checked was removed on purpose, and the new test asserts the
  header button is the only one, on both Home and Jobs. Every other test change adds tests or stubs
  (the RTO panels' new category request). No test was skipped, deleted or loosened.
- **Contract.** No API or contract change. It uses only existing `GET /service-categories` (with `tab`
  and `active`) and existing fields (`description`, `logo_version`).

## Contrast (WCAG relative luminance, computed)

Every new text pair (minimum shown per group):

| Pair | Ratio |
|---|---|
| White on header gradient stops `#173c8c` / `#1f4fb4` / `#4338ca` | 10.19 / 7.41 / 7.90 |
| White on primary button gradient `#2557c7` → `#1f4fb4` | 6.43 → 7.41 |
| White on RTO gradients `#0f766e`, `#1d4ed8`, `#c2410c`, `#b91c1c` (title and small subtitle) | min 5.18 |
| White on department accents (`lib/accent.ts`, logo initials) | min 4.92 (`#a16207`) |
| White on area fills (`--area-*`) | min 5.02 (payments `#15803d`) |
| Active tab: `--area-*-ink` on 10% area tint | min 6.23 (payments) |
| Selected in-page tab: area ink on white | min 7.13 |
| Row hover (7% area tint): body text / muted / link `#1f4fb4` | ≥ 13 / min 6.72 / min 6.61 |
| Stat tile value and link ink on 8% tone tint | min 6.41 (green) |
| Stat tile label (muted) on 8% tone tint | min 6.61 |
| Attention tile `#8a4b00` on `#fff4e0`; muted on `#fff4e0`; white icon on `#8a4b00` | 6.24; 6.91; 6.80 |
| Table header muted `#4a5568` on `#f1f4f9` | 6.83 |
| Greeting / "Dashboard" label / date on hero gradient stops | min 13.79 / 6.28 / 6.38 |
| Compact tile name / subtitle and count (muted) on 7% accent tint | min 14.38 / 6.65 |
| White text on header button hover (14% white over `#4338ca`) | 5.75 |
| Non-text: white icon on RTO icon circle (20% white over `#1d4ed8`) | 4.44 (needs ≥ 3) |

Only `--color-border-soft` vs the page background is below 3:1 (1.19). It is used only on decorative
card edges, never on controls, and the token comment says so.

Focus: the global `:focus-visible` ring (3 px white plus 5 px `#1f4fb4`) is unchanged. The header keeps
its own inverted ring. Compact tiles and RTO tiles are plain links, so they get the global ring. Stat
tiles are covered in S-2.

## Checks run

In a scratch detached worktree at `feat/frontend-ui-refresh` (`8e3e6e5`):

```
bash scripts/check.sh frontend
PASS: frontend: TypeScript build
PASS: frontend: ESLint
PASS: frontend: tests      (46 files, 715 tests passed)
All required checks passed.   (exit 0)
```

Not run: e2e (the owner runs it), and in-browser checks at 1366×768 and 768 px (reviewed statically
only). The contrast ratios came from a small script (sRGB relative luminance, with alpha and
`color-mix` tints flattened over white or the stated base).

## Resolution (14 Dec 2026)

Fixed in ea6beec on `feat/frontend-ui-refresh`:

| Finding | Outcome |
|---|---|
| S-1 | `Loading` has a visible-label option, used for the OCR wait and the other progress messages; also fixed the first skeleton bar's height. |
| S-2 | Focus-ring swap inside `@supports selector(:has(a))`; tints are plain hex tokens (no `color-mix()` with `var()`). |
| S-3 | All new colours are custom properties in `tokens.css`; TypeScript uses classes only. |
| N-1 | Count-up once per browser session. |
| N-2 | Contrast comments corrected. |
| N-3 | Categories ordered by sort_order then id for the panel header. |
| N-5 | Customer Activity rows about a document open it. |
| N-6 | Unused code removed. |
| N-7 | Page fade keyed on the path. |
| N-4 | Left as is (owner informed: document row clicks record a view, like the links). |

Also from the owner's trial-site check: service logos on white rounded squares, the uploaded category logo in the RTO panel headers, and the stray table border fixed. Checks: frontend 718 tests; e2e passed on the combined build; trial site rebuilt and checked at 1366×768.
