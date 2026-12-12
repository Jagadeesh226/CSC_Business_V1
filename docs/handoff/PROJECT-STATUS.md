# CSC Business CRM: project status and handoff

**As of 2 December 2026, `main` at `a32d4a3` (PR #118).** Everything below is
merged; there are no open pull requests and no unfinished branches.

Start here when continuing the work (any account, any computer):
1. Read `AGENTS.md`, then the `AGENTS.md` of the folder you work in.
2. Read this file.
3. Run the checks (section 3) to confirm a green start.

---

## 1. Where things stand

| Phase | What | Status |
|---|---|---|
| 1 | Sign-in, users and roles, jobs, assignment, status rules, fees, permissions | Done (PRs #1–#17) |
| 2 | Customers, services, documents, checklists, background worker, OCR review, work queues | Done (#18–#34) |
| 3 | Payments, receipts (PDF), receipt search, collections report | Done (#35–#45) |
| 4 | Vehicles, validity dates, reminders, WhatsApp links, Excel export, lookup with CAPTCHA (test provider) | Done (#46–#62) |
| 5 | Health monitoring, notifications, background exports, daily clean-up | Done (#63–#75) |
| 6.0–6.6 | The staff web app: dashboard, customers, jobs, documents/OCR, payments/receipts, vehicles, notifications, exports, admin screens | Done (#76–#99) |
| 6.7 | Hardening: sign-in lockout, security headers, logs, permission review, browser test, cloud package, backups | Done (#100–#118) |
| **6.8** | **Staff trial** | **Next: waiting for a decision (section 4.1)** |

Numbers on `main`: 1,465 backend tests, 424 frontend tests, 1 browser
end-to-end test, 100 API routes, 27 database migrations, 41 review reports
in `docs/reviews/`. GitHub CI runs backend, frontend, browser test, image
builds and the ownership check on every pull request; all green on `main`.

---

## 2. The project

Internal CRM for a Common Service Centre: customers, jobs, documents with
OCR, receipts and payments, vehicles and their validity dates, reminders,
reports. Requirements: `docs/CSC_CRM_Development_Documentation_v1.0.docx`.

| Part | Technology | Folder |
|---|---|---|
| Backend API + worker | Python 3.11, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 17, Redis, uv | `backend/` |
| Staff web app | React 19, Vite, TypeScript, TanStack Query, Vitest, Playwright | `frontend/` |
| API contract (owner-approved) | OpenAPI | `docs/contracts/openapi.json`, `permissions.md`, `decisions.md` |
| Server package | Docker Compose, Caddy (HTTPS) | `infra/`, `docs/deploy/` |
| Backups | restic to S3-compatible storage | `infra/backup/`, `docs/deploy/backups.md` |

Repository: `github.com/Jagadeesh226/CSC_Business_V1`, default branch `main`.

### Who may change what (from `AGENTS.md`)
- `backend/**` backend agent; `frontend/**` frontend agent; `docs/reviews/**` review agent.
- **Owner only:** `docs/contracts/**`, every `AGENTS.md`, `README.md`,
  `compose.yaml`, `.gitignore`, `scripts/**`, `.github/**`, `infra/**`,
  `docs/SETUP-AI-WORKFLOW.md`. The owner has allowed Claude to prepare these on
  `owner/*` branches as pull requests for the owner to approve.
- `.env*` files: nobody reads, prints, copies or edits them.
- Branches: `feat/backend-*`, `feat/frontend-*`, `feat/integration-*`,
  `feat/review-*`, `owner/*`. Integer ids only (no UUIDs). Fake data only.

### How each step was done (keep doing this)
1. Plan the step and get the owner's approval for any new rule.
2. Build: backend (Opus), frontend (Sonnet).
3. Independent review (Opus), written to `docs/reviews/`. Fix every
   blocker and should-fix item with tests.
4. Mutation checks: break each protection on purpose and confirm a test fails.
5. Real-browser check against the real backend with fake data.
6. Pull requests: backend, contract (owner branch), frontend, review report.
   Merge the contract PR **first**, then merge `main` into the frontend branch
   (otherwise the ownership check fails). Then merge on the owner's "Merge them".

---

## 3. Running and checking it locally

Prerequisites on the Mac: Docker Desktop, `uv`, Node 22, `gh`.

```bash
cd /Users/jagadeesh/Desktop/csc-business-crm
git pull
docker compose up -d                      # local Postgres (port 5433) and Redis
cd backend && uv run alembic upgrade head # bring the local database up to date
```

Run the app for development (three terminals):

```bash
cd backend && uv run uvicorn app.main:app --reload --port 8000
cd backend && OCR_PROVIDER=local uv run python -m app.workers.worker
cd frontend && npm install && npm run dev        # http://localhost:5173
```

(Local backend settings come from `backend/.env`, which only the owner edits;
for plain-HTTP development it needs `COOKIE_SECURE=false`, and
`OCR_PROVIDER` must be set for both the API and the worker: `local` reads
documents on this computer, `fake` is for tests only.)

Checks (all must pass before any pull request):

```bash
TEST_DATABASE_URL=postgresql+psycopg://csc_test:csc_test_only@localhost:5433/csc_crm_test bash scripts/check.sh all
bash scripts/check.sh e2e      # the real-browser test (needs: cd frontend && npx playwright install chromium)
```

Test databases on the local Postgres (port 5433, user `csc_test`):
- `csc_crm_test`: backend tests. Must be empty between runs.
- `csc_crm_e2e`: the browser test only (Redis db 14). On a new computer,
  create it once from the project root:
  `docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE csc_crm_e2e OWNER csc_test;"'`

---

## 4. What is left

### 4.1 Needed before real customers use it

| # | Item | Status / what is needed | Who |
|---|---|---|---|
| 1 | **6.8 Staff trial**: staff use the app for real counter work with **fake customers**; collect feedback; fix | **Decision pending**: where the app runs during the trial. The client has 3 staff computers. Options: **A** one counter PC hosts it temporarily (free; needs Docker on that PC; tell us its operating system); **B** buy the cloud server early and run the trial on it (about ₹2,000–2,500 for a month; recommended: it rehearses the real install, and the same server goes live afterwards); **C** on the developer Mac (one person at a time). In production **no counter PC stays on**: the app runs on the cloud server and staff only need a browser. | Owner decides; Claude prepares trial data (sample services, fees, document types), a one-page staff guide and a feedback checklist |
| 2 | **OCR accuracy on real documents** | Done 8 Dec 2026: a local OCR engine (`OCR_PROVIDER=local`: PaddleOCR models via RapidOCR on the CPU, Aadhaar QR read first) runs on our own machine, with no provider. The first document after a worker start waits about 10 s while the engine loads. Left: the owner runs `cd backend && uv run python -m app.cli ocr-accuracy <folder> --type AADHAAR --expected expected.csv` on their own real documents (it prints only rates) and reports the numbers. | Owner runs the accuracy check |
| 3 | **Buy server + domain, install** | Suggested: AWS Lightsail Mumbai (2 vCPU, 4 GB), S3 Hyderabad for backups, a `.in` domain, app at `crm.<domain>`. Guide: `docs/deploy/README.md`. Owner plans to buy only when the app is ready. | Owner buys; Claude guides |
| 4 | **Backups on the server + one test restore** | Guide: `docs/deploy/backups.md` (S3 bucket, healthchecks.io alert, timer, the drill on a spare server). | Owner, with the guide |
| 5 | **Keep two keys offline** | `DOCUMENT_ENCRYPTION_KEY` (in `production.env`) and `RESTIC_PASSWORD` (in `backup.env`): password manager + paper. Without them documents and backups can never be read. | Owner |
| 6 | **Checks possible only on the real server** | Real Let's Encrypt certificate; the PDF preview and receipt "open in a new tab" under the site's content policy; real client addresses (no IPv6/AAAA record). | Claude, right after install |
| 7 | **Privacy notice at the counter (DPDP Act)** | Tell customers their documents are stored and why. | Owner (Claude can draft) |

### 4.2 Waiting on the owner before it can be built

| Item | State |
|---|---|
| **Parivahan/VAHAN connection** (validity dates, challans) | Screens, CAPTCHA flow (employee types it), rules for applying dates are built and tested with a **fake provider** (`VEHICLE_LOOKUP_PROVIDER=fake`). Portal pages are mapped (appendix B). Needs: the owner's confirmation after their meeting, and one real lookup to see the result pages. The server package already leaves room for a headless browser in the worker. |
| **Mobile-number lookup from VAHAN** | Same, plus how customer consent is handled under the DPDP Act (the owner's consent is not the customer's). The mobile-update page also needs registration and validity dates, which RC OCR does not read yet. |
| **Import of existing Excel data** (customers, vehicles) | Needs the real sheet's column layout (a copy with data removed is enough). |

### 4.3 Small owner decisions (safe defaults in place today)

1. Document lists show the uploaded file name: show a masked name such as "Aadhaar card · 29-11-2026" instead? (recommended: yes)
2. Editing a customer into a duplicate of another is not checked (only creating is).
3. "Recent jobs" only reorder on create or status change.
4. Should opening the audit log itself be audited?
5. Cancelled jobs that hold money appear in no work queue; report views are not audited.
6. Retention: ended sign-in sessions 30 days, daily-run records 180 days: confirm.
7. Read notifications stay listed after someone loses access; CAPTCHA rounds 2+ are not announced.
8. Being taken off a job does not withdraw an export already made (it expires within a day).
9. Backups: a second copy outside AWS (or S3 Object Lock); an alert when a backup shrinks sharply.

### 4.4 Later improvements (not needed for launch)
- Admin merge of duplicate customers.
- Screen gaps found while building: jobs export filters by customer/service/assignee; moving a
  vehicle to another customer; clearing a chassis/engine number; showing CAPTCHA attempts left
  (backend does not expose the count); notifications that link straight to a vehicle or export
  (backend does not send those ids); a list of valid audit actions for the audit filter;
  showing how many open jobs a user has before deactivating.
- Receipts in Indian scripts need a font (`RECEIPT_FONT_PATH`); text shaping is deferred.
- Virus scanning of uploads.

---

## 5. Decisions already made (do not reopen without the owner)

**People and jobs**
- Roles: only `admin` and `employee`. Employees see and edit only jobs they are assigned to
  (others are "not found"); closed jobs are read-only for employees; only admins cancel (with a
  reason), assign, edit/delete fees, void payments, archive documents, manage users and services.
- Any employee may open a job for any customer and then sees that customer's vehicles and
  documents (decision M4).
- Status moves: pending → in_progress → waiting_for_documents/submitted → completed; a job cannot
  be submitted until every required document is verified (admin may override with a reason).
- Employees may add fees until a payment is received. Fixed-fee services add their fee automatically.
- New customers: duplicates are checked **before** creating (409 with possible matches;
  `allow_duplicate` to create anyway).

**Documents**
- Files stored encrypted (AES-GCM, `DOCUMENT_ENCRYPTION_KEY`); JPEG/PNG/PDF, 10 MB, 20 PDF pages;
  archive only, never deleted. OCR never silently overwrites verified customer data.
- Aadhaar/PAN/chassis/engine shown in full everywhere, including lists and exports (owner decision,
  12 Dec 2026; replaces the earlier masking and audited Reveal). Server logs stay masked.
- A verified document used by 2+ jobs is flagged, not un-verified, when rejected; only an admin
  may replace its file.

**Payments**
- Idempotent (Idempotency-Key, enforced by the database); partial payments allowed, no overpayment;
  receipt numbers `RCP-YYYY-NNNNNN`; voiding cancels the receipt; reprints say DUPLICATE COPY.
- A payment attempt whose result is unknown keeps its key (also across a page reload, per tab).

**Vehicles and reminders**
- Reminders 30 days before an expiry; already expired shown in an Expired list without a new
  reminder; WhatsApp click-to-chat only (no SMS/email); WhatsApp column in exports unticked by default.
- Any employee who can see the vehicle may answer its CAPTCHA. The vehicle contact phone is shown
  unmasked in lists.

**Security and operations**
- Sign-in lockout (15-minute window): 5 failures per email from one address; 20 per email from
  all addresses; 100 per address. Admins can unlock on the Users page; server command
  `python -m app.cli unlock-login --email/--address`.
- Production refuses to start with unsafe settings (`APP_ENV=production`).
- Logs are JSON with request ids and masked personal data.
- Hosting: one cloud VM; nothing purchased until the app is ready.

---

## 6. Lessons and gotchas

- **iCloud copies:** the Desktop folder is synced; files named like `X 2.tsx` or `X 2.py` appear.
  They break builds (two migration "heads", duplicate components). Check they are identical to
  the committed file, then move them out (never commit them).
- **Contract changes:** merge the contract PR first, then merge `main` into the frontend branch.
- **Never run two test runs against `csc_crm_test` at once** (tests empty tables and deadlock).
  The browser test has its own database for this reason.
- **Clean the test database** after any manual server run against it (left-over rows break tests).
- **Sub-agents need their own git worktree** when working in parallel; never let one switch
  branches in a folder with uncommitted work.
- **Check exit codes** before committing (`cmd | tail` hides failures).
- **zsh does not split `$C`** into words like bash; the server guides use bash.
- Force-pushing is blocked; push fixes under a new branch name.
- The app's preview runner cannot start Vite inside the worktree; start servers from a terminal.

---

## Appendix A. Where to find things

| Need | Look at |
|---|---|
| Rules for agents | `AGENTS.md`, `backend/AGENTS.md`, `frontend/AGENTS.md` |
| API | `docs/contracts/openapi.json`, `docs/contracts/permissions.md` |
| Every route's access level | `backend/tests/test_permission_matrix.py` |
| Settings | `backend/app/core/config.py`, `docs/deploy/README.md` (section 3) |
| Install, update, rollback | `docs/deploy/README.md` |
| Backups and restore | `docs/deploy/backups.md`, `infra/backup/` |
| Browser test | `frontend/e2e/README.md` |
| Why something is the way it is | `docs/reviews/` (one report per step) |

## Appendix B. VAHAN portal map (for the real provider)

Mapped 27 Nov 2026 in a browser (terms box ticked with the owner's approval; no vehicle
submitted, no CAPTCHA typed).

- Entry: `https://vahan.parivahan.gov.in/vahanservice/vahan/ui/statevalidation/homepage.xhtml?statecd=<Goa code>`.
  Close the "Update Your Mobile Number" popup; choose by vehicle number (`regnid`) or authority
  (`state_cd_input`, `fit_c_office_to_input`, e.g. PANAJI RTO GA7); terms checkbox (find by its
  label "I accept to have read the Privacy Policy"; its id changes); button `proccedHomeButtonId`;
  an "Authentication Modes" dialog → Proceed → `ui/usermgmt/login.xhtml` (JSF; ids change).
- **Know your Vehicle Details** (Services → Additional Services): form `form_eapp`, fields
  `tf_reg_no` (max 10, no spaces), `tf_chasis_no` (full), `tf_eng` (last 5 of engine), CAPTCHA
  image `vhn_cap:ref_captcha`, answer `vhn_cap:CaptchaID` (6), submit `validate_button`.
  **Result page not yet seen.** A "View challan" option exists.
- **Mobile number**: `https://vahan.parivahan.gov.in/mobileupdate/vahan/ui/statevalidation/editMobileNumber.xhtml`
  (opening it directly shows "session expired"; its Back button reaches the real form). Fields
  `tf_reg_no`, `tf_chasis_no` (full), `tf_Eng_no` (full), registration date `tf_regndt_input`,
  validity date `tf_regnvalidupto_input`, CAPTCHA (5), submit "Validate". **Result not yet seen**;
  unknown whether the number is shown in full.
