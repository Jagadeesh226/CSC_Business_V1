# Review: SRS catalogue loader, vehicle_insurance tab, gallery pictures on every upload

- Branches reviewed (local):
  - `owner/srs-catalogue` at `21f93d9` (`bbe3dd2` catalogue JSON, loader and logo maker; `21f93d9` contract)
  - `feat/backend-vehicle-insurance-tab` at `d2dca84`
  - `feat/frontend-srs-catalogue` at `e7fadf3` (on top of the owner branch; `34020ea` regenerates the API types)
- Checked against: `origin/main` at `66af4eb`. That includes `catalogue_service.py`, `catalogue_repository.name_taken`, `schemas/catalogue.py`, `routes/catalogue.py`, `scripts/trial/setup_trial.py`, and the migration chain.
- Owner decisions applied: those of 19 Dec 2026, as given in the review request.
- Reviewer: review agent, 19 Dec 2026

## Verdict

| Branch | Verdict |
|---|---|
| `feat/backend-vehicle-insurance-tab` | **Approve.** Small and correct; the migration down/up is tested. |
| `feat/frontend-srs-catalogue` | **Approve, with should-fix items.** `check.sh frontend` passes. S-1 to S-3 are real bugs or regressions, but none of them loses data. |
| `owner/srs-catalogue` (loader) | **Fix B-1 before running it on the trial server.** The dry run writes nothing, credentials are never printed, and a second run changes nothing except the 4 `replace_logo` uploads. But a name collision moves a switched-off SAMPLE service, and its fake job, into the real Vehicle Insurance department. |

I could not check the fees against the SRS itself. I had only the JSON (its `source` line) and the names in it. The fee notes below are about consistency and plausibility, not about the SRS table.

## Blockers

### B-1 (loader, trial server): "Vehicle Insurance Renewal" takes over the SAMPLE service `TRIAL_INSURANCE` and switches it back on

`scripts/catalogue/load_catalogue.py:69-77` (`find`), `:136-139`. The data comes from `scripts/trial/setup_trial.py:95`.

`find()` matches by code first. If no code matches, it matches by any of the entry's `match` names **or its own `name`**, after case and space folding, across **all** services: inactive ones, those in other departments, and those on the RTO tabs. `trial.sh setup` creates the service `TRIAL_INSURANCE`, "Vehicle insurance renewal", in the SAMPLE category "Vehicle services (sample)". The owner later switched it off. `VI_RENEWAL` has no `match` list, but its name folds to the same text.

I reproduced this against a fake API using `httpx.MockTransport`. The fake data was that SAMPLE service plus an "Insurance" service. The scratch files are deleted.

- Dry run: 0 writes. It printed `service 'Vehicle insurance renewal' -> 'Vehicle Insurance Renewal'`.
- Run 1: service 10 `TRIAL_INSURANCE` was renamed and moved into the new Vehicle Insurance category, `is_active: true`.

On the trial server this means:
- The SAMPLE service becomes active in the real Vehicle Insurance panel. Its code stays `TRIAL_INSURANCE`, because codes cannot be changed.
- Its fake job ("Insurance renewal GA03T1002", customer Ravi Kamat) counts towards the panel's "most used" order and its reports.
- Its SAMPLE description is replaced with "Fee varies", so nothing marks it as a sample any more.
- Its sample document requirements (RC, insurance policy) come with it.

If the name were *not* matched, the `POST` would fail with 409 instead. `uq_services_name_lower` is case-insensitive and includes inactive services. So the loader needs an explicit decision here; leaving the match out is not enough.

The live server is not affected, because `setup_trial.py` never runs there.

**Fix:** have the loader skip name matches on codes that start with `TRIAL_`. Before creating, rename the clashing SAMPLE service to "Vehicle insurance renewal (sample)" (the loader or the owner by hand can do this), then create `VI_RENEWAL` fresh. Alternatively, the owner can decide to reuse it, but then also add `"match": ["Vehicle insurance renewal"]`, so the choice is visible, and clean up the fake job.

## Should fix

### S-1 (loader): name matching can pull a service out of an RTO panel

`load_catalogue.py:69-77`.

Owner decision: RTO stays in the Vehicles tab, untouched. `find()` never looks at the matched service's `category.tab`. Generic match names such as `GI_HEALTH`'s `"Insurance"` would move any service with that name, including one in RTO Vahan or RTO Sarthi. I can't see the trial's 12 RTO services (they are not in the repo), so I can't rule this out. The same applies to entry names: any RTO service named, for example, "Train Ticket" would also be taken.

**Fix:** in `find()`, ignore name matches whose `item["category"]["tab"]` is `rto_vahan` or `rto_sarthi` (`ServiceRead.category.tab` is already in the list response). Have the dry run print the source department of each `->` line. Either way, the owner should read every `->` line of the dry run before the real run.

### S-2 (frontend): Replace dialog: the Replace button stays disabled for good

`frontend/src/components/ReasonDialog.tsx:44-50`.

Scenario: choose a picture. While it is being prepared, open the picker again and cancel. Chrome clears the selection and fires `change` with no file. `choose(undefined)` moves the ticket on, but it never resets `preparing`. The first preparation then returns early, because its ticket is stale. `preparing` stays `true`, so Replace stays disabled until the dialog is closed.

I confirmed this with a probe test in the scratch worktree; the probe was then deleted. Result: `expected true to be false` on `button.disabled`.

**Fix:** in the `!chosen` branch, also call `setPreparing(false)` and `setProblem('')`. Add the probe as a test.

### S-3 (frontend): nothing shows "busy" while a picture is being prepared, so a second pick uploads twice

- `frontend/src/pages/CustomerDetailPage.tsx:339-351`
- `frontend/src/components/VehicleScreenshotPanel.tsx:46-56`
- `frontend/src/components/ChecklistPanel.tsx:117-129`

Before this change, `busy` / `uploading` was set as soon as the file was chosen. Now it is set only after `await prepareUpload()`. On a phone, decoding a 12 MP photo can take a second or more. During that time:
- The file input and the "Upload vehicle document" button stay enabled.
- The vehicle Document kind select stays enabled. The upload then uses the kind captured at the time of the pick, while the select shows the new kind.
- On the customer page and the vehicle page, a second pick starts a second upload, so the same customer gets two documents.
- In the checklist, a second pick is ignored without any message (`sending`), and the row shows no progress.

**Fix:** set busy before preparing, with text such as "Getting <name> ready…", and clear it on the error paths. Alternatively, keep a ticket per component, as `documentRead.ts` does.

### S-4 (frontend): PNG screenshots over 2500 px are now shrunk and turned into JPEG on every upload path

`frontend/src/lib/photo.ts:66` (`shrinkPhoto`), called from `prepareUpload` (`:152-153`).

On `main`, only the camera button shrank photos. Now every PNG or JPEG with a long side over 2500 px is redrawn to 2500 px as a JPEG at quality 0.85, even when it is well under 10 MB. Some examples:
- An iPhone Pro Max screenshot (1290×2796) becomes 1153×2500.
- A scrolling screenshot (1080×6000) becomes 450×2500, which OCR may not be able to read.

Vehicle-app screenshots are read field by field, and the real ones read 41/41 at full size. This may lower that rate.

**Fix:** for PNG, only shrink when the file is over `MAX_UPLOAD_BYTES`. Alternatively, cap by pixel area (for example 8 MP) instead of by the long side. Then re-read one real screenshot locally (never commit it).

## Nits / notes

- **N-1, loader `replace_logo`** (`load_catalogue.py:123,145`): the 4 entries with `replace_logo` re-upload on every run. In the simulation, run 2 made 79 writes: 75 PATCHes that changed nothing, plus 4 logo PUTs. Each PUT adds an audit row and a new `logo_version`, so every client fetches those logos again. This is harmless. To make it one-shot, drop the flag after the first live run, or skip when `logo_version` already differs from the value you saw before the run.
- **N-2, loader overwrites hand edits on matched items:** `description` (the fee text), `sort_order` and `requires_vehicle` are overwritten. The memory notes mention hand-entered "service subtitles" on the trial; on matched department services they would be replaced. Intended, but worth saying in the docstring.
- **N-3, loader:**
  - The login file is split on whitespace, so a password with a space fails to log in. It fails safely: only the status is printed.
  - The file's permissions are not checked.
  - The loader never logs out.
  - `page_size` and `include_inactive` are ignored by the API (the lists are not paged, and `active=None` already returns all). Harmless but misleading.
  - The dry run prints the method and path, not the body, so fee changes are not visible. A missing logo is a warning, not a failure.
  - Running against a backend without `d2e3f4a5b6c7` exits with a 422 at category 13, after 12 are done. A rerun is safe, but deploy the backend first.
- **N-4, dry run:** confirmed to write nothing to the catalogue: 0 non-GET requests apart from the login `POST`. The login creates a session and its audit row; that is expected. Credentials are never printed: the password was absent from all output, and a failed login prints only the status. `--insecure` is opt-in (`store_true`, so `verify=True` by default).
- **N-5, fees (consistency only, not against the SRS):**
  - Police uses "+ department fee"; every other fixed fee uses "+ applicable fee". This matches the owner's "150 + department fee" rule (fixed 150, the department fee added per job). The wording could be made consistent.
  - Goa Online fixed fees (350, 250, 450, 100) have no "+ fee" note. Confirm the SRS says none.
  - Overlaps to confirm with the client:
    - Passport: "New Passport Assistance" 500 and "Passport Fresh/Renewal/Changes" 500.
    - PCC: two services, Police PCC 200 and Indian PCC (Passport) 500.
    - Aadhaar: "Aadhaar Service" 150 and "Aadhaar Lost Card/Other" 200.
  - Values that stand out and are worth a second look against the SRS table:
    - PF/ESIS Registration: 5000, under Income Tax, not EPF.
    - Aadhaar Address Update: 450, against Mobile Update at 100.
    - PAN Change: 450, more than New PAN at 350.
    - Train Ticket: 50.
  - The old "Police form / PCC" service becomes "Police Form/Tenant Verification", not PCC. Old PCC jobs will show under that name. Old "Passport Seva (new, renew, lost)" jobs will show under "New Passport Assistance".
  - "Configurable" becomes the subtitle text for Money Transfer, AEPS and Bills.
- **N-6, JSON integrity:**
  - No duplicate codes, and no duplicate names or match names across entries.
  - All codes match `^[A-Z0-9_-]{2,50}$`, and the name lengths are within limits.
  - Fixed fees all have a value, so `fixed_needs_fee` passes.
  - All 37 `srs/*.png` logos are produced by `make_logos.py`, and there are none extra. I ran it into the scratchpad: 37 PNGs at 256×256, each non-empty. Checked by eye: the variation-selector emoji render. 🔁 (passport-renewal) and 🔄 (pf-transfer) look almost the same.
- **N-7, HEIC and the accept string** (`frontend/src/lib/files.ts:7`, `VehicleScreenshotPanel.tsx:14`):
  - Listing `.heic,.heif` in `accept` makes iOS Safari hand over the original HEIC instead of transcoding it to JPEG at pick time. Conversion then depends on Safari decoding HEIC in `createImageBitmap` (Safari 17+).
  - Dropping `.heic,.heif`, while keeping `image/*` and the conversion code, lets iOS do the conversion itself, which is more reliable.
  - On Chrome (desktop or Android), HEIC cannot be decoded. The user gets the clear `UNREADABLE_PICTURE` message, which is acceptable.
  - Android: `image/*,application/pdf` shows Camera, gallery and Files, which is fine.
- **N-8, EXIF orientation and memory** (`photo.ts:16`):
  - `createImageBitmap(file)` relies on the default `imageOrientation: 'from-image'`. Pass it explicitly, and check one portrait gallery photo on a real iPhone and Android phone. The output JPEG has no EXIF, so a wrong orientation would become permanent. This now applies to every gallery photo over 2500 px, not only to camera photos.
  - Full-size decoding of 48–108 MP photos can use 200–400 MB on low-end phones.
  - The canvas is not released (set `canvas.width = 0` after `toBlob`), and Safari has a total canvas-memory cap.
- **N-9, unmount:** the prepare step does not check `alive` on the customer page, checklist or vehicle panel. A pick followed by navigating away still uploads after the prepare finishes. `documentRead.ts` handles this correctly.
- **N-10, wording and leftovers:**
  - The hints still say "JPEG, PNG or PDF, up to 10 MB." (`ChecklistPanel.tsx:312`, `ReasonDialog.tsx:112`, `CustomerDetailPage.tsx:387`), but any picture is now accepted.
  - `id="vehicle-services"` (`RtoServicePanels.tsx:21`) is not used; the tile links to `/vehicles` without a fragment.
  - The option label "Vehicles tab: Vehicle Insurance" (`CatalogueDialogs.tsx:154`) does not match its siblings, "RTO Vahan" and "RTO Sarthi".
  - `LogoPicker.tsx:84` (admin logo upload) is the one upload box not wired to `prepareUpload`. It is admin-only and accepts WebP; say whether "every upload box" includes it.
- **N-11, tile accessibility:** it is a real `<Link>`. The icon is `aria-hidden`, so the accessible name is "Vehicle Insurance & RTO RTO Vahan, RTO Sarthi and vehicle insurance". It uses the same `dept-card` focus styles as the department tiles, and it works from the keyboard (tested). The gradient gives white text about 6.7:1 or better. OK.
- **N-12, backend:**
  - Migration `d2e3f4a5b6c7` sits on `c9d0e1f2a3b4`, which is the single head on `main`.
  - Downgrade moves `vehicle_insurance` categories to `departments` and then restores the old check. No data is deleted; only the panel placement is lost, which the docstring says.
  - The test runs down, checks that the old constraint refuses the new value, then runs up, inside the test transaction. Good.
  - The model's `CheckConstraint` matches the migration.
  - **Merge order:** `backend: contract` fails on the backend branch by itself, because `main`'s contract has no `vehicle_insurance`. Merge `owner/srs-catalogue` first.

## Tests: weakened or rewritten (rule 10)

None weakened.
- The assertions that changed follow the owner's new behaviour: the accept strings, the tab option list, the `/vehicles` tile added to the link list, and the RTO panel query now including `vehicle_insurance`.
- The two GIF-is-refused tests (`CustomersPhase2.test.tsx`, `VehiclesTab.test.tsx`) became `.txt`-is-refused, because a GIF is now converted. Each refusal path is still covered.
- New tests cover GIF and HEIC that cannot be decoded (`UNREADABLE_PICTURE`).
- In the backend tests, the assertions were extended, not relaxed: the set of all categories now also includes the new one.

## Checks actually run

| Check | Result |
|---|---|
| `bash scripts/check.sh frontend` in a detached scratch worktree of `e7fadf3` | **PASS.** npm ci, TypeScript build, ESLint, and tests: 57 files, 838 tests passed. |
| Probe test for S-2 (scratch only, deleted) | Failed as predicted: the button stays disabled. |
| Backend OpenAPI export from `d2dca84` (integ venv, no DB) compared with the owner contract `21f93d9` | **Identical.** It differs from `main`'s contract, as expected (merge order above). |
| `ruff check app tests` and `ruff format --check` (backend branch, including the migration) | PASS |
| `ruff check scripts/catalogue/` | PASS |
| Loader against a fake API (`httpx.MockTransport`): dry run, run 1, run 2 | Dry run: 0 writes. Run 1: B-1 reproduced. Run 2: 79 writes (75 no-op PATCH + 4 `replace_logo` PUT). Password never printed. |
| `make_logos.py` into the scratchpad | 37 PNGs, all 256×256 and non-empty, checked by eye. |
| Backend pytest (DB suite) | **Not run**, as asked. I read `tests/test_departments.py` instead. |

The scratch worktrees (`rev-srs`, `rev-srs-be`) and the simulation files are removed.

## Resolution (19 Dec 2026)

| Finding | Outcome |
|---|---|
| B-1, S-1 | Fixed in ee5d458 (`owner/srs-catalogue`): sample (`TRIAL_`) and RTO-panel items are never taken over by name; a switched-off sample holding a needed name is renamed "(old sample N)" first; an active clash stops the run. |
| N-1, N-2 (loader) | Only changed fields are written and a `replace_logo` logo is uploaded only when the item is renamed, so a second run writes nothing (checked on the trial site). |
| S-2, S-3, S-4 | Fixed in 6806902 (`feat/frontend-srs-catalogue`): Replace resets when the pick is cleared; busy is set before preparing and a second pick is ignored; the vehicle Document kind is locked while preparing; PNG/JPEG are kept byte for byte unless over 10 MB or 40 MP, and status screenshots are never touched under 10 MB. |
| Frontend N items | `.heic/.heif` dropped from accept strings, EXIF orientation applied, white background for JPEG, canvas freed, no upload after unmount, gallery/WhatsApp hint, LogoPicker uses prepareUpload. |
| Fee notes | Left for the owner to confirm with the client (Goa Online fees without "+ fee", the PF/ESIS fee under Income Tax, overlapping passport/PCC/Aadhaar services). |

Frontend check: 858 tests, green twice.
