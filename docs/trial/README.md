# Staff trial on the developer Mac (Phase 6.8)

The trial runs the **real server package** (`infra/compose.prod.yaml`, the
same files the cloud server will use) on this Mac at
**https://localhost:8443**, with **fake data only**. It is kept apart from
development and the test databases: Docker project `csc-crm-trial`, its own
database and documents volume, settings in `~/csc-crm-trial/` (outside the
repository).

Limits of this setup: one person at a time, at this Mac (the site listens
only on this computer, not on the Wi-Fi); the Mac must stay awake while it is
used; never real customers or real documents. The setup script refuses any
site that is not this Mac: catalogue entries can only be deactivated, never
deleted, so sample data must not reach the real server. How to run the
trial on the cloud server, when the client's staff can take part, is decided
then (for example on a database wiped before going live).

Papers for the people trying it:
- [staff-guide.md](staff-guide.md): one page, the counter flow.
- [feedback-checklist.md](feedback-checklist.md): tasks to try, with notes.

---

## First time (about 10 minutes)

Docker Desktop must be running. From the repository folder:

```bash
bash scripts/trial/trial.sh init      # settings file with generated secrets (never shown)
bash scripts/trial/trial.sh up        # builds and starts; prints "Trial site is up"
bash scripts/trial/trial.sh admin     # your admin account (password asked, not shown)
bash scripts/trial/trial.sh setup     # sample services, 2 staff accounts, fake customers
cd backend && uv run python ../scripts/trial/make_sample_documents.py && cd ..
```

Then open **https://localhost:8443** in Chrome or Safari. The first time the
browser warns about the certificate: it is this Mac's own test certificate
(Caddy's local one). In **Safari**: Show Details → *visit this website* →
Visit Website (it may ask for your Mac password). In **Chrome**: Advanced →
Proceed to localhost. On the real server a trusted certificate is used and
there is no warning.

To stop the warning in every browser for the trial (optional), trust the
trial certificate once; after each `reset` it is a new one, so repeat it, and
remove it when the trial ends (Keychain Access → System → "Caddy Local
Authority" → delete):

```bash
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/csc-crm-trial/caddy-local-root.crt
```

What `setup` adds (all marked SAMPLE or FAKE; running it again adds only
what is missing):

| What | Details |
|---|---|
| 9 sample services in 4 categories (marked SAMPLE) | PAN new and correction, Aadhaar update help, insurance renewal, PUC, RC transfer, DL renewal, income certificate, electricity bill. Fees are placeholders. |
| 9 document types | Aadhaar, PAN, RC, DL, insurance, PUC, address proof, photo, bill, with the fields automatic reading fills in (descriptions say SAMPLE) |
| 2 employees | `employee1@example.com`, `employee2@example.com`. Temporary passwords are in `~/csc-crm-trial/staff-logins.txt` (only you can read it); each sets their own at first sign-in. |
| 10 fake customers, 7 vehicles | Validity dates in every reminder group (0–7, 8–15, 16–30 days, expired), counted from the day `setup` ran. Each vehicle has a responsible employee (staff see only their own). Vehicle `GA07CAP1007` asks for a CAPTCHA when looked up: the test answer is `ABCD`. A test lookup replaces a vehicle's insurance and PUC dates with made-up ones. |
| 4 open jobs | Assigned to the two employees; the feedback sheet says which sign-in each task uses |

Fake phone numbers start with `0`, so the WhatsApp button never appears for
them and can never message a real person. To try WhatsApp, give your own
mobile: `bash scripts/trial/trial.sh setup --whatsapp-test-number <your mobile>`
before the customers exist (or after a `reset`); it becomes the reminder
number of vehicle `GA07T1001`.

**Sample documents** are in `~/csc-crm-trial/sample-documents/`: plain
cards marked "SAMPLE - NOT A REAL DOCUMENT". Uploading them shows what
automatic reading will look like: fields filled in, one doubtful value
highlighted (the father's name on the PAN card), one card that cannot be read
(`08-unreadable-photo.png`, staff type the values), and an RC for a vehicle
the customer does not have yet (`07-rc-new-vehicle-…`: after reading, the
vehicle is added to the customer by itself). The reading itself is the test provider: it reads only these
sample cards, nothing from real files.

To start a trial week with fresh dates and no leftovers: `reset`, then
`up`, `admin` and `setup` again.

## Each trial session

```bash
bash scripts/trial/trial.sh up        # start (takes a few seconds once built)
bash scripts/trial/trial.sh down      # stop at the end; the data stays
```

Keep the Mac awake and on power while someone is using it.

## If something goes wrong

| What you see | Do |
|---|---|
| `trial: no settings yet` | run `init` first |
| The site does not open | `bash scripts/trial/trial.sh status`; `logs` shows the API and worker |
| "Port is already allocated" | another copy is running: `docker ps`, stop it (e.g. the package test `csc-crm-localtest`) |
| Someone is locked out of sign-in | as admin: **Users → Unlock sign-in** |
| Staff error message with a reference | `bash scripts/trial/trial.sh find <reference>` |

## Collecting feedback

Each person fills in [feedback-checklist.md](feedback-checklist.md) (print
it, or copy it into a note). After each session, go through the notes:
every item becomes **bug** (fix now), **should-fix** (fix before going
live) or **later**, and is fixed in the usual way (build, review, checks,
pull request).

## After the trial

```bash
bash scripts/trial/trial.sh reset     # asks you to type DELETE; removes all trial data
rm -rf ~/csc-crm-trial                # settings, sign-ins and sample documents
```

Nothing from the trial is kept in the repository.
