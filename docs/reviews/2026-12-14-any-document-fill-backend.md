# Review: fill customer and vehicle forms from any document (backend)

- Branch reviewed: `feat/backend-any-document-fill` @ `cdd98d7` (diff `origin/main...feat/backend-any-document-fill`, 20 files)
- Contract: `owner/any-document-contract` @ `2aa29f6` (`docs/contracts/openapi.json`), copied into a scratch worktree for the check and not committed
- Reviewer: review agent, 2026-12-14

Owner-approved, so not reported as defects:
- Customer forms can be filled from any document. The type is auto-detected, and Aadhaar/PAN are recommended. The form gets name, mobile, address, email, gender and DOB.
- Vehicle forms can be filled from an RC, insurance, PUC, permit, fitness certificate, tax receipt or status screenshot before the vehicle exists.
- Phone is typed by staff.
- Nothing is masked.
- There is no voter ID or passport reader yet (those are read as "other").
- A seeded "Other document" catalogue type.

All file:line references are to `cdd98d7`.

## Verdict

**Changes requested: two blockers (B-1, B-2).** Most S items are field-mapping and classifier misfires. I reproduced each one with the branch's own readers (`document_kind.classify` / `read_form` on `lines_from_text`). The two blockers were confirmed end to end through the API with throw-away probe tests in the scratch worktree; they were not committed.

What is sound:
- Access: another user's read gives 404 and is audited. Expired gives 404, used gives 409, and a customer read used for a vehicle (or the reverse) gives 422.
- The row lock with `populate_existing` makes a concurrent duplicate `POST /vehicles` return the first vehicle.
- The legacy `aadhaar`/`pan` reads take the unchanged `LEGACY` branches.
- Unused reads of every new type are removed by `delete_expired`.
- Everything is audited: the attach, the resolved reading and the expiries.
- A correctly classified screenshot never keeps the starred owner name.
- The vehicle form never reads a phone number.
- The `test_catalogue_api.py` change only adds the seeded `OTHER_DOCUMENT` to the allowed lists (rule 10 respected).

## Blockers

### B-1: a document of a different vehicle is filed, resolved and used as the "document" source for this vehicle's expiries
- `backend/app/services/vehicle_service.py:260-277`, `:326`: `create_vehicle` locks the read, but nothing compares the read's registration number with `data.registration_number`.
- `backend/app/services/vehicle_service.py:331-360`: `_record_create_expiries` marks a date `source='document'`, with `source_document_id`, whenever it equals the date read. It does not check whose number the document carries.
- `backend/app/services/vehicle_intake.py:1179-1210`: `record_from_form` records the reading as `resolved` and linked to the new vehicle, again without checking the number.
- **Scenario (reproduced):**
  1. The employee reads a status screenshot of KA01AB1234.
  2. They change the number in the form to KA05ZZ9999, either by mistake or because the customer has two vehicles, and keep the insurance date.
  3. `POST /vehicles` returns 201. KA05ZZ9999 gets `insurance` with `source='document'` pointing at KA01AB1234's screenshot. The `vehicle_status_screenshot` reading is `resolved` against KA05ZZ9999, so it never reaches the readings queue.
  4. That violates "source document only when truly from that document". The reminder history then cites the wrong document as evidence.
- **Fix:** compare `normalize(read registration)` with `key` when the read has a number. If they differ:
  - record every expiry as `manual` with no document;
  - do not create a `resolved` reading. Create a normal `process()` reading instead, so it becomes `mismatch`/`needs_check` against its own number;
  - add `registration_differs: true` to the `vehicle_created` audit.

  Do not hard-refuse: staff must be able to correct an OCR misread of the number. Ask the owner whether a different number should instead be a 422 unless the client sends an explicit "number corrected" flag. Add a test for this.

### B-2: a status screenshot not classified as a screenshot keeps the starred owner name in stored raw text, and its masked chassis/engine numbers are offered as values
- `backend/app/services/integration/document_kind.py:162-175`: a page is a screenshot only when at least 3 "Valid UpTo" rows are read.
- `backend/app/workers/document_read_handler.py:87-96`: redaction runs only when the detected kind is `vehicle_status_screenshot`.
- **Scenario (reproduced):**
  1. A cropped or two-wheeler screenshot shows Regn No, `Owner Name: V****L C*****N`, `Chassis No: MA3FJEB1S00XXXXX`, `Engine No: K12MNXXXXX`, Regn Date, Insurance and PUCC Valid UpTo.
  2. The classifier says `rc` (RC 4 vs screenshot 0). The sealed extraction's `raw_text` contains the starred name.
  3. On attach, that raw text is copied into the RC-type document's `OcrResult`, and the read stays stored for up to 24 hours before that.
  4. `GET /document-reads/{id}` returns `chassis_number = MA3FJEB1S00XXXXX` and `engine_number = K12MNXXXXX` (0.79), which staff can save onto the vehicle.
  5. The same applies to a screenshot uploaded to the customer form (`auto` → other): its raw text is stored unredacted under "Other document".
- **Fix:**
  - Run `redact_raw_text` on every form read (vehicle and person). It only removes starred values and the owner-name value.
  - Count a starred `Owner Name` value as strong screenshot evidence (for example +6), so a cropped screenshot is still classified as a screenshot.
  - Treat identifiers containing `*` or a run of 3 or more `X` as not found in `identifier_after`/`_vehicle_common`.
  - Add a test with a 2-expiry screenshot.

## Should fix

### S-1: a landline with a 4-digit STD code is read as a mobile number at full confidence
- `backend/app/services/integration/ocr_fields.py:928-939`: `_mobile_in` strips a leading `0` and requires the first group to be at least 3 digits.
- `backend/app/services/integration/ocr_fields.py:966-967`: a single labelled number keeps the engine's confidence.
- **Scenario (reproduced):** `Phone: 0821-2345678` and `Tel: 0821 2345678` are read as `mobile = 8212345678` at 0.95, so the value is not flagged. Many STD codes start `0[6-9]`, such as 0821 Mysuru, 0836 Hubballi and 0612 Patna.
- A related case: `Contact: 9845012345` printed by the centre or issuer on a receipt or bill is the only labelled number, so it is returned at 0.95 as the customer's mobile.
- **Fix:**
  - Reject a match whose leading `0` is followed by a group of 2–4 digits and then a separator. A real mobile written with a leading 0 is `0 98450 12345` or `09845012345`, never `0xxx-xxxxxxx`.
  - Only labels that name the person's mobile (`Mobile`, `Mob`, `Cell`, `Mobile No`) keep the confidence. `Phone`/`Tel`/`Contact` should be `uncertain`.
  - Add `customer care|office|centre|CSC|branch` to `_NOT_MOBILE`.

### S-2: the generic address swallows the following labelled lines
- `backend/app/services/integration/ocr_fields.py:221-256`: `multi_line_after` stops at a PIN, a stop word, a digits line or a line *ending* in `:`. A line such as `Mobile No: 9876543210` ends in digits, so reading continues.
- **Scenario (reproduced):**
  - `Address: 12 MG Road / Bengaluru / Mobile No: 9876543210 / Consumer No 12345 / Bill Date 01/12/2026` gives the address `12 MG Road Bengaluru Mobile No: 9876543210 Consumer No 12345 Bill Date 01/12/2026`.
  - `Tariff: LT2a / Sanctioned Load: 2 kW` are likewise taken into the address.
- **Fix:** in `person_field("address")`, stop at any line that starts with a known label: the mobile/e-mail/gender/DOB labels and `No|Number|Date|ID|Tariff|Load|Amount|Due` followed by `:`. Alternatively, stop at any `<words>:` prefix. Add the bill case as a test.

### S-3: the name reader can take the centre's own name
- `backend/app/services/integration/ocr_fields.py:484-491` with `after_label` (`:129-151`): a `Name` label whose rest is not a name falls through to the next 2 lines.
- **Scenario (reproduced):** `Name & Address of the CSC:` followed by `Sri Sai Digital Services` gives `name = Sri Sai Digital Services`. The same happens with `Name of Branch:`/`Name of Bank:` followed by the branch or bank line.
- **Fix:** if the label is followed by `of` or `&` (the label names something else), skip that label. Look ahead only when the label's rest is empty. Add `csc|centre|center|branch|bank|office|services|enterprises` to the skip and stop words for the generic reader.

### S-4: an issue date can become the date of birth, unflagged
- `backend/app/services/integration/ocr_fields.py:187-209`: `date_after` takes a date from the next 2 lines, even when that line is another label.
- **Scenario (reproduced):** `DOB:` / `Date of Issue: 12/03/2020` / `01/01/1990` gives `date_of_birth = 2020-03-12` at 0.95 (`formatted`, so not flagged).
- **Fix:** in `person_field("date_of_birth")`, skip a next line that carries its own date label (`issue|expiry|valid|from|to|date of`). Make a lookahead hit `uncertain`.

### S-5: classifier misfires change the catalogue type, the checking requirement and the form
- `backend/app/services/integration/document_kind.py:192-193`: any Verhoeff-valid 12-digit number scores +3. That alone reaches `THRESHOLD = 3` (`:81`), and about 1 in 10 random 12-digit numbers passes Verhoeff.
  - **Scenario (reproduced):** a passbook (`Account No 345678901238`) or an electricity bill (`Account ID …`, `RR No: …`) is classified `AADHAAR`.
  - The file is then stored as the Aadhaar type, which needs checking. The Aadhaar reader puts the account number into that document's `aadhaar_number`.
- `backend/app/services/integration/document_kind.py:99-100`: `income tax department` / `permanent account number` score 3 each, and the PAN format adds +2.
  - **Scenario (reproduced):** an ITR-V acknowledgement, a Form 16 or a salary slip is classified `PAN`.
  - `_PERSON_SKIP` (`:224`) then drops the address and gender that the document does print. The read returns no address, and the file is stored as a PAN card needing checking.
- **Fix:**
  - Verhoeff bonus: make it +2. Skip lines with `account|a/c|consumer|RR|K No|customer id|CIF`, and give the bonus only for the 4-4-4 spaced form or with an Aadhaar keyword.
  - PAN: require the PAN-format number and a card cue (no `acknowledgement|ITR|Form 16|salary|assessment year`).
  - Apply `_PERSON_SKIP` only when the score is high (for example 6 or more). Otherwise let the generic reader try address and gender.
  - Add these negative cases to `test_person_documents_are_recognised`.

### S-6: "always read" plus code aliases turns non-vehicle documents into vehicle readings and adds queue noise
- `backend/app/workers/ocr_handler.py:78` with `vehicle_intake.kind_for_type`: every type whose *code* canonicalises to `INSURANCE_POLICY`/`PUC`/`PERMIT`/`FITNESS`/`TAX` is now always OCR'd, including no-check types, and gets a vehicle reading.
- `backend/app/services/integration/ocr_fields.py:1196` (`POLICY`), `:1212` (`FC`) and `:1214` (`TAX`, `TAX_RECEIPT`): these aliases are generic. At a CSC, `INSURANCE`/`POLICY` is often a health or life policy, and `TAX`/`TAX_RECEIPT` a property-tax receipt.
- **Scenario:**
  1. A property-tax receipt is uploaded under a `TAX_RECEIPT` type that has OCR fields.
  2. It now goes `processing`, so job readiness shows "processing" meanwhile, even for a no-check type.
  3. It is read with `read_tax`. No registration is found, so `_process_screenshot` makes a `needs_check` reading that offers the page's latest date as `tax_valid_until`.
  4. The reading counts in "vehicle readings to check" until someone dismisses it. Every health-insurance upload does the same.
- Vehicle documents uploaded before their vehicle now each raise a "Document matches no vehicle" notification.
- **Fix:**
  - Drive "always read" and the vehicle reading from an explicit owner-set property (extend `vehicle_role` to `insurance|puc|permit|fitness|tax_receipt`), not from code aliases.
  - At minimum, drop `POLICY`, `TAX`, `TAX_RECEIPT` and `FC` from the vehicle kinds.
  - Never create a reading when no registration number was read for these five kinds.

  Owner decision: which catalogue types count as vehicle documents.

### S-7: insurance validity can be the previous policy's expiry, now recorded as `source='document'`
- `backend/app/services/integration/ocr_fields.py:468-482` (`_VALID` includes `Expiry`) with `read_insurance` `:765`: the first line carrying a validity label wins. This reader existed before, but it now feeds `insurance_valid_until` and B-1's document-sourced expiries.
- **Scenario (reproduced):** `Period of Insurance From 02/01/2026 To 01/01/2027` / `Previous Policy Expiry 01/01/2026` gives `insurance_valid_until = 2026-01-01` at 0.95 (`formatted`, not flagged). Staff keep it, and it is recorded as read from the document.
- **Fix:**
  - Skip lines with `previous|prev|old|last|expired` for the validity.
  - Prefer `Period of (insurance|cover) … to <date>` (latest date on that line).
  - Make a fallback through the generic `Expiry` label `uncertain`.

## Nits

- **N-1** `backend/app/services/document_read_service.py:481-500`: an idempotent replay matches on the registration only. A replay with a different `customer_id` or `expiries` returns the first vehicle with 201 and silently ignores the differences. Document this, or compare `customer_id` too.
- **N-2** `backend/tests/test_any_document_fill.py:988`: idempotency is tested only sequentially. The locking is right, but add a two-session concurrent test like the customer one, to pin `populate_existing` and the replay path.
- **N-3** `backend/app/services/integration/ocr_fields.py:925`: the issuer e-mail filter covers only `gov.in|nic.in|uidai`. Bank, utility and centre addresses are offered as the customer's (flagged at 0.79). Consider skipping addresses on lines with `customer care|help|support|noreply`.
- **N-4** `backend/migrations/versions/b8c9d0e1f2a3_fill_forms_from_any_document.py`:
  - The downgrade deletes the new-type reads but leaves their encrypted files in storage (documented). Add a one-line runbook note in the PR.
  - `ON CONFLICT (code) DO NOTHING` keeps an existing *inactive* `OTHER_DOCUMENT`. Every `auto`/`vehicle` read then 422s (`other_type`), and the message says to set one up. Acceptable; mention it in the PR.
- **N-5** `backend/app/api/v1/routes/vehicles.py:82-88`: "422 when it is not a vehicle document's read". A `vehicle` read that recognised nothing (detected `other`) is accepted and filed as "Other document" with no reading link. Either refuse it or reword the docstring.
- **N-6** `backend/app/services/document_read_service.py:249-270`: `_form_specs` asks every form read for the candidate types' sensitive fields (`aadhaar_number`, `licence_number`). These are kept sealed for 24 hours even when the document turns out to be "other". They are dropped on attach (`_result_parts`), which is fine; note it in the module docstring.

## Checks run

- Scratch detached worktree at `cdd98d7` with the `owner/any-document-contract` `openapi.json` copied in (not committed). Run as `TEST_DATABASE_URL=postgresql+psycopg://csc_test:csc_test_only@localhost:5433/csc_crm_test bash scripts/check.sh backend`:
  - dependency lock: PASS
  - Ruff lint: PASS
  - Ruff format: PASS
  - pytest: PASS, 2166 passed, 1 warning (221.87 s)
  - OpenAPI contract in sync: PASS
  - Overall: "All required checks passed." (exit 0)
- Reader probes (branch code, not committed): the landline, address, CSC-name, DOB, passbook, bill, ITR-V, salary-slip, cropped-screenshot and previous-policy cases quoted above gave exactly the outputs shown.
- API probes (temporary test file in the scratch worktree, deleted, not part of the 2166):
  - B-1: 201, `insurance` recorded `source='document'`, and the screenshot reading `resolved` for a vehicle with another number.
  - B-2: detected `rc`, starred name present in the stored raw text, and masked chassis and engine numbers returned.
- The scratch worktree was removed afterwards.

## Resolution (19 Dec 2026)

Fixed in 18f582a and b484bfc on `feat/backend-any-document-fill` (new migration c9d0e1f2a3b4):

| Finding | Outcome |
|---|---|
| B-1 | Owner decision: a differing number is not refused; dates are recorded as `manual`, the reading is left to normal matching, `vehicle_read_number_differs` is audited, and `VehicleRead.document_registration_number` lets the UI warn (contract c01251f). |
| B-2 | Starred values and masked chassis/engine numbers are never stored or returned from any read; screenshots are recognised from 2 "Valid UpTo" rows or a starred owner row. |
| S-1 – S-5, S-7 | Landlines, centre contacts, address stop labels, issuer names, DOB from its own label only, Aadhaar needs a cue, PAN never chosen for ITR/Form 16, previous-policy dates ignored. |
| S-6 | Owner decision: only catalogue types with a vehicle role are vehicle documents (new roles insurance, puc, permit, fitness, tax_receipt); code-name matching removed. |
| N-4, N-5 | Inactive or deleted "Other document" no longer breaks auto reads; docstring fixed. |
| N-1, N-2, N-3, N-6 | Left as notes. |

Also: the 409 for a used read says "for a vehicle" or "for a customer". Backend check: 2235 passed.
