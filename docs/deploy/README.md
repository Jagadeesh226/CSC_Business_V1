# Running CSC Business CRM on a cloud server

This guide installs the CRM on **one Linux server** (Ubuntu 24.04 LTS) with
Docker. What to buy and collect first is in **[before-you-start.md](before-you-start.md)**.

It works with any cloud company. The suggestion is a server **in India**, so
customer data stays here, with **8 GB of memory** (Hostinger KVM 2 on
27 Dec 2026). 4 GB works but is tight when documents are read. Backups go to
another company's storage in another city ([backups.md](backups.md)).

What runs (all from `infra/compose.prod.yaml`):

| Part | What it does | Reachable from the internet |
|---|---|---|
| `web` (Caddy) | HTTPS with a free Let's Encrypt certificate, the website, forwards `/api` | Yes: ports 80 and 443 only |
| `api` | The backend API | No |
| `worker` | Background work: OCR, exports, reminders, e-Challan and electricity searches, clean-up | No |
| `migrate` | Updates the database schema at each start, then stops | No |
| `postgres` | The database (data in a Docker volume) | No |
| `redis` | Wakes the worker up quickly | No |

Documents are stored encrypted in the `documents` volume.

The work is done by one script, `infra/server/setup.sh`. Each of its commands
can be run again: it does not repeat or overwrite what is already done.

---

## 1. Before you start (one time)

1. **Buy the server** with plain **Ubuntu 24.04** (no control panel), add your
   SSH key when it asks, and note its public IP address.
2. **Buy the domain** and add a DNS **A record**:
   `crm.yourcentre.in → <server IP>`. Delete any other A record for that name.
   **No AAAA (IPv6) record**: this setup counts sign-in attempts by IPv4
   address, and the script stops if it finds one.
3. If the cloud company has its own firewall, allow only **TCP 80 and 443**,
   and **SSH (22)**, only from your own internet address if you have a fixed
   one. (UDP 443 is not used: HTTP/3 is off, see `infra/Caddyfile`.)

## 2. Prepare the server (one time)

Sign in with SSH (`ssh root@<server IP>`), then get the code:

```bash
sudo apt-get update && sudo apt-get -y install git
sudo git clone https://github.com/Jagadeesh226/CSC_Business_V1.git /opt/csc-crm/app
cd /opt/csc-crm/app
```

(For a private repository, add a read-only deploy key to GitHub first.)

```bash
sudo bash infra/server/setup.sh prepare
```

This sets the clock to India time, installs all updates, turns on automatic
security updates (with a restart at 03:30 when one needs it), turns on the
firewall, adds 2 GB of swap, and installs Docker. If it says a restart is
needed: `sudo reboot`, wait a minute, and sign in again.

Then let only keys sign in to the server, so nobody can guess a password. Do
it only after you have signed in **with your key** at least once:

```bash
sudo bash infra/server/setup.sh keys-only
```

Note: ports published by Docker bypass `ufw`. That is fine here, because
only Caddy publishes ports (80 and 443); never publish the database or Redis.

## 3. Settings and secrets (one time)

```bash
sudo bash infra/server/setup.sh settings
```

It asks for the web address and the centre's name, makes the passwords and the
document key by itself, and writes them to **one file on the server**, never in
git: `/etc/csc-crm/production.env`, readable only by root.

**Copy `DOCUMENT_ENCRYPTION_KEY` to paper and to a password manager now** (the
command says how to show it). Without it, the stored documents cannot be read,
even from a backup.

To change something later: `sudo nano /etc/csc-crm/production.env`, then
`setup.sh start`. **Rules for this file:** put any value that has spaces or
symbols in single quotes, like `CENTRE_NAME='Shop #12, Main Road'`; without
them, everything after ` #` is dropped. Never use `$` in a value.

Optional settings and their defaults:

| Setting | Default | Meaning |
|---|---|---|
| `LOG_FORMAT` / `LOG_LEVEL` | `json` / `INFO` | Log lines |
| `CHALLAN_MAX_OPEN` | `3` | e-Challan checks open at once (1-10); same value for the API and the worker |
| `CHALLAN_ENTRY_URL` | the e-Challan services page | Where View challan starts |
| `ELECTRICITY_PROVIDER` | `goa` on the live site | Where electricity bills are searched: the real payment site. Leave it out |
| `RECEIPT_HEADING` | `TS COMPUTERS` | The name at the top of receipts |
| `WEB_CONCURRENCY` | `2` | API processes |
| `SESSION_TTL_HOURS` | `12` | How long a sign-in lasts |
| `LOGIN_MAX_FAILURES_PER_EMAIL_ADDRESS` / `_PER_EMAIL` / `_PER_IP` | `5` / `20` / `100` | Sign-in lockout (15 minutes) |
| `RETENTION_*_DAYS` | see `backend/app/core/config.py` | Daily clean-up |
| `RECEIPT_FONT_PATH` | none | Font for names the built-in font cannot print |

The server refuses to start with unsafe settings (insecure cookies, missing
keys, a mistyped `APP_ENV`) and says which setting is wrong.

## 4. First start

```bash
sudo bash infra/server/setup.sh start
```

It first checks that the web address leads to this server, then builds and
starts everything (several minutes the first time) and waits until
`https://crm.yourcentre.in` answers with a valid certificate.

Create the first admin (the password is asked for and never shown):

```bash
sudo bash infra/server/setup.sh admin
```

### Check the two government sites, inside the refund period

```bash
sudo bash infra/server/setup.sh sites
```

It opens the e-Challan site and the electricity payment site the way the CRM
does. Some such sites refuse computers in data centres; then View challan or
the electricity bills would not work from this server. If one fails, try again
in an hour, and if it keeps failing while it works on your own computer, decide
before the company's refund period ends.

### Fill the empty site: departments, services, documents, logos

A new site is empty. From the computer that has the logos (the client's own
pictures are not in git), in `backend/`:

```bash
uv run python ../scripts/catalogue/load_catalogue.py \
    --site https://crm.yourcentre.in --logos ~/csc-crm-trial/logos
```

It asks for the admin's email and password. It adds the document types, the 13
departments, the two RTO panels and their services with the documents each one
needs. Fees that are not in the catalogue are "varies": set them on the
**Services** page. It is safe to run again: a second run changes nothing.

Then, as the admin: add the employees (**Users** page), then their salaries,
targets and additional incentive (**Employees** page), and check the fees. Set up the
**[backups](backups.md)** before the first real customer.

## 5. Everyday checks

`sudo bash infra/server/setup.sh status` shows what is running, the free disk
space and the next backup. More detail:

```bash
sudo -i                     # the settings file is only for root
cd /opt/csc-crm/app
C="docker compose -f infra/compose.prod.yaml --env-file /etc/csc-crm/production.env"
$C ps                       # everything running?
$C logs --tail 100 api      # recent API lines (JSON, no personal data)
$C logs --tail 100 worker
curl -fsS https://crm.yourcentre.in/api/v1/health/ready   # {"status":"ok",...}
```

Admins also see **Background work** in the app. Each error message staff
see quotes a reference; search the logs for it:
`$C logs api | grep <reference>`.

## 6. Updating to a new version

Every version gets its own images, so the previous ones stay on the server
for a quick rollback.

```bash
sudo -i
cd /opt/csc-crm/app
C="docker compose -f infra/compose.prod.yaml --env-file /etc/csc-crm/production.env"
OLD=$(git rev-parse --short HEAD); echo "now running $OLD"   # write this down
infra/backup/backup.sh before-update      # always, before updating
git fetch --tags
git checkout <new tag or commit>
NEW=$(git rev-parse --short HEAD)
# Does the update change the database? (any file listed means yes)
git diff --stat "$OLD" "$NEW" -- backend/migrations/versions
bash infra/server/setup.sh start               # builds it and waits until it answers
```

The database is updated automatically (`migrate`) before the API and worker
restart; staff may see one failed request during the restart. Always start
with the same `APP_VERSION` afterwards (e.g. after a reboot Docker restarts
the running containers by itself; if you ever run `up` by hand, pass the
version).

## 7. Rolling back

If the update **did not change the database** (the `git diff` above listed
nothing), go back to the old version; its images are still there:

```bash
git checkout "$OLD"
APP_VERSION=$OLD $C up -d
```

**Going back to `820ac38` (28 Dec 2026) or older:** documents saved since then
are compressed, and those versions cannot open them. Documents saved earlier
still open.

If it **did** change the database, check out the old version and restore
the `before-update` backup ([backups.md](backups.md), section 6). Never run
an older version against a newer database.

## Keeping the server healthy (monthly, 5 minutes)

```bash
df -h /                          # disk: act before it passes 80 %
docker image prune -a --filter "until=720h" -f   # old versions' images (keeps the last month)
docker builder prune --filter "until=720h" -f
sudo apt-get update && sudo apt-get -y upgrade   # security updates also install by themselves
```

Set up a free **uptime check** (e.g. UptimeRobot or the cloud company's
monitoring) on `https://crm.yourcentre.in/api/v1/health/ready`, alerting you
by email or SMS when it stops answering `"status":"ok"`.

## 8. If something is wrong

| What you see | Look at |
|---|---|
| Site does not open | `$C ps`; `$C logs web` (certificate or DNS problems show here) |
| "Refusing to start with APP_ENV=production" | the setting it names in `production.env` |
| Site shows "502", `migrate` shows `exited (1)` | the database update failed: `$C logs migrate`; the API and worker wait for it. Fix the cause or roll back (section 7) |
| Background work unhealthy | `$C logs worker` |
| Disk full | `df -h /`; prune old images (above); `$C logs` sizes are capped automatically |
| Staff locked out of sign-in | an admin uses **Unlock sign-in** on the Users page; if no admin can sign in: `$C run --rm --no-deps worker python -m app.cli unlock-login --email <email>` |

## Test the package on a computer first

The same files run locally with Caddy's own test certificate:

```bash
# a throwaway env file anywhere outside the repository, with SITE_ADDRESS=localhost,
# HTTP_PORT=8080, HTTPS_PORT=8443 and CSC_ENV_FILE pointing at itself
docker compose -p csc-crm-localtest -f infra/compose.prod.yaml --env-file <that file> up -d --build
curl -k https://localhost:8443/api/v1/health
docker compose -p csc-crm-localtest -f infra/compose.prod.yaml --env-file <that file> down -v
```

Browsers warn about the local certificate; on the real server Let's Encrypt
issues a trusted one.
