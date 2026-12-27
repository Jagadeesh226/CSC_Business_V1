# Running CSC Business CRM on a cloud server

This guide installs the CRM on **one Linux server** (Ubuntu 24.04 LTS) with
Docker. It works with any cloud company; the suggestion is **AWS Lightsail,
Mumbai** (2 vCPU, 4 GB RAM, 80 GB disk) so customer data stays in India, with
off-site backups in another region (step 7.5).

What runs (all from `infra/compose.prod.yaml`):

| Part | What it does | Reachable from the internet |
|---|---|---|
| `web` (Caddy) | HTTPS with a free Let's Encrypt certificate, the website, forwards `/api` | Yes: ports 80 and 443 only |
| `api` | The backend API | No |
| `worker` | Background work: OCR, exports, reminders, clean-up | No |
| `migrate` | Updates the database schema at each start, then stops | No |
| `postgres` | The database (data in a Docker volume) | No |
| `redis` | Wakes the worker up quickly | No |

Documents are stored encrypted in the `documents` volume. Backups:
see **[backups.md](backups.md)** (set them up right after the first start).

---

## 1. Before you start (one time)

1. **Buy the server** and note its public IP address.
2. **Buy the domain** (e.g. `yourcentre.in`) and add a DNS **A record**:
   `crm.yourcentre.in → <server IP>`. Wait until
   `ping crm.yourcentre.in` shows that IP. **Do not add an AAAA (IPv6)
   record**: this setup counts sign-in attempts by IPv4 address.
3. In the cloud company's firewall, allow only **TCP 80 and 443**, and
   **SSH (22) only from your own internet address** if you have a fixed one.
   (Optionally also UDP 443, for slightly faster HTTP/3.)

## 2. Prepare the server (one time)

Sign in with SSH as the default user, then:

```bash
sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get -y install ca-certificates curl git unattended-upgrades ufw
sudo dpkg-reconfigure -plow unattended-upgrades
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443 && sudo ufw --force enable
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
# Security updates may need a restart: allow one at 03:30 when needed.
echo 'Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "03:30";' | sudo tee /etc/apt/apt.conf.d/52csc-reboot
# 2 GB of swap, so building a new version cannot run the 4 GB server out of memory.
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Note: ports published by Docker bypass `ufw`. That is fine here, because
only Caddy publishes ports (80 and 443); never publish the database or Redis.

Sign out and back in (so Docker works without `sudo`), then get the code:

```bash
sudo mkdir -p /opt/csc-crm && sudo chown "$USER" /opt/csc-crm
git clone https://github.com/Jagadeesh226/CSC_Business_V1.git /opt/csc-crm/app
```

(For a private repository, add a read-only deploy key to GitHub first.)

## 3. Settings and secrets (one time)

All settings live in **one file on the server**, never in git:
`/etc/csc-crm/production.env`, readable only by root and your user.

Make the secrets on the server (each command prints one value):

```bash
openssl rand -base64 32 | tr -d '/+=' | cut -c1-32   # POSTGRES_PASSWORD
openssl rand -base64 32 | tr -d '/+=' | cut -c1-32   # REDIS_PASSWORD (run again)
openssl rand -base64 32 | tr '+/' '-_'               # DOCUMENT_ENCRYPTION_KEY
```

Create the file, readable only by you and root:

```bash
sudo mkdir -p /etc/csc-crm
sudo install -m 600 -o "$USER" /dev/null /etc/csc-crm/production.env
nano /etc/csc-crm/production.env
```

Contents (replace everything in `<...>`). **Rules for this file:** put
any value that has spaces or symbols (such as the centre name) in single
quotes, like `CENTRE_NAME='Shop #12, Main Road'`; without them,
everything after ` #` is dropped. The generated passwords and key need no
quotes (letters, digits, `-` and `_` only); never use `$` in a value.

```ini
# --- where the env file is (keep as is) ---
CSC_ENV_FILE=/etc/csc-crm/production.env

# --- the site ---
SITE_ADDRESS=crm.yourcentre.in
APP_ENV=production
COOKIE_SECURE=true
# The website and API share one address, so no other origins are needed.
CORS_ORIGINS=

# --- database (the same user/password/name in both places) ---
POSTGRES_DB=csc_crm
POSTGRES_USER=csc_app
POSTGRES_PASSWORD=<random 32 characters>
DATABASE_URL=postgresql+psycopg://csc_app:<same password>@postgres:5432/csc_crm

# --- redis ---
REDIS_PASSWORD=<another random 32 characters>
REDIS_URL=redis://:<same redis password>@redis:6379/0

# --- documents ---
DOCUMENT_ENCRYPTION_KEY=<the third value above>

# --- the name at the end of WhatsApp messages ---
CENTRE_NAME='<Your Centre Name>'
# Receipts say TS COMPUTERS at the top. Only to print another name:
# RECEIPT_HEADING='<name>'

# --- OCR (runs on this server; nothing is sent out) ---
OCR_PROVIDER=local

# --- View challan (the worker opens the e-Challan site; staff type the CAPTCHA) ---
CHALLAN_PROVIDER=echallan
```

Optional settings and their defaults:

| Setting | Default | Meaning |
|---|---|---|
| `LOG_FORMAT` / `LOG_LEVEL` | `json` / `INFO` | Log lines |
| `CHALLAN_MAX_OPEN` | `3` | e-Challan checks open at once (1-10); same value for the API and the worker |
| `CHALLAN_ENTRY_URL` | the e-Challan services page | Where View challan starts |
| `ELECTRICITY_PROVIDER` | `goa` on the live site | Where electricity bills are searched: the real payment site. Leave it out |
| `WEB_CONCURRENCY` | `2` | API processes |
| `SESSION_TTL_HOURS` | `12` | How long a sign-in lasts |
| `LOGIN_MAX_FAILURES_PER_EMAIL_ADDRESS` / `_PER_EMAIL` / `_PER_IP` | `5` / `20` / `100` | Sign-in lockout (15 minutes) |
| `RETENTION_*_DAYS` | see `backend/app/core/config.py` | Daily clean-up |
| `RECEIPT_FONT_PATH` | none | Font for names the built-in font cannot print |

**Keep a copy of `DOCUMENT_ENCRYPTION_KEY` somewhere safe and offline**
(e.g. a password manager). Without it, the stored documents cannot be read,
even from a backup.

The server refuses to start with unsafe settings (insecure cookies, missing
keys, a mistyped `APP_ENV`) and says which setting is wrong.

## 4. First start

```bash
cd /opt/csc-crm/app
docker compose -f infra/compose.prod.yaml --env-file /etc/csc-crm/production.env up -d --build
docker compose -f infra/compose.prod.yaml --env-file /etc/csc-crm/production.env ps
```

All parts should be `running` (`migrate` shows `exited (0)`). Caddy gets
the certificate within a minute; then open `https://crm.yourcentre.in`.

Create the first admin (the password is asked for and never shown):

```bash
read -rs -p "Admin password: " ADMIN_PASSWORD; echo; export ADMIN_PASSWORD
docker compose -f infra/compose.prod.yaml --env-file /etc/csc-crm/production.env \
  run --rm --no-deps -e ADMIN_PASSWORD worker \
  python -m app.cli create-admin --name "Owner" --email you@yourcentre.in --password-env ADMIN_PASSWORD
unset ADMIN_PASSWORD
```

(One-off commands run through the `worker` service; the `api` service has a
fixed internal address, so a second copy of it cannot start.)

## 5. Everyday checks

```bash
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
cd /opt/csc-crm/app
C="docker compose -f infra/compose.prod.yaml --env-file /etc/csc-crm/production.env"
OLD=$(git rev-parse --short HEAD); echo "now running $OLD"   # write this down
sudo infra/backup/backup.sh before-update      # always, before updating
git fetch --tags
git checkout <new tag or commit>
NEW=$(git rev-parse --short HEAD)
# Does the update change the database? (any file listed means yes)
git diff --stat "$OLD" "$NEW" -- backend/migrations/versions
APP_VERSION=$NEW $C up -d --build
APP_VERSION=$NEW $C ps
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
