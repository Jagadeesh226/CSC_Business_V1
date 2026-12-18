# Review: responsive frontend (phones, tablets, computers)

- Date: 2026-12-14
- Reviewer: review agent
- Branch reviewed: local `feat/frontend-responsive` (e6064fc, 70a89b4), diffed against `origin/main` (2616b58)
- Scope: `git diff origin/main...feat/frontend-responsive`, 52 files, +1578/-216, all under `frontend/`

## Verdict

**Approve after the S items are fixed.** There are no blockers. The structure is sound:

- Only one `<nav aria-label="Main">` is mounted at a time. `AppShell.tsx:173` and `:228` swap the top tabs and the bottom bar, so desktop and phone links are never both read out.
- The More sheet reuses `Dialog`, so it gets the focus trap, Escape, focus restore and an inert page.
- `useMediaQuery` is built on `useSyncExternalStore` and cleans up its listeners.
- `labelTableCells` handles colspan correctly.
- No test was weakened or deleted, and all checks pass.

Four should-fix issues:

1. On phones, validation errors are hidden inside the folded Filters panel.
2. On phones and portrait tablets, record tables lose their table semantics.
3. The sticky Save bar and the fixed bottom bar can cover the focused field.
4. The camera button gives no help when a photo is over 10 MB.

## Should fix

### S-1: Errors inside the folded "Filters" panel are invisible, and the page goes blank or does nothing

- `frontend/src/components/MoreFilters.tsx:81` sets `hidden={!open}` on the whole panel, including each field's `error`.
- `frontend/src/components/ExportsSection.tsx:166-168` returns from submit when `daysError` is set, and that error renders only inside the panel (`:216`).
- `frontend/src/pages/ReceiptsPage.tsx:120` and `:126-131`: when `rangeError` is set, the list area renders nothing.
- `frontend/src/pages/AuditLogPage.tsx:146` (`problem` on "From date") and `:155` behave the same way.

Failure scenarios, on a phone:

- **Reports > Exports.** Open "Options", type `400` days, tap Apply, then tap "Request export". Nothing happens and nothing is announced. The error is inside the `hidden` panel.
- **Receipts.** Open Filters, choose "Issued from" after "Issued to", then tap Apply. The page under the search box is empty, with no message, no list and no "no results". The only clue is "Filters 2".

Fix (any one of these):

- (a) In `MoreFilters`, do not let the panel close, or force it open, while a child has an error. For example, take an `invalid?: boolean` prop and render `hidden={!open && !invalid}`.
- (b) Show the error text outside the panel as well, next to the Filters button.

For Exports, also re-open the panel in `submit` when `daysError` is set, and focus the field. Add a test: set an error on a phone, press Apply, and expect the error to stay visible.

### S-2: Card tables (`display: block`) lose table semantics on the devices they target

- `frontend/src/styles/responsive.css:332-339` sets `display: block` on `table`, `tbody`, `tr` and `td`.
- `:341-343` visually hides `thead`.

WebKit/VoiceOver, the iPhone and iPad screen reader, has a history of dropping table semantics from table elements whose `display` is changed. The result is that VoiceOver reads a flat run of text with no row or column structure. The sighted label comes from `::before { content: attr(data-label) }`. Depending on the browser, that label may or may not be spoken, so it cannot be relied on either way.

This applies to every `TableWrap` record table below 1024 px. That covers phones and portrait tablets, which are exactly the devices this change is for.

Failure scenario: a VoiceOver user on an iPhone opens Customers or Jobs. Row and column navigation (rotor "Tables") is unavailable. Values are read without their column names, or with names some of the time.

Fix: keep the CSS cards, and restore semantics with explicit ARIA. `labelTableCells` already walks every cell, so it can also set:

- `role="table"` on the table
- `role="rowgroup"` on `thead` and `tbody`
- `role="row"` on `tr`
- `role="columnheader"` on `thead th`
- `role="rowheader"` on `th[scope=row]`
- `role="cell"` on `td`

This is the established "responsive table + ARIA roles" fix. Explicit roles also survive `display: grid/flex`.

Then hide the generated label from assistive tech with alt-text syntax, so the header is not read twice: `content: attr(data-label) / "";` (the same pattern as `base.css` `.nav-more-toggle::after`).

A separate card list would duplicate markup and tests, so the ARIA route is preferred. Add a jsdom assertion that the roles are present after labelling.

### S-3: The sticky Save bar and the fixed bottom bar hide the focused field. The on-screen keyboard makes it worse

- `frontend/src/styles/responsive.css:143-153` fixes the bottom bar, 60 px plus the home-indicator inset.
- `:279-288` makes `form > .actions:last-child` sticky above it, about 68 px.

Together they cover about 130 px of a 640 px screen. Neither `scroll-padding-bottom` nor any keyboard handling is set.

Failure scenarios:

- On a long form (New customer, Job update), tap a field near the bottom, or use the iOS "next field" arrow. The browser scrolls the field just into the viewport, which puts it behind the Save bar and the bottom bar.
- With the keyboard open (iOS Safari, and Android Chrome 108+, both of which resize only the visual viewport), the fixed bar and the sticky bar sit on the layout viewport. As the user scrolls the visual viewport, they float over the input being typed into, or jump around.

Fix:

- On phones, add `html { scroll-padding-bottom: calc(var(--bottom-bar-h) + env(safe-area-inset-bottom) + 5rem); }`.
- Hide the bottom bar while a text field has focus. For example: `body:has(:is(input:not([type=checkbox],[type=radio],[type=file]), textarea, select):focus) .bottom-nav { display: none; }`. Alternatively use a small `visualViewport` resize listener.

Please check on a real iPhone and an Android phone: those are e2e-impossible and the owner will need to try them.

### S-4: "Take photo" gives no way forward when the photo is over 10 MB

- `frontend/src/components/TakePhotoButton.tsx:5` sets `accept=image/jpeg,image/png`.
- `:28-36` adds `capture="environment"`.
- Validation happens in the callers: `CustomerDetailPage.tsx:341`, `ChecklistPanel.tsx:119` and `ReasonDialog.tsx:58`.

HEIC is handled correctly:

- iOS Safari always gives camera captures to the page as JPEG (`image.jpg`), and transcodes HEIC when `accept` excludes it.
- Android camera intents return JPEG.
- The backend accepts only JPEG, PNG and PDF, checked by magic bytes (`backend/app/services/file_validation.py:14-23`).

So no HEIC change is needed.

Size is a different story. Phones with 50 MP, 108 MP or 200 MP main cameras (common in mid-range Samsung, Redmi and Realme models in India) can produce JPEGs over 10 MB. When that happens, the user gets "larger than 10 MB. Choose a smaller file." and has nothing to do about it: they cannot choose a smaller file straight from the camera.

Fix (one of these):

- Downscale camera photos client-side before upload. A canvas re-encode to JPEG at about 2500 px on the long side and 0.85 quality is enough for OCR. No new dependency is needed.
- At minimum, change the camera button's error text to say "Photo too large, set the camera to a lower resolution".

## Nice to have

- **N-1: aria-current on the bottom bar.** In `PhoneNav.tsx:21` the tabs use `NavLink end`, so on `/customers/12` or `/jobs/5` no bottom tab is current, visually or as `aria-current`. This is pre-existing on desktop (`AppShell.tsx:120`). On phones the bottom bar is the only orientation cue. Consider `end` only for `/`.

  `More` (`PhoneNav.tsx:43`, `AppShell.tsx:200`) shows "current" only through `data-current`. Screen readers are not told, so add a visually-hidden "(current section)" or similar.

- **N-2: Focus after a link in the More sheet.** When a sheet link is chosen, `Dialog` cleanup restores focus to the More button (`Dialog.tsx:42`). Keyboard and switch users then start the new page at the bottom bar, not in `main`. Consider skipping the restore when the dialog closes because of navigation.

- **N-3: The Filters count can disagree with what is applied.**
  - `JobsPage.tsx:121` counts `assigned_to` and `unassigned` for employees, but `:79-80` ignores them for non-admins and the controls are hidden.
  - `UsersPage.tsx:118` and `ServicesPage.tsx:115` count a raw `active` param that `:34` / `:45` discard when it is invalid.

  Count the normalised values the page actually uses. Sort and page are correctly excluded (`filters.test.ts`).

- **N-4: "Apply" in the Filters panel.** Filters apply immediately, and "Apply" only folds the panel (`MoreFilters.tsx:84`). "Done" or "Show results" would describe it honestly. This is the user's call.

- **N-5: MutationObserver in TableWrap.** `TableWrap.tsx:22-31` keeps a subtree MutationObserver for every card table, on desktop too, where the labels are unused. Nested card tables (customer dues inside Customers) are labelled by both observers. The cost is small, because the callback is batched and writes only changed attributes, so there is no feedback loop. Still, it could be gated on `(max-width: 1023.98px)`.

  `useMediaQuery.ts:33` also calls `matchMedia` on every `getSnapshot`. Caching the `MediaQueryList` per query is cheap.

- **N-6: Sticky bar in full-screen dialogs.** `responsive.css:290` gives the bar a negative `bottom`. Sticky offsets are measured from the scrollport (the dialog's padding box), not its content box. Mid-scroll, the bar sits `space-4 + safe-area` below the visible edge, so about 4 px of the buttons are clipped. `bottom: 0` is probably what was meant. Check with a long dialog at 360×640.

- **N-7: Print picks up phone and card rules.** The width queries in `responsive.css:110`, `:323` and `:410` are not limited to `screen`. Printing a page from a desktop browser (A4 is about 700 CSS px wide) turns tables into cards and applies the phone header styles. Receipts print as a server PDF, so no current flow is affected. Use `@media screen and (...)` to keep print exactly as before.

- **N-8: Camera button hidden on iPads with a trackpad.** `.take-photo` is hidden by `(hover: hover) and (pointer: fine)` (`responsive.css:58-60`). An iPad with a trackpad or Magic Keyboard matches this and loses the camera button. `(any-pointer: coarse)` as the show condition would keep it.

- **N-9: Toasts behind full-screen dialogs.** On phones, dialogs fill the screen with an opaque background (`responsive.css:217-230`, z 60), and toasts are at z 50 (`base.css:361`). Any toast raised while a dialog is open is now completely hidden, where before it was dimmed but visible.

- **N-10: Generic name for scrolling tables.** Scrolling tables become `role="region"` named "Table (scrolls sideways)" (`TableWrap.tsx:41-42`). Several of them on one page (Reports, Dashboard) get identical names. Use `aria-labelledby` pointing at the table caption or section heading.

- **N-11: Small desktop changes.** "More" moved to the end beside New Job, and its menu now opens right-aligned (`base.css` `.nav-more-list`). Desktop still works, and the e2e locators match (see below), but this is a visible desktop change worth mentioning to the owner.

- **N-12: Landscape phones.** Most landscape phones are wider than 768 px, so they get the top tabs and header on a roughly 390 px tall screen. Consider adding `(max-height: 500px)` to the phone query if the owner uses landscape.

## Things checked and found fine

- **Duplicate landmarks and links.** Only one Main nav is mounted. Nothing in the bottom bar is also in the DOM on desktop.
- **Hidden-but-focusable elements.**
  - The folded panel uses `hidden`.
  - `.take-photo` is `display: none`.
  - The camera input is `hidden` with `tabIndex=-1`.
  - The visually hidden `thead` contains no focusable elements, checked in every TableWrap table.
  - `.header-btn-text` / `.user-label` hide only words, and the buttons keep their names.
- **More sheet behaviour.**
  - Focus moves in, Tab is trapped, Escape closes it and focus returns.
  - It closes on navigation and on a backdrop tap.
  - If the viewport switches while it is open, it unmounts and `inert` is removed.
  - These are covered by `PhoneNav.test.tsx`.
- **matchMedia.** Listeners are removed on unsubscribe, there is an `addListener` fallback, and jsdom/SSR fall back to the desktop layout. Rotation is tested in `PhoneNav.test.tsx` ("switches between...").
- **labelTableCells.**
  - A colspan header expands to its width.
  - A colspan body cell gets no label and later columns still line up. Checked against `CustomersPage.tsx:186` (`colSpan=8` dues row) and the `th colSpan=2` totals in `FeesPanel` and `ReceiptDetailPage`, which use the scroll layout anyway.
  - Rows added later are labelled.
- **Bottom bar vs content.** `.content` reserves the bar height plus the inset (`responsive.css:134-137`). Toasts are at the top, so they do not collide with the bar.
- **HEIC.** Not an issue (see S-4). The backend and frontend accept exactly JPEG, PNG and PDF.
- **e2e locators (`frontend/e2e/counter-flow.spec.ts`).**
  - The run uses Playwright's default 1280×720 viewport, so the desktop layout applies.
  - `getByRole('navigation')` → New Job / More / Reminders all still resolve inside the single top nav.
  - `getByLabel('Upload Aadhaar card')` is unaffected by the new "Take photo of Aadhaar card" button.
  - Audit log `getByRole('table')` still matches, because it uses the scroll layout.
  - Not run: the owner runs e2e.
- **Rule 10.** The diff touches no existing test or e2e file. All six test files in the diff are new (+387 lines). `test/utils.tsx` only adds `stubViewport`.

## Checks run

Run on `feat/frontend-responsive` at 70a89b4 in a scratch detached worktree (since removed): `bash scripts/check.sh frontend`.

| Step | Result |
|---|---|
| npm ci | PASS |
| TypeScript build | PASS |
| ESLint | PASS |
| Vitest | PASS: 52 files, 740 tests passed |

Not run:

- e2e, which the owner runs.
- Real-device checks. S-2, S-3 and S-4 need an iPhone (Safari and VoiceOver) and an Android phone to confirm.

## Resolution (19 Dec 2026)

Fixed in ef3cc05 on `feat/frontend-responsive`: S-1 (Filters panel stays open with the problem shown by the button), S-2 (explicit ARIA roles on card tables, labels hidden from screen readers), S-3 (scroll padding; bottom bar hidden while typing or with the keyboard open), S-4 (camera photos shrunk to JPEG, longest side 2500px), N-1 – N-10 (current tab on detail pages, focus to the page heading, counts only applied filters, "Done", observers only on phones, sticky bar, screen-only width rules, camera on coarse pointers, toasts above dialogs, table names from captions). N-11, N-12 left. Frontend check: 754 tests. Not yet checked on real phones (keyboard detection, camera memory, VoiceOver).
