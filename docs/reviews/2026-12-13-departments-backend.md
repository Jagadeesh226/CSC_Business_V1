# Review: Departments (backend)

- Backend branch: `feat/backend-departments`, commit `46d69bc` (on `origin/main` `7904f95`)
- Contract: local branch `owner/departments-contract` (`0b83106`), `docs/contracts/openapi.json`
- Owner rules checked against: `recent_job_count` is centre-wide (same rule as customer visit counts). That is not a defect.
- Reviewer: independent review agent. I read the full diff (16 files). I ran the backend checks in a scratch worktree with the owner's contract copied in, and I probed `normalise_logo` directly with crafted images.

## Verdict

**Approve with follow-ups.** I found no blocking defect.

- **Image handling is sound.**
  - The format is sniffed from the magic bytes, and the allowlist is passed to `Image.open(..., formats=[...])`. Pillow never tries other decoders.
  - Width, height and pixel count are checked from the header before `load()`.
  - JPEGs decode through `draft()` at reduced size.
  - Truncated files fail with 422, because `LOAD_TRUNCATED_IMAGES` is not set anywhere.
  - Output is rebuilt from bare pixels with `Image.frombytes`, so no metadata survives.
- **Authorization is correct.** GET is open to anyone signed in, and PUT/DELETE need `AdminUser`. All six routes are in the permission matrix. The catalogue has no record-level rules, and logos follow the same "everyone signed in reads" rule as the catalogue itself.
- **GET headers are right.** It sends `Content-Type: image/png`, `X-Content-Type-Options: nosniff` and `Cache-Control: private`. The ETag is the SHA-256 of the stored PNG. The image is identical for every user, so private caching leaks nothing between users.
- **Concurrent uploads return 409 safely.** Upload is a plain `DELETE ... RETURNING`, then an insert. Two uploads at once hit `uq_catalogue_images_{category,service}_id`, and `_add_unique` turns that into 409. Under READ COMMITTED, the second DELETE waits for the first transaction, skips the row it already removed, and its insert then violates the unique key. I traced this; no test covers it (see N-5).
- **`logo_version` is reliable.** It is the row id from a sequence, so it is never reused.
- **The migration is correct.**
  - It chains on head `c7d8e9f0a1b2`.
  - Every constraint, foreign key and index has an explicit name.
  - Existing rows get `'departments'` from the server default.
  - The downgrade reverses the upgrade in order. `test_migration_puts_existing_categories_on_departments` runs a real downgrade then upgrade, and conftest runs `alembic upgrade head`.
- **The counts are correct.**
  - The window is `now() - make_interval(days => 90)` on `timestamptz`, so it is a rolling 90 × 24 h window. The server timezone does not affect it.
  - The boundary is inclusive, and the tests pin it to the second.
  - Cancelled jobs are excluded. Jobs with no service are skipped.
  - Categories with no services, or with no recent jobs, get 0 through `coalesce`.
  - The list queries fetch only `CatalogueImage.id`, never the image data.
- **Audit details contain nothing sensitive:** version ids, sha256, byte size and width/height. No file name or content.
- **The contract matches.** The contract-drift step of `check.sh` passed against the owner's contract.
- **No tests were weakened.** The only change to an existing test adds `"tab": "departments"` to an expected `CategoryRef`, which is a new field.

## Findings

### Blocking

None.

### Substantive

**S-1: `warnings.catch_warnings()` inside a thread pool leaves a process-wide warning filter behind** (`backend/app/services/logo_image.py:72-75`)

`catch_warnings` saves and restores the global `warnings.filters` list, and Python documents it as not thread-safe. `normalise_logo` runs in the thread pool, and two decodes can overlap (`_DECODE_SLOTS = 2`).

Failure scenario:
1. Upload A enters `catch_warnings` and saves the filters as F0.
2. Upload B enters, saves the filters as F0 plus "error", and adds "error" again.
3. A exits and restores F0.
4. B exits and restores F0 plus "error".

The `error` filter for `DecompressionBombWarning` now stays in the API process for good. I reproduced this on the first try with two overlapping 4000×4000 uploads: afterwards `warnings.filters` contains `('error', None, DecompressionBombWarning, None, 0)`. The reverse interleaving also happens: B decodes with A's filter already removed.

Practical impact today is small. Other Pillow users in the API process (fpdf2 receipts) would raise instead of warn only on images over 89 MP. But it is global state mutated from request threads. It is also unnecessary: every image that triggers the warning (over about 89 MP) is already refused by the module's own `MAX_LOGO_PIXELS = 25 MP` check two lines later.

- Fix: delete the `warnings.catch_warnings()` and `simplefilter` lines. Keep catching `Image.DecompressionBombError`, which Pillow raises above twice its limit, before our own check runs. The existing `bomb-header` test (60 000 × 60 000) still covers that path.

### Non-blocking

**N-1: 16-bit greyscale PNGs come out white** (`backend/app/services/logo_image.py:94`)

Pillow opens a 16-bit greyscale PNG as mode `I;16`. `convert("RGB")` clips each value to 0–255 instead of scaling it. Verified: a flat `I;16` image at 30000 (about 46 % grey) is stored as `(255, 255, 255)`. Any mid-tone 16-bit greyscale logo turns almost entirely white. It is not a security issue, and 16-bit RGB(A) PNGs are fine.

- Fix: if `image.mode in ("I;16", "I;16B", "I", "F")`, scale to 8 bits first, for example `image = image.point(lambda v: v / 256).convert("L")` for `I;16`. Alternatively, reject these modes with 422.

**N-2: Peak memory per decode is about 100–200 MB** (`backend/app/services/logo_image.py:25`, `:34`)

A 5000 × 5000 PNG, which is allowed and only about 100 KB on disk, needs about 100 MB of extra RSS to decode in any mode (RGB, RGBA, P, LA, I;16). `convert` and `exif_transpose` can briefly double that. With two decode slots, one burst of admin uploads can take 200–400 MB. Only admins can trigger it, so the risk is low. On the small Mumbai VM planned for hosting, it is still worth bounding.

- Fix (optional): lower `MAX_LOGO_PIXELS` to about 16 MP (4000 × 4000 is far more than a logo needs), or use one decode slot.

**N-3: A category's `recent_job_count` includes jobs of inactive services** (`backend/app/repositories/catalogue_repository.py:61-71`)

This is deliberate (`test_inactive_services_still_count_for_their_category`). However, `GET /service-categories?active=true&sort=popular` can then rank a category above another only because of a service that is no longer offered. Treat this as a product question for the owner, not a bug. If the owner wants "popular among what you can pick", join on `Service.is_active` when `active=True`.

**N-4: The new index probably does not help the aggregate**

`service_job_counts()` groups the jobs of the last 90 days across all services, then joins. Its predicate is a range on `created_at`, and `status` needs the heap, so `(service_id, created_at)` serves single-service reads (`GET /services/{id}`) rather than the list. At CSC data volumes this does not matter. Revisit with `EXPLAIN` if jobs grow into the hundreds of thousands.

**N-5: Missing tests for the image and upload edge cases**

These cases are not tested:
- concurrent PUT (the 409 path)
- animated WebP/APNG: only the first frame is kept (verified manually)
- CMYK JPEG converts correctly (verified manually)
- palette PNG with tRNS keeps its alpha (verified manually)
- truncated PNG/JPEG returns 422 (verified manually)
- `I;16` (N-1)

Adding them would lock in current behaviour.

## Checks run

In the scratch detached worktree of `46d69bc`, with `docs/contracts/openapi.json` replaced by the version from `owner/departments-contract`:

`TEST_DATABASE_URL=postgresql+psycopg://csc_test:…@localhost:5433/csc_crm_test bash scripts/check.sh backend`

- Ruff lint: PASS ("All checks passed!")
- Ruff format: PASS (227 files already formatted)
- pytest: PASS, **1980 passed** in 181 s, 0 failed or skipped. This includes `tests/test_departments.py` (39 tests) and the migration downgrade/upgrade test. conftest runs `alembic upgrade head`.
- OpenAPI contract in sync: PASS against the owner's contract
- Overall: "All required checks passed.", exit 0

Manual probes of `normalise_logo` (Pillow 13.0.0, from the branch's `.venv`):

| Input | Result |
|---|---|
| I;16 PNG, value 65535 | 64×64 RGB white, as expected |
| I;16 PNG, value 30000 | stored as white (N-1) |
| CMYK JPEG | RGB, correct colour |
| LA PNG | RGBA, alpha kept |
| P PNG with tRNS | RGBA, transparent pixel stays transparent |
| animated WebP (25 frames) | first frame only, OK |
| APNG (25 frames) | first frame only, OK |
| PNG cut in half | 422 "could not be read" |
| JPEG cut in half | 422 "could not be read" |
| 5000×5000 RGBA / P / RGB / LA / I;16 PNG | accepted, 256×256, about 100 MB extra peak RSS each (N-2) |
| 5000×5000 lossless WebP (1 KB) | accepted, 256×256 |
| 5000×5000 JPEG | accepted via `draft`, low memory |
| 4000×6000 PNG with EXIF orientation 6 | accepted, about 96 MB extra peak RSS (the rotation itself is covered by `test_exif_orientation_is_applied_before_stripping`) |
| two overlapping 4000×4000 decodes in threads | global `DecompressionBombWarning` error filter left behind (S-1) |

## Resolution (13 Dec 2026)

Fixed in a7d891d and 48c904e on `feat/backend-departments`:

| Finding | Outcome |
|---|---|
| S-1 | Thread-unsafe warnings filter removed; DecompressionBombError still gives 422. |
| N-1 | 16-bit greyscale scaled to 8-bit (mid-grey test added). |
| N-2 | MAX_LOGO_PIXELS lowered to 16 MP. |
| N-3 | Owner decision: a department's count sums only its active services. Contract description updated (owner branch 1c8f490). |
| N-5 | Tests added for animated WebP/APNG, CMYK, palette transparency, truncated files, 16 MP edge. Concurrent-upload test skipped (needs separate committed transactions). |
| N-4 | Left as a note. |

Backend check after the fixes: 1988 passed, contract in sync.
