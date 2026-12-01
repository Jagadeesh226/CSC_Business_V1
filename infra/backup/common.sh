# Shared settings for backup.sh and restore.sh (Phase 6.7 step 7.5).
# Sourced, not run. Everything can be overridden from the environment,
# which is how the local test points these scripts at a test stack.

set -euo pipefail
umask 077

APP_DIR="${APP_DIR:-/opt/csc-crm/app}"
ENV_FILE="${ENV_FILE:-/etc/csc-crm/production.env}"
BACKUP_ENV="${BACKUP_ENV:-/etc/csc-crm/backup.env}"
PROJECT="${PROJECT:-csc-crm}"
WORK_DIR="${WORK_DIR:-/var/backups/csc-crm}"
RESTIC_IMAGE="${RESTIC_IMAGE:-restic/restic:0.17.3}"
# Extra `docker run` options for restic (the local test mounts a folder).
RESTIC_DOCKER_OPTS="${RESTIC_DOCKER_OPTS:-}"

[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo "bad PROJECT name" >&2; exit 1; }
[[ "$WORK_DIR" == /?* && "$WORK_DIR" != / ]] || { echo "WORK_DIR must be an absolute folder" >&2; exit 1; }
DOCUMENTS_VOLUME="${PROJECT}_documents"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "ERROR: $*" >&2; exit 1; }

compose() {
  docker compose -p "$PROJECT" -f "$APP_DIR/infra/compose.prod.yaml" --env-file "$ENV_FILE" "$@"
}

need_files() {
  [[ -r "$ENV_FILE" ]] || die "cannot read $ENV_FILE"
  [[ -r "$BACKUP_ENV" ]] || die "cannot read $BACKUP_ENV (see docs/deploy/backups.md)"
}

# restic in its own container. The repository address, its password and the
# storage keys come from BACKUP_ENV; they never appear on a command line.
# Low priority (a quarter of the normal CPU share, one core): the counter
# must not slow down while a backup runs.
restic() {
  # shellcheck disable=SC2086
  docker run --rm \
    --cpu-shares 256 -e GOMAXPROCS=1 \
    --env-file "$BACKUP_ENV" \
    --hostname "${PROJECT}-backup" \
    -v "${PROJECT}_restic_cache:/root/.cache/restic" \
    $RESTIC_DOCKER_OPTS \
    "$@"
}

# Tell the monitoring service (BACKUP_PING_URL in BACKUP_ENV, optional) how
# the run went: it alerts by email when no success arrives in a day.
ping_monitor() {
  local outcome="$1" url
  url="$(grep -E '^BACKUP_PING_URL=' "$BACKUP_ENV" | tail -n 1 | cut -d= -f2- || true)"
  [[ -n "$url" ]] || return 0
  [[ "$outcome" == ok ]] || url="${url%/}/fail"
  curl -fsS -m 10 --retry 3 --retry-connrefused -o /dev/null "$url" \
    || log "could not reach the monitoring service"
}
