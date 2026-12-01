#!/usr/bin/env bash
# Back up the CRM: database + stored documents, encrypted, to the off-site
# restic repository (Phase 6.7 step 7.5). See docs/deploy/backups.md.
#
#   sudo infra/backup/backup.sh                 # what the nightly timer runs
#   sudo infra/backup/backup.sh before-update   # before installing a new version
#   sudo infra/backup/backup.sh init            # once: create the repository
#   sudo infra/backup/backup.sh snapshots       # list the backups
#
# Order matters: the database is dumped first, then the documents are read,
# so every document the database names is in the same backup (documents
# are only ever added, never changed in place).

source "$(dirname "$0")/common.sh"

TAG="${1:-nightly}"
need_files

case "$TAG" in
  init)
    restic "$RESTIC_IMAGE" init
    log "repository created. Keep RESTIC_PASSWORD safe and offline: without it no backup can be read."
    exit 0 ;;
  snapshots)
    restic "$RESTIC_IMAGE" snapshots --host "$PROJECT"
    exit 0 ;;
  nightly|before-update|check) ;;
  *) die "unknown command '$TAG' (nightly, before-update, check, init, snapshots)" ;;
esac
mkdir -p "$WORK_DIR/db"
chmod 700 "$WORK_DIR" "$WORK_DIR/db"

exec 9>"$WORK_DIR/.lock"
flock -n 9 || die "another backup or restore is running"

finished=fail
trap 'ping_monitor "$finished"; [[ "$finished" == ok ]] || log "BACKUP FAILED"' EXIT

DUMP="$WORK_DIR/db/csc_crm.dump"
log "dumping the database"
# Runs inside the database container as its own user over the local socket:
# no password on any command line. The custom format restores with pg_restore.
compose exec -T postgres sh -c 'nice -n 10 pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner' \
  > "$DUMP.partial"
[[ -s "$DUMP.partial" ]] || die "the database dump is empty"
# A dump that pg_restore cannot list is broken: do not ship it.
compose exec -T postgres pg_restore --list < "$DUMP.partial" > /dev/null \
  || die "the database dump cannot be read back"
mv -f "$DUMP.partial" "$DUMP"
log "database dump: $(du -h "$DUMP" | cut -f1)"

restic "$RESTIC_IMAGE" cat config > /dev/null 2>&1 \
  || die "the backup repository is not reachable or not set up (run: backup.sh init, see the guide)"

log "sending the backup (tag: $TAG)"
rc=0
restic \
  -v "$DOCUMENTS_VOLUME:/backup/documents:ro" \
  -v "$WORK_DIR/db:/backup/db:ro" \
  "$RESTIC_IMAGE" backup /backup --tag "${TAG/check/nightly}" --host "$PROJECT" \
  --no-scan --retry-lock 35m || rc=$?
# 3 = saved, but a file vanished while being read (an export the worker
# deleted, say): the backup is still good.
[[ $rc == 0 || $rc == 3 ]] || die "restic backup failed (exit $rc)"
[[ $rc == 0 ]] || log "note: some files changed while being read; the backup is saved"
# The plain dump is not kept on the server once it is safely off-site.
rm -f -- "$DUMP"

log "removing old backups (nightly: 30 daily + 12 monthly; before-update: last 5)"
restic "$RESTIC_IMAGE" forget --retry-lock 35m --host "$PROJECT" --tag nightly \
  --keep-daily 30 --keep-monthly 12 > /dev/null
restic "$RESTIC_IMAGE" forget --retry-lock 35m --host "$PROJECT" --tag before-update \
  --keep-last 5 > /dev/null

# Sundays (India time), or on request: free the space of removed backups
# and re-read a tenth of the stored data to prove it is still readable.
if [[ "$(TZ=Asia/Kolkata date +%u)" == 7 || "$TAG" == check ]]; then
  log "weekly: pruning and re-reading a tenth of the stored data"
  restic "$RESTIC_IMAGE" prune --retry-lock 35m > /dev/null
  restic "$RESTIC_IMAGE" check --retry-lock 35m --read-data-subset=10%
fi

finished=ok
log "backup finished"
