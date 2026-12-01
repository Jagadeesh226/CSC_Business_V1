# Review: Phase 6.7 step 7.4, cloud server package

Date: 2026-12-01. Reviewer: review agent.
Scope: commit 9955d6a on `feat/backend-deploy` (backend/Dockerfile, backend/.dockerignore,
backend/app/serve.py, backend/tests/test_serve.py) merged with commit d01a884 on
`owner/deploy-package` (infra/compose.prod.yaml, infra/Caddyfile, infra/web.Dockerfile,
.dockerignore, docs/deploy/README.md, .github/workflows/ci.yml, scripts/check.sh).
Checked in a separate detached worktree; nothing committed.

## Verdict

**Approve with should-fixes. No blockers.** The security-relevant parts work as
described when built and run: only Caddy is published, Redis needs its password,
images hold no secrets, the backend runs as a non-root user, X-Forwarded-For and
X-Request-ID cannot be spoofed through Caddy, the lockout records the address
Caddy saw, and the admin-creation command keeps the password out of history, logs
and command lines. The should-fixes are mostly in the guide: one is a real data bug
(env-file parsing truncates values that contain `#`), and the others are about
running the server (rollback, disk, firewall notes).

## What I ran (real results)

Docker Desktop 29.8.2, Compose v5.6.0, project `-p csc-review74`, HTTP_PORT=8081,
HTTPS_PORT=8444, SITE_ADDRESS=localhost, OCR_PROVIDER=fake. The env file was a mode-600
scratchpad file with random values; it was deleted at the end, and the stack was
removed with `down -v`. I checked afterwards that no csc-review74 containers,
volumes or networks were left.

| Check | Result |
|---|---|
| `.dockerignore`: fake `backend/.env`, `frontend/.env`, `frontend/.env.production` (with `VITE_CANARY`) present during build | Not in either image: `find / -name '.env*'` found nothing, and grepping for the canary found nothing in `/app`, `/opt`, `/srv` or `/etc/caddy`. Backend image has no `tests/`. |
| Backend image user | `uid=10001(crm)`; all API processes run as `crm`. `/data/documents` (volume) is writable by the API and the worker. |
| Image sizes | backend 821 MB as Docker Desktop reports it (venv 237 MB; `uv` binary still inside), web 80.8 MB |
| `up -d` | postgres and redis healthy, then `migrate` Exited (0), then api healthy, worker, web. Published: only web 8081/tcp, 8444/tcp+udp (IPv4 and IPv6). |
| Redis without auth | `NOAUTH Authentication required`. `/proc/1/cmdline` shows `redis-server *:6379` (Redis hides the password); `docker inspect` shows only the literal `$REDIS_PASSWORD`. |
| SPA headers `/` | CSP, HSTS, nosniff, XFO DENY, Referrer-Policy, Permissions-Policy, COOP present; `cache-control: no-cache`; `/assets/*.js` immutable |
| SPA fallback `/customers/12` | 200 index.html, no-cache |
| `/api/v1/health` with `X-Request-ID: attacker-chosen-id-123` | Response id was a fresh Caddy UUID, so the client's id is replaced |
| HTTP port | `308` to `https://localhost/` |
| `/api/v1/health/ready` | `{"status":"ok","database":"ok","redis":"ok"}` |
| `/docs`, `/openapi.json` | Only the SPA index (FastAPI docs are off in production); `/api/docs` 404 |
| 4 failed sign-ins with `X-Forwarded-For: 6.6.6.6`, `6.6.6.6, 7.7.7.7`, `X-Real-IP`, `Forwarded: for=` | All 4 `login_failures.client_ip` = `192.168.65.1` (the Docker Desktop host as seen by Caddy). Spoofed values were ignored, and it was not Caddy's 172.30.10.2, so the API trusts Caddy and only Caddy. |
| Guide's admin command (`run --rm --no-deps -e ADMIN_PASSWORD worker ... --password-env`) | `Created admin user id=1`; the password appears 0 times in logs; sign-in through Caddy 200; cookies Secure, session HttpOnly; `/auth/me` 200 |
| `run --rm --no-deps api ...` | `Address already in use` (confirms the guide's note) |
| Secrets in `compose logs` (Postgres, Redis, document key) | 0 occurrences each |
| Logs | API JSON lines, no access log, request id on each line; Caddy warns `Unnecessary header_up X-Forwarded-For` |
| `up -d --build` again (upgrade path) | migrate, api and worker recreated; old api stopped before migrate ran; migrate re-ran (exit 0) before api/worker started; web kept running |
| `docker stop` api | Graceful: "Application shutdown complete" in 0.7 s |
| Log rotation / restart / shm | api `json-file 20m x 10`, `unless-stopped`; worker shm 512 MB; worker has no healthcheck |
| Time zone in container | UTC; `ZoneInfo('Asia/Kolkata')` works (system tzdata present) |
| Memory at idle | api 266 MiB (2 workers), worker 83, postgres 35, web 19, redis 11 |
| CI compose check (the job's exact env with `CSC_ENV_FILE=/dev/null`) | `config --quiet` OK |
| Compose env-file parsing (`CENTRE_ADDRESS=Shop #12, Main Road`, `X=a$b`) | Became `Shop` and `a`; see S1 |
| `TEST_DATABASE_URL=...csc_crm_test bash scripts/check.sh backend` | **1465 passed**, OpenAPI contract in sync, all checks passed |
| `bash scripts/check.sh frontend` | npm ci, build, ESLint pass; **424 tests passed** (27 files) |

Not verified: Linux iptables source-address handling and IPv6 (Docker Desktop
proxies everything), real Let's Encrypt issuance, the CI run itself, and PDF/receipt
CSP in a real browser (the owner's commit says it was checked; I checked the CSP
by reading the code, see below).

## Findings

### S1. should-fix: the env file silently cuts values containing ` #` and expands `$`
`docs/deploy/README.md:76-108`, `infra/compose.prod.yaml:20`.
**Scenario:** the owner writes `CENTRE_ADDRESS=Shop #12, Main Road`. Compose's
env-file parser treats ` #12...` as a comment, so every receipt prints "Shop".
A hand-chosen password containing `$` would also be cut (as `X=a$b` became `a`
in my test), and the database URL would then not match. The generated secrets are
alphanumeric, so they are safe.
**Fix (guide):** say "put text values in single quotes", e.g.
`CENTRE_NAME='...'`, `CENTRE_ADDRESS='Shop #12, Main Road'`. Single-quoted values
are taken literally. Optionally add a check after start-up:
`$C run --rm --no-deps worker python -c "from app.core.config import get_settings as g; print(g().centre_address)"`.

### S2. should-fix: upgrade and rollback steps a non-expert cannot follow safely
`docs/deploy/README.md:167-192`.
- "If it did not change the database schema" gives no way to tell. Add:
  `git diff --stat <old> <new> -- backend/migrations/versions` (any output means the schema changed).
- No troubleshooting row for a failed `migrate`. With a failed migration, api and
  worker never start and the site shows 502. Add `$C logs migrate` to section 8.
  Note that the guard works as intended: rolling back code against a newer schema
  makes `alembic upgrade head` fail ("Can't locate revision"), so old code never
  runs against a new schema. The guide could say this.
- Rollback rebuilds from source, which needs the internet and several minutes.
  Suggest `APP_VERSION=$(git rev-parse --short HEAD)` on each update, so the
  previous images stay on disk and rollback is `APP_VERSION=<old> up -d` (no build).
  The compose file already supports this through `${APP_VERSION:-current}`.

### S3. should-fix: missing server-running notes in the guide (disk, memory, firewall, alerts)
`docs/deploy/README.md:31-42`, sections 5-8.
- **Disk:** every `up --build` leaves old images and build cache. Add a monthly
  `docker image prune -f && docker builder prune -f --filter until=720h`, and a
  `df -h` check under "Everyday checks". Logs are capped (about 200 MB per container).
- **Swap:** the npm/Vite and uv builds run on the same 4 GB machine as the live
  app. Add 2 GB swap (`fallocate -l 2G /swapfile ...`) to protect against OOM kills
  during an update.
- **Docker bypasses ufw:** published ports go through Docker's own iptables chains,
  so ufw rules do not apply to them. This is harmless today (only 80/443 are
  published), but say so: "never add a `ports:` line for postgres/redis/api; the
  cloud firewall is the real wall".
- **Alerts:** nothing tells the owner the site or the worker is down. Suggest a free
  external uptime check on `https://crm.<domain>/api/v1/health/ready` and the
  Lightsail CPU/status-check alarms. (Owner decision whether this belongs in 7.5 or later.)
- **SSH:** Lightsail images are key-only by default. Recommend restricting port 22 in
  the Lightsail firewall to the owner's IP (or using browser SSH), and keeping the
  downloaded key offline.
- **Reboots:** unattended-upgrades installs kernel/libc fixes but does not reboot.
  Either enable `Unattended-Upgrade::Automatic-Reboot "true"` with a night-time
  `Automatic-Reboot-Time`, or add a monthly `sudo reboot` to the checklist. Docker
  Engine itself (from Docker's apt repo) is not in the default unattended origins;
  `sudo apt-get upgrade` covers it.

### M1. minor: missing `/assets/*` files are answered with index.html, marked immutable
`infra/Caddyfile:33-53`. `GET /assets/index-OLDHASH.js` returns `200 text/html` with
`Cache-Control: public, max-age=31536000, immutable`. The current build is a single
bundle and index.html is `no-cache`, so the impact is small. If code-splitting is
added later, a stale tab would cache HTML under a JS URL for a year.
**Fix:** `handle /assets/* { root * /srv; file_server }` before the SPA `handle`
(this gives a 404 for missing files).

### M2. minor: the stop grace period is shorter than uvicorn's graceful shutdown
`infra/compose.prod.yaml:78-108`, `backend/app/serve.py:36`. Compose sends SIGKILL
after 10 s, but uvicorn waits up to 20 s, and a long OCR or export task in the
worker can also be cut off.
**Fix:** `stop_grace_period: 25s` on api, and 30-60 s on worker.

### M3. minor: Caddy (web) runs as root inside its container
`infra/web.Dockerfile:11`. The official image runs as root by default. It is low
risk (only the private `/data` and `/config` volumes are mounted), but you can harden it with
`user: "1000:1000"` plus `cap_add: [NET_BIND_SERVICE]` and volume ownership, or
`cap_drop: [ALL]` + `cap_add: [NET_BIND_SERVICE]`. Owner decision.

### M4. minor: image hygiene
- `backend/Dockerfile:19` copies the `uv` binary into the final image, where it is
  never used at runtime (about 40 MB). Use
  `RUN --mount=from=ghcr.io/astral-sh/uv:0.13.1,source=/uv,target=/bin/uv uv sync ...`.
- Base images are pinned by tag, not digest. Rebuilds pick up Debian/Alpine
  security updates (good), but they are not byte-reproducible. Python and Node
  dependencies are reproducible (`uv sync --frozen`, `npm ci`). Acceptable; note it.
- `build: ../backend` is declared on migrate, api and worker through the anchor, so
  Compose builds the same tag three times. BuildKit dedupes the work, but the output
  shows three builds. You could put `build` only on `migrate` and leave `image:` on the
  others (they need `pull_policy: never` or build order). Cosmetic.
- Images are named `csc-crm-backend:current` regardless of project name, so a local
  test (`-p csc-crm-localtest`) on the same machine overwrites the tags. This does not
  matter on the server.

### M5. minor: Caddyfile tidy-ups
- `infra/Caddyfile:28-29`: Caddy already sets X-Forwarded-For to the peer address
  (it ignores a client's value when no `trusted_proxies` is configured) and sets
  X-Forwarded-Proto. Caddy logs a warning at every start about the redundant
  `header_up`. It is harmless (verified: overwrite, not append), but the warning
  could alarm the owner. Either remove the lines and keep the comment, or keep them
  and mention the warning in the guide.
- Add a global `email {$ACME_EMAIL}` so Let's Encrypt can send expiry and problem
  notices.
- `via: 1.1 Caddy` is still sent on API responses (`header -Server` does not remove it).
  Cosmetic.

### M6. minor: the worker has no healthcheck
`infra/compose.prod.yaml:99`. `ps` shows only "Up". The heartbeat is visible on the
Background work page. A Compose healthcheck that reads the heartbeat would let
`ps` and future alerts see a stuck worker. Optional.

### M7. minor: every secret goes to api/worker/migrate
`infra/compose.prod.yaml:20`. `env_file` gives POSTGRES_PASSWORD and REDIS_PASSWORD
(both already inside the URLs) and DOCUMENT_ENCRYPTION_KEY to `migrate` as well.
This is acceptable: there is a single trust boundary, and anyone in the `docker`
group is root-equivalent and can already read the file. Postgres gets only its own
three variables, and web gets only SITE_ADDRESS. No change needed.

### O1. owner-decision: IPv6
Docker publishes on `[::]` too (seen). The `edge` network is IPv4-only, so if an
AAAA record is ever added, Docker's userland proxy forwards IPv6 clients. Caddy
then sees the gateway (172.30.10.1) for all of them, and the per-address lockout
treats every IPv6 user as one client. The guide creates only an A record, which is
correct. Add "do not add an AAAA record" (or enable IPv6 on `edge`). Avoid Lightsail
"IPv6-only" bundles.

### O2. owner-decision: other server-prep choices
- `curl -fsSL https://get.docker.com | sudo sh` is Docker's documented convenience
  script and acceptable for one VM. The alternative is Docker's apt repository
  steps (more lines, same result).
- HTTP/3: `ufw allow 443` covers udp, but the Lightsail "HTTPS" firewall preset is
  TCP only, so HTTP/3 quietly falls back to HTTP/2. Add a custom UDP 443 rule or ignore it.
- `/api/v1/health/ready` is public (it reports only ok/down for the database and
  Redis). This is intended for monitors and is fine.

### Checked and fine
- **Exposure:** only web publishes ports; postgres, redis and api have none. `data`
  is not internal, so the worker keeps outbound access for OCR and VAHAN. Fixed subnet
  172.30.10.0/24 does not collide with Lightsail's VPC (172.26.0.0/16) or the AWS default
  VPC (172.31.0.0/16). Docker's default pools could in theory hand out
  172.30.0.0/16 to another network on a busy host, but this is not a concern on a
  single-purpose VM.
- **Proxy trust:** `environment: FORWARDED_ALLOW_IPS` overrides the env file. The worker
  and others on `data` reach the API from non-trusted addresses. Spoofing failed in
  all four header forms. On Linux, IPv4 published ports use DNAT, so Caddy sees the
  real client address (not reproducible on Docker Desktop).
- **Request id:** Caddy overwrites it with a UUID; the API accepts the format.
- **CSP** (read against the code): `DocumentPreview` `<object data=blob:>` is allowed
  by `object-src blob:`; `ReceiptPrint` `<iframe src=blob:>` + `contentWindow.print()`
  by `frame-src blob:`; the CAPTCHA `<img src=blob:>` by `img-src blob:`; React inline
  `style=` by `style-src 'unsafe-inline'`. The built index.html has no inline script
  and the bundle has no `eval`/`new Function`. Worth one manual check on the real
  server: receipt "Open in a new tab" (blob: top-level tab inherits the page CSP).
- **HSTS** (no preload) on both the SPA and API. HTTP to HTTPS 308. `admin off` only means
  Caddyfile changes need a container restart (which `up -d --build` does); certificate
  renewal is unaffected. Let's Encrypt needs 80+443 open and the A record live before
  first start, which the guide's order already ensures.
- **serve.py:** `workers=2` with proxy headers (each worker applies the trust list),
  `log_config=None` so the app's JSON logging is used, access log off, no server header.
  2 workers on 2 vCPU with sync routes in the threadpool is the right size. The tests
  cover defaults, env overrides and logging-before-run; they could also assert
  `timeout_graceful_shutdown`.
- **Order:** migrate waits for a healthy Postgres; api and worker wait for migrate to
  complete successfully and for a healthy Redis; web waits for a healthy api. On
  upgrade, the old api stops before migrate runs. After a reboot, `unless-stopped`
  restarts everything and migrate does not re-run (it is not needed).
- **Secrets:** the env file is mode 600, outside git, created with `install -m 600`.
  `read -rs` keeps the admin password out of history, and `-e ADMIN_PASSWORD` (name
  only) keeps it out of `ps` and the compose command line.
- **CI:** frontend `npm test` passes locally. The `deploy-images` job's compose check
  passes. The e2e job matches branch `feat/frontend-e2e-own-db` (`csc_crm_e2e`,
  Redis db 14); **merge that PR first**, because main's runner still asserts
  `csc_crm_test`, which does not exist in the CI service, and the job would fail.

## What step 7.5 (backups) must cover
1. A nightly `pg_dump -Fc` taken through `$C exec postgres` (not a copy of the
   pgdata volume while it runs).
2. The `documents` volume (already encrypted at rest).
3. **Copies of `production.env` and DOCUMENT_ENCRYPTION_KEY stored separately and
   offline.** Without the key, document backups are useless. Without the env
   file, the restore cannot be configured.
4. Encrypt the backup at rest and in transit before it leaves the VM, because the
   dump holds Aadhaar, PAN and phone numbers in plain text. Send it off-site to
   another region, with a retention rule (for example 7 daily + 4 weekly + 12 monthly).
5. A scheduler (systemd timer/cron; set the host TZ or schedule in UTC) and an
   alert when a backup fails or is missing.
6. A written, tested restore onto a fresh VM (a restore drill), including
   `alembic` version matching for the rollback case in section 7 of the guide.
7. A "backup before update" command for guide section 6.
8. Optional: `caddy_data` (certificates and ACME key; can be re-issued but
   rate-limited) and Lightsail snapshots as an extra layer. Redis does not need a
   backup if the task queue lives in Postgres (confirm).
9. Disk space for local backup copies on the 80 GB disk.

## Contract changes requested
None.
