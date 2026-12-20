# Review: several pictures make one document; Departments search

- Change reviewed: `feat/frontend-multipage-upload`, commit `e41c414` (21 files, +1015 / -74, frontend only)
- Reviewer: review agent, 2026-12-20
- Verdict: **no blocking findings.** Four should-fix items (S-1 to S-4) before the trial on phones; the rest are nice-to-have.

## Checks actually run

| Check | Result |
|---|---|
| `bash scripts/check.sh frontend` in a detached temp checkout of `e41c414` | **PASS**: npm ci, TypeScript build, ESLint, tests (60 files, 885 tests passed) |
| PDF writer output checked with the backend's libraries | `imagesToPdf` run under vitest on real JPEGs made with Pillow (baseline RGB 1600x1000, progressive RGB, greyscale, CMYK). Every PDF opened with `pypdfium2` at the backend's 200 dpi (1653x1034 px per page) and with `pypdf` in strict mode, with no warnings. `check_upload` (server file validation) accepted the 3-page PDF. `ocr_local.load_pages` returned 3 pages. RGB, progressive and grey pages rendered with the right colours; the CMYK page did not (see N-1) |

The temporary checkout and the test script I added to it have been removed.

## Should fix

### S-1 FillFromDocument throws the pages away before the upload has finished, so a failed read means taking every photo again
`frontend/src/components/FillFromDocument.tsx:44` and `:63`. `chosen` starts `start(...)` with `void` and returns `undefined`, so `PagePicker.hand` treats it as success and clears the tray at once (`PagePicker.tsx:157`). That contradicts the contract written on the component ("`onSubmit` may answer `false` when the upload failed: the pages then stay"). ChecklistPanel and CustomerDetailPage do return `false` on failure. FillFromDocument is the most-used path (New customer, New job, Add vehicle).
- Scenario: at the counter the staff member photographs the front and back of an Aadhaar and taps "Read the document". The upload fails because the shop Wi-Fi drops or the server times out. The error appears, the tray is empty, and the customer has to hand the card over again for two more photos.
- Fix: have `useDocumentRead().start` return (or resolve to) whether the upload was accepted, and return that from `onSubmit`. For example, `onSubmit={async (f) => { onStart?.(); return await start(f, ...) }}`, where `start` resolves `false` on an upload error. Add a test that copies the PagePicker "keeps the pages when the upload fails" case for FillFromDocument.

### S-2 A camera photo that is still being prepared is left out when the employee taps Upload straight away
`frontend/src/components/PagePicker.tsx:191`, `:217`, and `TakePhotoButton.tsx` (`preparing` state). TakePhotoButton shrinks the photo itself and shows "Preparing photo...", but PagePicker never hears about it. `working` stays `''`, so "Upload", "Read the document" and "Add another page" stay enabled. Then `onFile` calls the `add` closure from the render in which the change event fired, which holds a stale `pages`.
- Scenario: on a slow Android phone, the staff member takes the back photo and taps "Upload" while the button still says "Preparing photo..." (1 to 3 s for a 12 MP photo). Only the front is uploaded, and the tray is cleared. A moment later the back photo shows up alone in a new tray, and it is easy to upload it as a separate document. In another sequence (4 pages, a camera photo being prepared, a gallery pick finishing first), the stale `pages.length` at `:115` lets the tray grow to 6 pages, past `MAX_PAGES`.
- Fix: give TakePhotoButton an `onPreparing(boolean)` prop, or let PagePicker take the raw camera file and call `prepareUpload(f, 'camera')` itself inside `add`, so the `busy`/`working` guard covers it. Compute `room` inside the `setPages` updater (or from `live.current`) and not from the closure.

### S-3 Thumbnails decode full-resolution photos, which can crash the tab on phones
`frontend/src/components/PagePicker.tsx:119` and `:198`. Each thumbnail is an `<img>` on an object URL of the prepared file. With the `document` purpose, a gallery JPEG under 10 MB and 40 MP is kept unchanged. A 24 MP iPhone photo (which iOS turns into JPEG when picked) decodes to about 96 MB of bitmap, even when it is drawn at 8rem. Five of these take about 480 MB. `picturesToPdf` then decodes each full-size original again (one at a time, which is good) for each of up to 4 attempts.
- Scenario: an older iPhone or a 3 GB Android tablet. The employee picks 5 WhatsApp or gallery photos at once, and Safari reloads the page ("A problem repeatedly occurred"), losing the tray and the form.
- Fix: make the thumbnail a small JPEG once per page (`toPageJpeg(file, 320, 0.7)`, then an object URL of that blob) and keep the full file only for the final PDF or upload. Also add `decoding="async"` on the `<img>`. Optional: decode each original once in `picturesToPdf` and reuse the decoded bitmap across attempts, or step the size down only for the pages that are too big.

### S-4 Combining lowers the resolution the server sees, which can stop the Aadhaar Secure QR being read
`frontend/src/lib/pdf.ts:122` to `:125`, and the server's `_pdf_pages` (`backend/app/services/integration/ocr_local.py:229`). A single camera photo goes up at up to 2500 px on its long side, and the QR finder runs on that full image. In the combined PDF each page is redrawn to at most 2000 px and placed on a 595 pt page. The backend renders a PDF page at `min(200/72, 3000/longest)`, which gives 1653 px across for a landscape card, about 35% fewer pixels than the single photo. The fallback steps (1600/0.6, 1200/0.5) lose more. The dense UIDAI Secure QR is the first field read for Aadhaar, so photographing front and back together can read worse than the back alone.
- Scenario: front and back of a PVC Aadhaar, taken as two photos, are uploaded as one PDF. The QR on page 2 is not found, the printed text is read instead with lower confidence, and more fields need checking by hand.
- Fix (frontend): start at `[2500, 0.85]`, matching `PHOTO_MAX_SIDE`. Five such pages are about 1 to 1.5 MB each, still under 10 MB. Keep the smaller steps only as a fallback. **Backend request (not frontend-owned):** for a PDF page that is a single full-page image, decode the embedded image at its own resolution (or render at a scale based on the image's pixel size), so combining costs nothing. Until then, document that a picture taken alone keeps more detail.

## Nice to have

- **N-1 CMYK JPEGs come out with inverted colours.** `frontend/src/lib/pdf.ts:98`. Verified: a Pillow CMYK JPEG (Adobe-inverted) rendered red as `(0, 4, 36)` in pdfium. This cannot happen today, because `picturesToPdf` re-encodes every page through a canvas (always 3-component baseline), but `imagesToPdf` is exported. Either add `/Decode [1 0 1 0 1 0 1 0]` when an Adobe APP14 marker is present, or refuse `components === 4`. Also refuse lossless or arithmetic SOFs (C3, C5 to C7, C9 to CF), which `/DCTDecode` readers handle poorly, and say in the doc comment that the function expects canvas-made baseline JPEGs.
- **N-2 A real problem can be hidden by the PDF message.** `PagePicker.tsx:101` and `:105`. When a PDF is picked together with an unreadable picture, only `PDF_MIX` is shown, and the unreadable-picture message is lost. `problems.push(message ?? '')` can also push an empty string, so the alert shows `' '`. Filter out empty strings and join the PDF message with the others.
- **N-3 Focus is lost when the tray opens or closes.** In trigger mode (FillFromDocument), the "Upload a document to fill" button unmounts as soon as the first picture arrives, and the tray buttons unmount on success or Cancel. Keyboard and screen-reader users are dropped to `<body>`. Move focus to the tray group (or its first button) when it opens, and back to the trigger, input or status message when it closes. The `role="status"` paragraph is mounted together with its text, and VoiceOver often does not announce a live region created that way. Keep an empty status element always mounted.
- **N-4 "Remove" buttons do not say which page well enough for every user, and the error does not name the page.** The labels are fine ("Remove Page 2 (back)"). However, when `toPageJpeg` throws `UNREADABLE_PICTURE` during combining, the message does not say which page. Catch the error per page and name it ("Page 2 (back) can't be read").
- **N-5 One test assertion was dropped.** `frontend/src/pages/ReuseUncheckedDocuments.test.tsx:285`. The old test asserted that the row's upload input disappears while a picture is being prepared, so that one pick sends one file. The new test drops that and checks nothing in its place for the preparing state, while GalleryPictures still checks `input.disabled`. This is not a weakening of what the feature promises now, but add `expect((input as HTMLInputElement).disabled).toBe(true)` before `slow.finish()` so the guard against a double pick is still tested on the checklist. No other assertion was removed or loosened: the other test edits add the new "Upload" or "Read the document" click and update the status text.
- **N-6 Search briefly says "nothing matches" while services are loading.** `frontend/src/pages/DepartmentsPage.tsx:46`. `nothing` ignores `services.isPending` and `services.isError`. Typing "tenant" before `/services` has loaded (or after it failed) says "No department or service matches", although Police has it. Add `services.isSuccess` to the condition. A failed vehicle-services request (`:33`) is not shown at all; show a small ErrorNotice when `searching && vehicleServices.isError`.
- **N-7 Search normalisation could be better.** `frontend/src/lib/departmentSearch.ts:6` and `:13`.
  - `[^\p{L}\p{N}]` removes combining marks (`\p{M}`), so Hindi or Kannada words are split into single letters and match far too much. Keep `\p{M}`.
  - Accents are not folded. `normalize('NFD').replace(/\p{M}/gu,'')` is suitable for Latin text only, so do it after the point above, for Latin text only.
  - Plain substring matching makes short words noisy: "pan" matches "company" and "panchayat", "rc" matches "source", "form" matches "information". Consider matching at word starts (`(^| )word`), at least for words under 4 characters.
  - "e-KYC" becomes "e kyc", so typing "ekyc" finds nothing. Also compare against a copy of the text with the spaces removed.
- **N-8 Matched services are listed for any one leftover word.** `departmentSearch.ts:40`. With "tenant form", a service containing only "form" is listed next to the Tenant Verification one. Put the services that hold every leftover word first, and fall back to any-word only when none do.
- **N-9 The result count is not announced, and the matched-service lists all have the same name.** Typing filters the grid silently. Add a polite live "N departments match" status. Each `ul[aria-label="Matching services"]` (`DepartmentsPage.tsx:129`) has the same name. Use `aria-label={`Matching services in ${d.name}`}`.
- **N-10 Every single picture now needs one more tap.** A single photo used to upload at once. Now it waits in the tray for "Upload" or "Read the document". This is the right design for front and back, but it is a behaviour change the owner should know about before the trial. The e2e test (`counter-flow.spec.ts:83`) shows it.
- **N-11 A retried upload has no idempotency key.** `uploadDocument` sends no idempotency key (this was already so). Combining makes a retry more likely (bigger file, longer upload), and a response lost after the server stored the file then creates a duplicate document. Documents are not covered by the payment idempotency criterion, so this is only for a later change.

## Checked and fine

- **PDF structure.** Header with a binary comment, `N 0 obj` offsets, xref entries of 20 bytes each (`nnnnnnnnnn 00000 n \n`), `/Size` = highest object + 1, `startxref` pointing at `xref`, and stream `/Length` values that match the bytes. Every string is ASCII or Latin-1 and encoded one byte per character (`latin1()`), and the JPEG bytes are counted as bytes, so string length equals byte length. pdfium (Chrome's engine) and pypdf strict mode open the output, and the server's `check_upload` and `load_pages` accept it. Safari's PDFKit was not tested; the structure is the minimal standard layout it handles.
- **`jpegInfo`.** Skips APP segments by their length, so an EXIF thumbnail's SOF is not mistaken for the main one. Handles fill bytes and RST/SOI markers, and reads width, height and component count from SOF0 to SOF15 except C4, C8 and CC. Grey gives `/DeviceGray`. Progressive (SOF2) rendered correctly in pdfium.
- **EXIF orientation.** `toPageJpeg` decodes with `createImageBitmap(..., { imageOrientation: 'from-image' })`, with the same fallback as the existing `photo.ts`. Thumbnails use `<img>`, which applies EXIF itself. A single picture is sent as it is, and the server applies `exif_transpose`.
- **10 MB fallback.** The steps are tried in order, `pdf.size <= MAX_UPLOAD_BYTES` matches the server's `MAX_BYTES` (10 MiB), and the body limit has 256 KiB of headroom. The final error is clear. The test confirms all 4 steps are tried.
- **Memory while combining.** One decoded bitmap at a time, closed in `finally`, and the canvas is zeroed after `toBlob`. The concern is the thumbnails (S-3).
- **iOS `capture` and `multiple`.** The gallery input has `multiple` and no `capture`, so iOS offers a multi-select Photo Library, Take Photo and Files. The camera button keeps `capture="environment"` with no `multiple` (iOS ignores `multiple` with `capture`), and "Take photo of the next page" adds pages one by one. This is the right split. `.heic` is left out of `accept`, so iOS still turns HEIC into JPEG.
- **Object URLs.** Revoked on Remove, Cancel, success and unmount (through `live.current`). The double run of the `setPages` updater in React StrictMode only revokes twice, which does no harm. The test checks the revoked URLs.
- **Double submit.** The `busy` ref covers `add`, `finish` and the single-PDF path. The double-click test sends once. ChecklistPanel (`sending` set) and CustomerDetailPage (`working` ref) have their own guards.
- **Upload failure and unmount.** ChecklistPanel now hides the row with `hidden` and does not unmount it, so the tray survives a failed upload, and the CSS rule `.checklist-actions[hidden]` makes sure it is hidden. `alive` is checked after every await, and an unmount while preparing sends nothing (the test is kept).
- **A PDF mixed with pictures** is refused with a clear message, and a PDF alone is handed over at once as before.
- **375 px layout.** The thumbnail grid of `minmax(8.5rem, 1fr)` gives 2 columns, `.actions` wraps, the picker has `min-width: 0`, and the search input is `flex: 1 1 16rem`. Matched-service links are at least 2rem high. Not checked on a real device.
- **Links to `/jobs/new?service_id=N`.** `NewJobPage` reads `service_id` through `positiveId`, preselects the service and lets it be changed. RtoServicePanels and DepartmentPage use the same URL for vehicle and department services, so the vehicle-service links behave the same as on the Vehicles tab.
- **No nested links.** `MatchedServices` is a sibling `<ul>` after the tile link inside the `<li>`, not inside the `<a>`, for department tiles and for the Vehicle Insurance & RTO tile.
- **Search behaviour.** Vehicle services are fetched only once something is typed. Every word must match somewhere in the department and its services. Escape and Clear reset the search. "tenant" shows Police, and the vehicle tile matches "rto" and "vahan". The tests cover these.
- **AGENTS.md security criteria.**
  - The file goes through the existing authorised endpoints, and the server still checks the type by signature (PDF/PNG/JPEG), the 10 MB limit and the page count.
  - No document bytes or URLs leave the browser except through the upload. Object URLs are local `blob:` URLs and are revoked.
  - Nothing is logged, and there are no new dependencies (the PDF writer is hand-written).
  - No contract change: no route, field or status changed.
  - OCR does not overwrite verified data: the review flow is unchanged.

## Requests outside the frontend

- Backend (S-4): read a single-image PDF page at the embedded image's resolution, or raise the render scale for such pages, so a combined front-and-back PDF reads as well as separate photos (QR included).

## Resolution (owner, 20 Dec 2026)

Fixed in `feat/frontend-multipage-upload` commit cf85011 (on top of e41c414):

- S-1: `useDocumentRead().start` resolves true/false; FillFromDocument keeps the tray when sending fails (test with a 503).
- S-2: TakePhotoButton reports `onPreparing`; submit, add and cancel wait for it; picks are queued and free slots come from current pages, so never more than 5 (tests).
- S-3: thumbnails are 320 px JPEGs, revoked on remove, cancel, unmount and late completion.
- S-4: PDF pages are sized pixels × 72/200 pt, so the backend's 200 dpi render reads each picture at its own size; the size ladder starts at 2500 px / 0.85. No backend change needed.
- N-2 to N-9 fixed as suggested (N-7: Latin accents folded, other scripts kept, hyphens and dots joined).
- Not done: N-1 (pages are always re-encoded through a canvas, so CMYK never reaches the writer), N-10 (owner told about the extra tap), N-11 (upload idempotency for documents; existing behaviour, left for later).

Checks on cf85011: `bash scripts/check.sh frontend` passed (895 tests); `bash scripts/check.sh e2e` passed.
