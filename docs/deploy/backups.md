# Backups and restore

Every night at 02:30 (India time) the server backs up **the database and
all stored documents**, encrypts them, and sends them to storage in
**another region**. Kept: one backup per day for 30 days, one per month for
12 months, and the last 5 taken before updates. A weekly check re-reads part
of the stored data, and you get an email if a backup fails or does not run.

The scripts are in `infra/backup/` and use [restic](https://restic.net)
from its official container (nothing to install on the server).

> **A backup you have never restored is not a backup.** Do the restore
> drill (section 6) once after setting up, and again every 6 months.

---

## 1. What you must keep offline (most important)

Store these three in a password manager **and** on paper in a safe place,
not only on the server:

| What | Why |
|---|---|
| `/etc/csc-crm/production.env`, above all `DOCUMENT_ENCRYPTION_KEY` | Stored documents are encrypted with this key; the backups contain them still encrypted. Without the key, restored documents cannot be opened. |
| `RESTIC_PASSWORD` (in `backup.env`) | Backups are encrypted with it. Without it, **no backup can ever be read**, by anyone. |
| The storage access keys (in `backup.env`) | Needed to fetch backups onto a new server. |

If the server is lost, these plus the code are everything needed to rebuild.

## 2. Off-site storage (one time)

Suggested: **Amazon S3 in Hyderabad (`ap-south-2`)**, a different region
from the Mumbai server. Any S3-compatible storage works the same way.

1. In the AWS console, create an S3 bucket in **Asia Pacific (Hyderabad)**,
   e.g. `yourcentre-crm-backups`. Keep "Block all public access" **on**.
   Turn **versioning** on (protects against a backup being overwritten).
2. Create an IAM user `crm-backup` with **access keys**, and give it only
   this policy (replace the bucket name):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {"Effect": "Allow", "Action": ["s3:ListBucket", "s3:GetBucketLocation"],
        "Resource": "arn:aws:s3:::yourcentre-crm-backups"},
       {"Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject",
                                      "s3:AbortMultipartUpload"],
        "Resource": "arn:aws:s3:::yourcentre-crm-backups/*"}
     ]
   }
   ```

3. Add a **lifecycle rule** to the bucket with three actions: delete
   **non-current versions after 30 days**, delete **expired delete
   markers**, and delete **incomplete multipart uploads after 7 days**. Old
   data then really goes away, but a deleted or damaged backup can still be
   brought back for a month (section 8).

Cost at this size: a few hundred rupees a month or less for storage. Each
restore or drill also downloads the whole backup once (a few rupees per GB).

## 3. Failure alerts (one time)

Create a free check at **healthchecks.io** (or any similar service):
period **1 day**, grace **3 hours**, email alerts on. Copy its ping URL
(like `https://hc-ping.com/1234-...`). The backup pings it on success and
on failure; if no ping arrives in time, you get an email.

## 4. Set up the backups on the server (one time)

Create the backup settings file, readable only by root:

```bash
sudo install -m 600 -o root /dev/null /etc/csc-crm/backup.env
openssl rand -base64 33 | tr -d '/+='     # RESTIC_PASSWORD: write it down offline now
sudo nano /etc/csc-crm/backup.env
```

```ini
RESTIC_REPOSITORY=s3:s3.ap-south-2.amazonaws.com/yourcentre-crm-backups/csc-crm
RESTIC_PASSWORD=<the value printed above>
AWS_ACCESS_KEY_ID=<the crm-backup user's access key>
AWS_SECRET_ACCESS_KEY=<its secret key>
AWS_DEFAULT_REGION=ap-south-2
BACKUP_PING_URL=<the healthchecks.io ping URL>
```

(No quotes are needed here; never use `$` in a value.)

Create the repository, take the first backup, and turn on the nightly timer:

```bash
cd /opt/csc-crm/app
sudo infra/backup/backup.sh init
sudo infra/backup/backup.sh
sudo infra/backup/backup.sh snapshots      # the first backup is listed
sudo cp infra/backup/csc-crm-backup.service infra/backup/csc-crm-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now csc-crm-backup.timer
systemctl list-timers csc-crm-backup.timer   # shows the next run
```

The scripts must run as root (they read both settings files and use Docker).

## 5. Before every update

The update steps in the main guide start with:

```bash
sudo infra/backup/backup.sh before-update
```

These backups are kept apart (the last 5), so the state just before an
update can always be restored, even after later nightly backups.

## 6. Restoring

**What it does:** stops the site, **replaces** the database and all
documents with the backup's, then starts the site again (the database is
brought up to the running version's schema automatically). It asks you to
type `RESTORE` first.

```bash
cd /opt/csc-crm/app
sudo infra/backup/backup.sh snapshots        # pick one, or use "latest"
V=$(git rev-parse --short HEAD)               # the version to run afterwards
sudo APP_VERSION=$V infra/backup/restore.sh latest   # or: restore.sh <ID>
```

Then sign in and check a few customers, jobs and documents. The restored
files are left in `/var/backups/csc-crm/restore`; delete them when you are
satisfied: `sudo rm -rf /var/backups/csc-crm/restore`.

To go back to the state **before an update**: check out the previous
version of the code first (`git checkout <old version>`), then run the
commands above with that update's `before-update` backup ID.

### On a new server (server lost, or the drill)

1. Prepare the new server with the main guide, sections 1–3, using the
   **saved** `production.env` (same `DOCUMENT_ENCRYPTION_KEY`) and
   `backup.env`.
2. Start it once so the volumes exist:
   `docker compose -f infra/compose.prod.yaml --env-file /etc/csc-crm/production.env up -d`
3. `sudo APP_VERSION=$(git rev-parse --short HEAD) infra/backup/restore.sh latest`
4. For a real move, point the DNS record at the new server.

### The drill (once now, then every 6 months)

Do steps 1–3 above on a **spare** server (a small one for an hour costs a
few rupees), but **do not** change the DNS, and in the spare server's copy
of `production.env` (only there) set `SITE_ADDRESS=<the spare server's IP>`.
Caddy then uses its own certificate for that IP: open `https://<IP>` in a
browser, accept the certificate warning (expected for this test only), sign
in, open two or three documents, then delete the spare server. Write the
date and the result down.

### If a restore fails

The script never deletes what it replaces until you say so. If it stops
with "RESTORE FAILED", the site is stopped and your data from before the
restore is still there:

- the database, renamed to `<POSTGRES_DB>_before_restore` (e.g.
  `csc_crm_before_restore`);
- the documents, in the Docker volume `csc-crm_documents_before_restore`.

Fix the cause the message names and run the restore again, or go back to
how things were:

```bash
cd /opt/csc-crm/app
C="docker compose -f infra/compose.prod.yaml --env-file /etc/csc-crm/production.env"
$C exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --if-exists --force "$POSTGRES_DB" &&
  psql -U "$POSTGRES_USER" -d postgres -c "ALTER DATABASE \"${POSTGRES_DB}_before_restore\" RENAME TO \"$POSTGRES_DB\""'
docker run --rm -v csc-crm_documents:/dst -v csc-crm_documents_before_restore:/src:ro \
  --entrypoint sh restic/restic:0.17.3 -c 'find /dst -mindepth 1 -delete && cp -a /src/. /dst/'
APP_VERSION=$(git rev-parse --short HEAD) $C up -d
```

After a **successful** restore, once you are happy with the site, free the
space kept for going back:

```bash
$C exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --if-exists "${POSTGRES_DB}_before_restore"'
docker volume rm csc-crm_documents_before_restore
```

## 7. Checking that backups work

```bash
systemctl status csc-crm-backup.service     # last run: "succeeded"?
journalctl -u csc-crm-backup.service -n 50  # its log
sudo infra/backup/backup.sh snapshots        # one per night?
sudo infra/backup/backup.sh check            # an extra backup, then re-read a tenth of the data
```

The healthchecks.io page also shows every nightly run. A run that finds
another backup or a restore still running stops without a ping; the
missing success still raises the alert if it keeps happening.

## 8. If the storage keys leak, or backups disappear

1. In AWS IAM, **deactivate the `crm-backup` access key** at once and make
   a new one; put the new one in `/etc/csc-crm/backup.env`.
2. Pause the nightly runs while you check:
   `sudo systemctl stop csc-crm-backup.timer`.
3. `sudo infra/backup/backup.sh snapshots`: if backups are missing or the
   command fails, bring the bucket back with S3 **versioning**: in the S3
   console, "Show versions", and restore the previous versions of the
   objects changed or deleted in the last days (versions are kept 30 days,
   section 2). Then run `sudo infra/backup/backup.sh check`.
4. Start the timer again: `sudo systemctl start csc-crm-backup.timer`, and
   take a fresh backup: `sudo infra/backup/backup.sh`.

The `RESTIC_PASSWORD` keeps the backups unreadable even to someone with the
storage keys; if you think the password itself leaked, ask for help to move
the backups to a new repository.

## Notes

- The database dump is made in `/var/backups/csc-crm/db` (only root can
  read it) and deleted as soon as it is safely in the encrypted backup.
- Deleted records stay inside older backups until those expire (up to 12
  months for the monthly ones).
- Redis and the HTTPS certificates are not backed up: Redis holds no data
  that matters, and Caddy gets a new certificate by itself.
- Backups run at low priority (a quarter of the normal CPU share, one core),
  so the counter stays responsive.
