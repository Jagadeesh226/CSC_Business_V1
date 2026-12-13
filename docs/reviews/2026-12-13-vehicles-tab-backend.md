# Review: Vehicles tab backend (client Phase 5)

- Branch reviewed: `feat/backend-vehicles-tab` @ `7d09664` (diff `origin/main...feat/backend-vehicles-tab`, 52 files)
- Contract: `owner/vehicles-tab-contract` (`docs/contracts/openapi.json`), copied into a scratch worktree for the check
- Reviewer: review agent, 2026-12-13

Owner-approved, so not reported as defects: VAHAN lookup removed entirely, details from the RC, phone typed by staff, expiry dates from the vehicle status screenshot (starred owner name never used), `national_permit` expiry type, nothing auto-applied from a screenshot, and no override when the screenshot number does not match (the person re-uploads).

## Verdict

**Approve after S-1 and S-2 are fixed, or the owner accepts them.** No blockers.

The migration is correct and safe on a database that already holds data. I tested it in both directions with lookup rows, CAPTCHA notifications, lookup tasks, challan values, `lookup`-sourced expiries and national-permit rows. No code still uses the removed lookup feature. Resolve re-checks the vehicle number under a row lock, is serialized against a double click, records dates through `record_expiry` (history, reminders, audit) and enforces record-level access. The starred owner name never reaches the proposal, the audit or the vehicle. The weak spots are in the screenshot parser's label matching (S-2) and in how a `mismatch` reading is surfaced (S-1).

## Blockers

None.

## Should fix

### S-1: a `mismatch` reading is a silent dead end, and it can be caused only by upload order
- `backend/app/services/vehicle_intake.py:553-556`: a confidently read number with no matching vehicle becomes `mismatch` for good.
- `backend/app/repositories/queue_repository.py:180`: only `needs_check`/`conflict` count as "vehicle readings to check".
- `backend/app/workers/ocr_handler.py:90-96`: the screenshot type needs no check, so the document's status becomes `uploaded`.
- **Scenario:** a new customer. The employee uploads the RC and the vehicle status screenshot together. The RC's number is read with low confidence, so no vehicle is created until a person confirms it (or the screenshot task simply runs first). The screenshot is then read, finds no vehicle with its number, and becomes `mismatch`. Nothing tells anyone: there is no notification, no entry in the work queue and no document needing review. When someone opens it, `_mismatch()` (`:565-571`) says the number "is not the number of this customer's vehicle", which is wrong here: the vehicle just did not exist yet. Re-uploading the same file is the only way out, and nobody is prompted to do it.
- **Fix:** surface `mismatch` to the uploader by counting it in `vehicle_readings_to_check` for the uploader, or by sending an `ocr_failed`-style notification. Also do one of these:
  - (a) Re-evaluate at GET or resolve time. If a vehicle with the *same read number* now exists for the customer or job, treat the reading as `needs_check`. This is not an override, because the number still has to match.
  - (b) Distinguish "no such vehicle yet" from "another vehicle" in the status or message.

  Ask the owner which one they want.

### S-2: fuzzy label matching plus "first occurrence wins" puts the wrong row's value under a date key, or drops the right one
- `backend/app/services/integration/vehicle_status_reader.py:149-167` (`match_label`, ratio 0.85) and `:391-403` (`label_values`: the first occurrence of a key wins, even when it was only a close match and its value does not clean).
- Rows that these apps commonly show match the wrong key. I checked each one:
  - `RC Valid UpTo` → `pucc_valid_until` (close match)
  - `National Permit Valid From` → `national_permit_valid_until` (close match)
  - `National Permit No` → `national_permit_valid_until` (close match)
- **Scenario:** the rows `Vehicle Number`, `RC Valid UpTo 11-Jan-2034`, `PUCC Valid UpTo 20-Aug-2026`, `National Permit No NP/KA/2022/0001`, `National Permit Valid UpTo 31-May-2027`. Read with `read_vehicle_status`, they give:
  - `pucc_valid_until = ("2034-01-11", 0.79)`: the registration validity is offered as the PUCC date, and the real PUCC row is ignored.
  - `national_permit_valid_until = NOT_FOUND`: the permit number row takes the key, its value is not a date, and the real date row is ignored.

  These are capped as uncertain, so they become check fields and are not applied on their own. But `read_value` shows the wrong date as the hint, and a pre-filled confirm records it. A PUCC "valid until 2034" means no PUCC reminder is ever sent. With "Valid From", a permit start date lands in "expired" and no reminder is sent.
- **Fix:** in `label_values`:
  - An exact label always beats an earlier close match for the same key.
  - Among the candidates for a key, prefer one whose value cleans for that key (a date for date keys).
  - Add negative spellings that are never fuzzy-matched to a date key (`rcvalidupto`, `registrationvalidupto`, `*validfrom`, `*permitno`, `*number`).
  - Or require a close match to keep the distinguishing head of the spelling (`puc`, `national`) and the `upto`/`till` tail.

  Add tests for the three rows above.

## Nits

- **N-1:** `vehicle_status_reader.py:354-372` (`_assign`) can pair a value with the wrong row on tightly spaced screenshots. A value is accepted anywhere within `label.y1 + 0.6×median height`. When a row's label *and* the row above's value are both missed by OCR, the value can go to the label above. I fuzzed 4000 synthetic screens with 15% of boxes dropped: row pitch 1.5× text height with ±10 px jitter gave 6 wrong confident dates, for example insurance → PUCC. With pitch ≥1.75× height or no jitter, there were none. Real phone screenshots usually have larger pitch, and a person still has to accept the value. Suggested fix: assign a value only when its middle is closer to this label's middle than to the expected middle of the next row, or reject it when it lies outside the label's own y-range.
- **N-2:** the starred owner name is still *returned*, just not *used*. The OCR result keeps `raw_text` (`ocr_handler.py:185`), and `GET /documents/{id}/ocr` returns it (`ocr_service.py:171`). The screenshot itself is visible to the same users, so the exposure is cosmetic. If the owner wants "never returned" taken literally, drop `raw_text` for the `vehicle_status_screenshot` role.
- **N-3:** `vehicle_intake.py:526,560`: the free-text keys (class, fuel, authority, emission norm, status) are always capped as uncertain, so they are always `check_fields`. A screenshot that agrees completely with the vehicle is therefore `needs_check` and adds to the queue, never `no_changes`. Suggest dropping a check field whose read value equals the vehicle's current value.
- **N-4:** `vehicle_intake.py:829-838,871-873`: listing a *check* field in `accept_fields` without a value in `values` is accepted and does nothing. Either reject it, or treat it as "take the read value". The second only makes sense if the owner is fine with accepting an uncertain read with one click.
- **N-5:** `document_service.py:430-438`: PNG/JPEG is enforced only on upload and new versions. An admin can give the `vehicle_status_screenshot` role to an existing type that already holds PDFs (`catalogue_service.py:321`). Those PDFs are then read by the screenshot reader. Consider refusing the role change when the type has non-image documents.
- **N-6:** `vehicle_intake.py:857-868`: when the number waited for a person, the typed number does not have to resemble what OCR read. Within a job this is bounded by the job's vehicle. On a customer-level screenshot (no job vehicle), any of the customer's vehicle numbers is accepted. Optionally require the typed number to be within a small edit distance of the read one.
- **N-7:** `vehicle_intake.py:862-868`: for a document the actor can write, the mismatch check (422) runs before the visibility check (403). This tells a user whether a typed number belongs to one of the customer's vehicles that they cannot see. It is a minor enumeration. Check visibility of the candidate vehicle first, or return the mismatch message for both cases.
- **N-8:** Migration `f4a5b6c7d8e9:178-196`: `ON CONFLICT (code) DO NOTHING` keeps an existing `VEHICLE_STATUS_SCREENSHOT` type as it is, even when it has no vehicle role. `ocr_handler.type_code` then returns its code and the screenshot reader runs, but no intake is ever made. This is an edge case, but a warning in the migration log or a role update would help. The suite also has no up/down round-trip test for this migration. I ran one by hand (below).
- **N-9 (other owners' files, report only):**
  - Owner-owned: `scripts/trial/trial.sh:74-76` (`VEHICLE_LOOKUP_PROVIDER=fake`), `scripts/trial/setup_trial.py:131,342` (lookup and CAPTCHA comments), `docs/deploy/README.md:122-124` (`VEHICLE_LOOKUP_PROVIDER`) and `infra/compose.prod.yaml:104` (VAHAN headless-browser comment) still mention the lookup.
  - Frontend (`VehicleLookupsPanel.tsx`, `CaptchaPrompt.tsx`, `challan_status` and `lookups_waiting_for_captcha` in types) still uses the removed routes and fields, and needs the frontend branch to land together with this one.

## Areas checked with no findings

- **Migration upgrade:**
  - Deletes in the right order: `lookup_captcha` notifications before the kind check is narrowed, the FK and index before the column, the column before the table, and lookup tasks before the type check is narrowed.
  - No other table references lookup tasks: `ocr_results` and `document_reads` reference OCR tasks only.
  - Index and constraint names match the earlier migrations (`9a0ef3bf74d8`, `d7e9f0a1b2c3`, `68de291c1692`).
  - `ck_vehicle_expiries_source` and `ck_vehicles_phone_source` keep `'lookup'`, and `ValueSource.LOOKUP` is kept, so old history rows still validate.
  - `ix_document_types_code` is unique, so `ON CONFLICT (code)` works.
- **Leftovers:** none in `backend/app`: worker registry and limits, scheduler/maintenance, `cleanup_service`, `export_service` (challan column removed), `queue_service`, `notification_service` task labels, settings and env. Audit actions are free text, so old `vehicle_lookup_*` audit rows stay readable. Existing `task_failed` notifications with a lookup `task_type` stay valid, because `task_type` is a free string.
- **Vehicle-number match:**
  - Uses `normalize()` on both sides.
  - An unsure read is a check field, so the person confirms it.
  - Resolve re-selects the vehicle `FOR UPDATE` by number and customer (and job vehicles), and compares it with `intake.vehicle_id`. A renumber committed meanwhile makes the row fail the re-checked WHERE, so it is refused (`test_a_renumbered_vehicle_no_longer_matches`).
- **Double click:** `lock_for_write` on the document, then the intake row `FOR UPDATE`, then a status gate. The second request gets 422 and nothing is applied twice.
- **Authorization:**
  - GET uses `get_accessible`.
  - Resolve uses `lock_for_write`, plus `ensure_can_review` unless the actor is the uploader, plus `_sees_vehicle`. Closed and cancelled jobs are refused.
  - A vehicle the viewer cannot see is never described (`vehicle: null`, `current: null`).
- **Audit:** `vehicle_intake` and `vehicle_intake_resolved` (fields only, no values), `vehicle_updated` for details, `vehicle_expiry_set` per date via `record_expiry`.
- **`national_permit`:** model, check constraints, schema enum, reminder label, export columns. Reminders are generic over `EXPIRY_TYPES` and are tested (`test_dates_are_offered_and_applied_only_when_accepted`).
- **Confidence caps:** free text is always `uncertain`. Dates and yes/no keep the engine's confidence only under an exact label. A close label is always uncertain.
- **Date parsing:** day-first, impossible dates dropped, the value must be only a date. `LTT`/`NA` give nothing.
- **PNG/JPEG:** checked on the sniffed `content_type` on upload, checklist replace and new version.
- **Tests (rule 10):**
  - The only deleted tests are for the removed feature: `test_vehicle_lookups.py`, lookup CAPTCHA cleanup, `lookup_captcha` notifications, and the matrix and record-access rows for removed routes.
  - Retargeted tests use other real task types.
  - The `test_catalogue_api` assertion was widened only to allow the type the migration seeds.
  - New tests use fake numbers and names and synthetic images (`tests/ocr_samples.py`).

## Checks actually run

In a scratch detached worktree at `7d09664` with the owner contract copied in (not committed):

`TEST_DATABASE_URL=postgresql+psycopg://csc_test:csc_test_only@localhost:5433/csc_crm_test bash scripts/check.sh backend`

| Check | Result |
|---|---|
| dependency lock | PASS |
| Ruff lint | PASS |
| Ruff format | PASS |
| pytest | PASS: 2051 passed, 1 warning (existing PIL decompression-bomb warning) |
| OpenAPI contract in sync | PASS |
| Overall | "All required checks passed." (exit 0) |

Manual migration round trip on the same test database:
1. Downgraded to `e2f3a4b5c6d8`.
2. Seeded a fake vehicle with `challan_status='pending'`, a `waiting_for_captcha` lookup, a `lookup_captcha` notification pointing at it, a queued `vehicle_expiry_lookup` task, and a `tax` expiry with source `lookup`.
3. Upgrade: passed. The notification was gone, the screenshot type was seeded (`needs_verification=false`, role set), and the `lookup`-sourced expiry was kept.
4. Added a `national_permit` expiry and new detail values, then downgraded: passed. The screenshot type was removed and `challan_status` came back as `unknown`.
5. Upgraded to head again: passed.
6. Removed the fake rows. The database was left at `f4a5b6c7d8e9`.

Parser probes: a synthetic fuzz (17,939 random layouts) and direct `match_label`/`read_vehicle_status` probes, the results quoted in S-2 and N-1.

The scratch worktree was removed afterwards.

## Resolution (13 Dec 2026)

Fixed in a976c14 on `feat/backend-vehicles-tab` (new migration a6b7c8d9e0f1; f4a5b6c7d8e9 not edited):

| Finding | Outcome |
|---|---|
| S-1 | Owner decision: the uploader gets a `vehicle_reading_mismatch` notification; mismatches are counted; the message separates "no vehicle with this number yet" from "a different vehicle"; a mismatch re-matches automatically once the right vehicle exists (resolve then returns 409 so the person sees the offer). Readings are listed at `GET /review-queue?vehicle_readings=true`, using the same conditions as the count. |
| S-2 | Exact labels beat fuzzy ones; date fields only take real dates; non-target labels (RC Valid UpTo, permit numbers, Valid From, etc.) never match. Tests with the reported rows. |
| N-2 | Owner name removed from the stored raw OCR text. |
| N-3 | Free text equal to the vehicle's value is not a change. |
| N-4 | 422 for a doubtful field accepted without a value. |
| N-5 | 422 when giving the screenshot role to a type with non-image files. |
| N-7 | Visibility checked before the number match. |
| N-8 | Migration handles an existing code without the role; up/down migration test with old lookup data. |
| N-9 | Owner files cleaned on `owner/vehicles-tab-contract` (337c784). |
| N-1, N-6 | Left as notes. |

Also fixed: an employee's work queue and review queue returned 500 when a job had two or more extra files with no checklist item (regression test added). Backend check: 2067 passed.
