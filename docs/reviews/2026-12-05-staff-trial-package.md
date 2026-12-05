# Review: staff trial on the developer Mac (Phase 6.8)

- Date: 2026-12-05
- Branch: `owner/trial-mac`, uncommitted new files: `scripts/trial/` (trial.sh, setup_trial.py, make_sample_documents.py), `docs/trial/` (README.md, staff-guide.md, feedback-checklist.md)
- Checked against: `docs/contracts/openapi.json`, `backend/app` (schemas, services, fake OCR and lookup providers, `core/whatsapp.py`), `infra/compose.prod.yaml`, `infra/Caddyfile`, `backend/Dockerfile`, `frontend/src`
- Reviewer: review agent

## Verdict

**Fix B1 before staff use the trial.** S1 to S5 should be fixed before the first session too. They are small, and S1 and B1 also need the running trial's data or settings corrected, because re-running `setup` alone does not repair them.

What is good:
- Every request body and query the setup script sends matches the contract and the backend validators. That covers categories, document types (codes, OCR keys, `vehicle_role` with `registration_number`), services (fixed services have fees), requirements, users, customers (`{"customer": ...}` response), vehicles, expiries, jobs and assignments.
- The safety guards work: https only, localhost only, remote means catalogue only, and the WhatsApp number must be an Indian mobile. The WhatsApp regex matches `core/whatsapp.py`.
- Secrets are generated and written mode 600 in a 700 folder outside the repository, and never printed. The admin password goes into the container through `-e NAME`, never on the command line.
- The fake OCR trailer format matches `FakeOcrProvider`. Upload checks keep the trailing bytes. Only the father's name (0.62) is below the 0.80 low-confidence threshold, and both sample chassis numbers have 17 characters.

The main problem: the staff accounts cannot see most of the sample vehicles.

## Findings

### B1 (blocker): the sample vehicles have no responsible employee, so staff cannot see most of them

`scripts/trial/setup_trial.py:298-303`

The script signs in as admin and posts vehicles without `assigned_to`. An admin's new vehicle gets `assigned_to = data.assigned_to if admin else actor.id` (`vehicle_service.py:282`), which is `NULL` here.

Employees see a vehicle only if:
- they are responsible for it, or
- they have an open job for its customer (`vehicle_repository.visible_to`, `:41-44`).

The only seeded job with a vehicle is Ravi Kamat's (employee 1). So:
- employee 1 sees 1 of 7 vehicles;
- employee 2 sees none.

What breaks for staff:
- **Reminders** (staff guide "Every day"; feedback task 13): the 0–7 day vehicles GA07T1001 and GA05T1005 are invisible to both employees. Employee 2's list is empty.
- **Look up details with CAPTCHA** (feedback task 14, README line 47): GA07CAP1007 returns 404 for both employees.
- **"open his vehicle"** (feedback task 2): employee 2 cannot open Ravi Kamat's vehicle.
- **Reveal** of chassis and engine numbers: allowed only to an admin or the responsible employee (`vehicle_service.py:102`). Even employee 1 is refused on GA03T1002, and the refusal is audited as `vehicle_identifiers_reveal_denied`.
- **No notifications**: no vehicle reminder notification is created, because there is no responsible user (`reminder_service.py:82`).
- **WhatsApp test vehicle** GA07T1001: only the admin can see it.

The owner signs in as admin and sees everything, so a smoke test by the owner will not show the problem.

Fix:
- Send `"assigned_to": employees[i % 2]["id"]` in the vehicle body. Admins may set it, and the employees already exist at this point.
- On a re-run, PATCH `assigned_to` for any sample vehicle where it is `null`. Without this, the running trial stays broken, because existing vehicles are skipped.
- Add one sentence to the staff guide: staff see only the vehicles they are responsible for, or whose customer has one of their open jobs.

### S1 (should-fix): the trial site is published on every network interface, not only on this Mac

`scripts/trial/trial.sh:55-56`, with `infra/compose.prod.yaml:123-125`

`HTTP_PORT=8080` and `HTTPS_PORT=8443` become `"8080:80"` and `"8443:443"`. Verified with `trial.sh status` and `lsof`: `0.0.0.0:8443->443/tcp`, `[::]:8443`, `0.0.0.0:8080`, and `com.docker` listening on `*:8443`.

Anyone on the same Wi-Fi (office, home or café) can reach the trial's sign-in page and API. They connect to `https://<mac-ip>:8443` with SNI `localhost`, for example `curl -k --resolve localhost:8443:<mac-ip>`. The admin account lives there. The README ("one person at a time, at this Mac", "kept apart") implies a local-only site.

Fix, with no change to the owner's compose file: write `HTTP_PORT=127.0.0.1:8080` and `HTTPS_PORT=127.0.0.1:8443` in `cmd_init`. Interpolation then gives `127.0.0.1:8443:443` and `127.0.0.1:8443:443/udp`.

The running trial's `trial.env` must be edited the same way, followed by `up`, because `init` refuses to overwrite it.

### S2 (should-fix): staff temporary passwords are lost on a partial failure or a missing `--logins-file`

`scripts/trial/setup_trial.py:244-267`

Both users are created first, and the file is written only afterwards. Two ways this loses passwords:
- **The second create fails** (network error, 409, lockout): the exception propagates, the first user exists, and its password was never written.
- **The script is run directly without `--logins-file`**, as the docstring allows: both users are created, then `SystemExit` is raised.

On any re-run, the users are "found" and skipped, so the passwords are never recorded. Recovery means Users → reset password, which the README does not mention.

Fix:
- Check `logins_file` before the loop, and stop before any request if it is missing.
- Open the file (0600, append) before the first POST, and write and flush each line right after its user is created.

### S3 (should-fix): re-running after a partial failure leaves gaps that are never filled

`scripts/trial/setup_trial.py:296-307` and `:313-325`

"Running it again adds only what is missing" does not hold in two places.

**Vehicles:** existence is decided by "any vehicle matches the search". If `POST /vehicles` succeeded but one `PUT .../expiries/{kind}` failed, the re-run skips the vehicle. Its validity dates, and so the reminder groups the README promises, are never set.

The check also has two weaknesses:
- It is a search, not an exact match.
- The list hides inactive vehicles (`is_active` defaults to true). A deactivated sample vehicle makes the re-run POST again, and the POST fails with a registration conflict.

**Jobs:** if the job was created but the assignment POST failed, the re-run sees the job and skips it. It stays unassigned, so no employee sees it (employees see only assigned jobs).

Fix:
- For an existing vehicle, GET it and PUT any expiry type that is missing (and set `assigned_to`, see B1).
- Match the registration exactly after normalising (uppercase, letters and digits).
- For an existing job, GET `/jobs/{id}/assignments` and assign if empty.

### S4 (should-fix / owner decision): `--allow-remote --catalogue-only` leaves sample data that cannot be removed

`docs/trial/README.md:11-14`, `scripts/trial/setup_trial.py:57-80`, `:205-239`

The README tells the owner to run the script on "the cloud server", the real one. Problems with that:
- **Nothing can be deleted.** The catalogue has no delete endpoints, only `is_active`. The 4 categories, 9 services with placeholder fees and 36 requirements stay in production for good, and their audit entries too.
- **The document types look real.** They use generic codes (`AADHAAR`, `PAN`, `RC`, `PHOTO`, `BILL`, ...) with real-looking names. No `description` is sent, so they carry no SAMPLE mark. This contradicts README line 39, "all marked SAMPLE or FAKE".
- **Silent reuse.** If the centre's real catalogue already uses one of those codes, the script reuses it and attaches TRIAL services to it.
- **The plan does not hold together.** Every staff-guide and feedback task needs the fake customers and vehicles, which the remote mode refuses to create. Staff would type fake customers into the real database anyway. The SAMPLE cards also need `OCR_PROVIDER=fake` on the production server, and the README does not mention it.

Fix (pick one, owner decision):
- (a) Run a cloud trial only on an instance whose database is wiped before go-live. Say so in the README, and then the full setup can run there.
- (b) Drop `--allow-remote`.

If the remote mode stays:
- Add `SAMPLE_NOTE` as the document types' `description`.
- Give them `TRIAL_` codes, or refuse to reuse existing types that are not TRIAL ones.

### S5 (should-fix): two feedback tasks cannot be done as written, and one README claim is wrong

`docs/trial/feedback-checklist.md:16,20`, `docs/trial/README.md:60-61`, `scripts/trial/make_sample_documents.py:56`

- **Task 10** ("Upload 07-rc-new-vehicle… for Anil Morajkar"): Anil has no job. An employee uploading to a customer without an open job of theirs gets 403 (`document_service.py:394-397`). It works only for the admin, or after the employee first creates a job for Anil. Fix: seed a job for Anil (e.g. TRIAL_RC_TRANSFER; vehicle not enforced), or say "create a job first".
- **"The review offers to add it"** (README, the script comment, and "add the new vehicle" in task 10): wrong. A confident RC reading for a new registration creates the vehicle automatically when OCR finishes, assigned to the uploader (`vehicle_intake.py:1-10`). The panel then says "The vehicle details were saved from this document." Fix the wording: "the vehicle is added by itself; check it on the customer".
- **Task 6** (upload `08-unreadable-photo.png`, an Aadhaar card): if done on the same Vinod Sawant job as tasks 4 and 5, the Aadhaar item already has a document. The upload is refused with 409, "This checklist item already has a document. Upload a new version of it instead." (`document_service.py:389-393`). Fix: say which job, or tell them to use "new version", or seed a second Aadhaar job.

### N1 (note): staff-guide wording differs from the UI

`docs/trial/staff-guide.md`

- **Line 15:** the buttons are **Create new customer** and **Use existing customer**, not "New customer" (`CustomerPicker.tsx:83,109`). The job title is prefilled with the service name.
- **Line 23:** for Aadhaar, PAN and RC, the reviewer must press **Reveal hidden values** before **Verify document** (`OcrReviewForm.tsx:127-129`). The guide only mentions Reveal under "Good to know".
- **Line 30:** the button is **Print receipt** (**Print another copy** after the first print).
- **Line 40:** **Look up details** is on a vehicle's own page, not a "Vehicles" menu item.
- **Line 47:** the masked form uses asterisks, `**** **** 9012` for OCR and `****1234` for chassis and engine, not `XXXX 1234`.
- **Line 48:** vehicle Reveal is **Reveal chassis and engine numbers**, and only for the responsible employee (see B1).

### N2 (note): sample dates drift, and test lookups replace them

- The expiry days are counted from the day `setup` ran. After a week of trial sessions, the "0–7 days" group is expired, and so on.
- `06-insurance-ravi-kamat.png` has a fixed `valid_until` of 10-12-2026, which does not match Ravi's seeded insurance (setup day + 12). It is in the past from 11 Dec.
- A **Look up details** on any sample vehicle records made-up insurance and PUCC dates with source "lookup" (`lookup_service.py:1-8`, `FakeLookupProvider._answer`). These replace the seeded dates and move the vehicle between groups.
- Suggestion: say this in the README; generate the card's date from today in `make_sample_documents.py`.

### N3 (note): `trial.sh` shares image tags and the network subnet with the other local stacks

`trial.sh` does not set `APP_VERSION`, so `up --build` re-tags `csc-crm-backend:current` and `csc-crm-web:current`. Those are the same tags as the package test (`csc-crm-localtest`).

The fixed `edge` subnet 172.30.10.0/24 also makes `up` fail with "Pool overlaps with other one on this address space" while that stack is running. The README's troubleshooting table only mentions the port case.

Suggestion: put `APP_VERSION=trial` in `trial.env` and add the subnet message to the table.

### N4 (note): `logs | grep <reference>` searches only the last 100 lines

`trial.sh:131`, README line 82

An error reference from earlier in a session is not found. Suggestion: add a `logs-all` command, or document `docker compose -p csc-crm-trial … logs api worker | grep <ref>`.

### N5 (note): re-run edge cases stop with a bare 409

These stop `setup` with "the site refused a step: HTTP 409/422":
- A fake customer whose phone was edited during the trial is not found by `find_customer`. The POST then hits the duplicate-name check.
- A deactivated `employee1@example.com` is "found" (the users list includes inactive users), and the assignment to it fails.

These cases are rare. Catch 409 on customer create and say which sample customer conflicts.

## What I verified

- `bash -n scripts/trial/trial.sh` passed. `python3 -m py_compile` passed for both scripts; the `__pycache__` it created was removed. `/usr/bin/env bash` is 3.2.57: `"$@"` under `set -u`, `read -rs -p` and `${#var}` are all fine there.
- Guard checks, each exiting 2 before any network call:
  - `http://localhost`
  - `https://crm.example.in`
  - remote with `--allow-remote` but without `--catalogue-only`
  - `https://localhost.example.in`
  - WhatsApp numbers `0000000000`, `5123456789` and `09876543210`
- A tunnel such as `ssh -L 8443:real-server:443` would fail TLS hostname verification (`localhost` against the real certificate), so the localhost guard cannot be bypassed that way without disabling verification.
- `trial.sh status` (read-only): all 5 services are up, and the ports are published on 0.0.0.0 and [::] (S1). In `~/csc-crm-trial`, the folder is 700, and `trial.env`, `staff-logins.txt` and the CA file are 600. I did not read their contents.
- `trial.env` against the compose file and the backend:
  - All required variables are present. `DOCUMENT_STORAGE_DIR` comes from `backend/Dockerfile`.
  - The key is 32 bytes in URL-safe base64, which `storage._load_key` accepts with `altchars=b"-_"`.
  - The generated passwords are letters and digits, so they are safe inside `DATABASE_URL` and `REDIS_URL`.
  - The production start-up checks pass: `COOKIE_SECURE=true`, empty `CORS_ORIGINS`, `DATABASE_URL`, storage.
  - The Caddy CA path `/data/caddy/pki/authorities/local/root.crt` matches the `caddy_data:/data` volume.
- The setup script's requests against the contract and the backend:
  - Request fields match `CategoryCreate`, `DocumentTypeCreate` (OCR key pattern; RC has `registration_number`), `ServiceCreate` (fixed services have fees), `RequirementCreate`, `UserCreate` (temporary password 18 characters, minimum 10), `CustomerCreate` (`example.com` emails accepted by email-validator 2.3.0), `VehicleCreate` (registrations, categories, chassis and engine numbers within 6 to 25 characters, `contact_phone`), `ExpirySet`, `JobCreate` and `AssignmentCreate`.
  - All list filters the script uses exist (`openapi.json`), and the catalogue lists include inactive items by default.
  - The phone search for `0000000101` compares the last 10 digits, and the duplicate rule (same name, or same last 10 digits) does not fire between the sample customers.
- Reminder groups on the setup day: 0–7 (3, 6), 8–15 (12, 10), 16–30 (25, 20, 28), expired (-5). Reminders are created at once when an expiry is set (`vehicle_service.py:472`).
- `GA07CAP1007` triggers the fake CAPTCHA (answer `ABCD`). No sample registration contains `TMP` or ends in `0000`.
- Fixed fees are added automatically on job creation (`fee_service.add_default_service_fee`).
- A job's creator is assigned when it is an employee. Employees see only jobs assigned to them.
- Submitting a job needs every required document verified (admin override with a reason).
- Statuses go pending → in_progress → submitted → completed, matching **Start work**, **Mark as submitted** and **Mark as completed**.
- Overpayment is refused, and non-cash payments need a reference.
- Cancelling is admin-only.
- These labels exist in the UI: **Verify document**, **Reject...**, **Add fee**, **Record payment**, **Create job**, **Mark done**, **Look up details**, **Unlock sign-in**.
- Ctrl/⌘+K opens search over customers, jobs and vehicles (`AppShell.tsx:51`, `CommandPalette.tsx:47-57`).
- WhatsApp links are built only for 10-digit numbers starting 6–9 (with or without 91). Numbers starting with 0 get none, and the UI shows "No link: no valid Indian mobile number…". Opening a link sends nothing.
- Not done, as instructed: no sign-in to, writes to, reset or stop of the running trial, and no backend tests.

---

## Resolution (owner/trial-mac, commits 6a4ab1d and 9645ef3)

| Finding | Outcome |
|---|---|
| B1 vehicles invisible to staff | Fixed: vehicles get `assigned_to`, alternating between the two employees; re-runs PATCH an unassigned vehicle. Running trial repaired, then reset and rebuilt. |
| S1 site reachable on the LAN | Fixed: `HTTP_PORT=127.0.0.1:8080`, `HTTPS_PORT=127.0.0.1:8443` written by `init`; `docker ps` shows `127.0.0.1:8443->443`. |
| S2 staff passwords could be lost | Fixed: `--logins-file` checked before any call; each password appended (0600) right after its account is created. |
| S3 re-runs after partial failure | Fixed: exact registration match (active and deactivated), missing dates filled without overwriting, unassigned jobs assigned. |
| S4 remote mode | Fixed by removing `--allow-remote`: the script refuses any site that is not this computer. Document types carry the SAMPLE description. How to run a cloud trial is decided when the client is available. |
| S5 feedback tasks / README claim | Fixed: a job for Anil (RC transfer), Leena's job is PAN correction (tasks 6 and 8), "vehicle added by itself" wording, a "Who" column per task. |
| N1 staff-guide wording | Fixed (button names, Reveal hidden values, `****`, Look up details on the vehicle page, visibility rule). |
| N2 date drift | Documented (dates count from the setup day; reset + setup for fresh dates); the insurance card's date is generated relative to today. |
| N3 shared image tags | Fixed: `APP_VERSION=trial`. The fixed subnet is shared with the package test; documented. |
| N4 grep only last 100 lines | Fixed: `trial.sh find <reference>` searches all API and worker logs. |
| N5 bare 409 on re-run | Fixed: exact matching plus a "fix the cause and run again" hint. |

Tests: `scripts/trial/test_trial.py`, 22 standard-library tests (`python3 -m unittest discover -s scripts/trial -p 'test_*.py'`), no network or Docker (a stand-in `docker` records calls, so a broken `reset` guard can never touch the live trial). Mutation checks: 17 protections broken one at a time in a scratch copy; every one made a test fail.
