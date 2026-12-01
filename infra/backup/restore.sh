#!/usr/bin/env bash
# Restore the CRM from a backup (Phase 6.7 step 7.5). See docs/deploy/backups.md.
#
#   sudo infra/backup/restore.sh latest
#   sudo infra/backup/restore.sh <snapshot id from: backup.sh snapshots>
#
# REPLACES the current database and documents with the backup's. The site is
# stopped while it runs and started again at the end. Works on the same
# server or on a new one set up with the same production.env (above all the
# same DOCUMENT_ENCRYPTION_KEY) and backup.env.

source "$(dirname "$0")/common.sh"

SNAPSHOT="${1:-}"
[[ -n "$SNAPSHOT" ]] || die "usage: restore.sh latest | <snapshot id>"
[[ "$SNAPSHOT" =~ ^(latest|[0-9a-f]{8,64})$ ]] || die "not a snapshot id: $SNAPSHOT"
CONFIRM="${CONFIRM:-}"

need_files
mkdir -p "$WORK_DIR"
chmod 700 "$WORK_DIR"
exec 9>"$WORK_DIR/.lock"
flock -n 9 || die "another backup or restore is running"

STAGE="$WORK_DIR/restore"
# The version to start afterwards: what is checked out, unless given.
APP_VERSION="${APP_VERSION:-$(git -C "$APP_DIR" rev-parse --short HEAD)}"
export APP_VERSION
OLD_DB_SUFFIX="_before_restore"
OLD_DOCS_VOLUME="${DOCUMENTS_VOLUME}_before_restore"

rm -rf -- "$STAGE"
mkdir -p "$STAGE"
phase=fetch
on_exit() {
  local rc=$?
  case "$phase:$rc" in
    done:*) ;;
    fetch:*|confirm:*)
      rm -rf -- "$STAGE"   # nothing was changed; do not leave a plain copy
      ;;
    *)
      log "RESTORE FAILED while: $phase. The site is stopped."
      log "Your data from before the restore is kept:"
      log "  database: <POSTGRES_DB>${OLD_DB_SUFFIX} (rename it back to go back)"
      log "  documents: docker volume $OLD_DOCS_VOLUME"
      log "See docs/deploy/backups.md, 'If a restore fails'."
      ;;
  esac
  exit "$rc"
}
trap on_exit EXIT

log "fetching backup $SNAPSHOT"
restic -v "$STAGE:/restore" \
  "$RESTIC_IMAGE" restore "$SNAPSHOT" --host "$PROJECT" --target /restore
DUMP="$STAGE/backup/db/csc_crm.dump"
DOCS="$STAGE/backup/documents"
[[ -s "$DUMP" ]] || die "the backup has no database dump"
[[ -d "$DOCS" ]] || die "the backup has no documents folder"
log "backup contents: database $(du -h "$DUMP" | cut -f1), documents $(du -sh "$DOCS" | cut -f1)"

phase=confirm
if [[ "$CONFIRM" != yes ]]; then
  { : < /dev/tty; } 2> /dev/null \
    || die "no terminal to confirm on: run it from a terminal (or with CONFIRM=yes); nothing was changed"
  printf 'This REPLACES the database and documents on this server with the backup.\n' > /dev/tty
  printf 'Type RESTORE to continue: ' > /dev/tty
  read -r answer < /dev/tty
  [[ "$answer" == RESTORE ]] || die "cancelled; nothing was changed"
fi

phase="stopping the site"
log "stopping the site"
compose stop web api worker 2>/dev/null || true
compose up -d postgres
for _ in $(seq 1 60); do
  compose exec -T postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d postgres' > /dev/null 2>&1 && break
  sleep 2
done

phase="setting the current database aside"
log "keeping the current database as <name>${OLD_DB_SUFFIX}"
compose exec -T -e SUFFIX="$OLD_DB_SUFFIX" postgres sh -c '
  set -e
  OLD="${POSTGRES_DB}${SUFFIX}"
  dropdb -U "$POSTGRES_USER" --if-exists --force "$OLD"
  if psql -U "$POSTGRES_USER" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '"'"'$POSTGRES_DB'"'"'" | grep -q 1; then
    psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
      -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '"'"'$POSTGRES_DB'"'"' AND pid <> pg_backend_pid()" \
      -c "ALTER DATABASE \"$POSTGRES_DB\" RENAME TO \"$OLD\"" > /dev/null
  fi
  createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'

phase="restoring the database"
log "restoring the database"
compose exec -T postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error' < "$DUMP"

phase="setting the current documents aside"
log "keeping the current documents in volume $OLD_DOCS_VOLUME"
docker volume create "$DOCUMENTS_VOLUME" > /dev/null
docker volume rm -f "$OLD_DOCS_VOLUME" > /dev/null 2>&1 || true
docker volume create "$OLD_DOCS_VOLUME" > /dev/null
docker run --rm \
  -v "$DOCUMENTS_VOLUME:/current:ro" \
  -v "$OLD_DOCS_VOLUME:/old" \
  --entrypoint sh "$RESTIC_IMAGE" -c 'cp -a /current/. /old/'

phase="restoring the documents"
log "restoring the documents"
docker run --rm \
  -v "$DOCUMENTS_VOLUME:/dst" \
  -v "$DOCS:/src:ro" \
  --entrypoint sh "$RESTIC_IMAGE" -c \
  'find /dst -mindepth 1 -delete && cp -a /src/. /dst/ && chown -R 10001 /dst'

phase="starting the site"
log "starting the site, version $APP_VERSION (the database is brought up to date first)"
compose up -d
phase=done
rm -rf -- "$STAGE"
log "restore finished. Check the site; then free the space kept for going back:"
log "  database <POSTGRES_DB>${OLD_DB_SUFFIX} and volume $OLD_DOCS_VOLUME (see the guide)"
