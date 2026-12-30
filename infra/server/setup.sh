#!/usr/bin/env bash
# Set up the CRM on a new Ubuntu 24.04 server. The guide is docs/deploy/README.md.
#
#   sudo bash infra/server/setup.sh <command>
#
# In this order, once:
#   prepare    India time, updates, firewall, swap, Docker
#   keys-only  turn password sign-in to the server off (after testing your key)
#   settings   make /etc/csc-crm/production.env (its secrets are never shown)
#   start      build and start the site; also starts a new version
#   admin      create the first admin (asks for the password, never shown)
#   sites      do the e-Challan and electricity sites open from this server?
#   backups    connect the backup storage, back up once, then every night
# Any time:
#   status     what is running, disk space, the next backup
#
# Every command can be run again: it does not repeat or overwrite what is done.

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${APP_DIR:-$(cd "$HERE/../.." && pwd)}"
export APP_DIR
source "$HERE/../backup/common.sh"
umask 022 # common.sh hides everything it writes; here only the settings are

LIVE_DIR=/opt/csc-crm/app
export DEBIAN_FRONTEND=noninteractive

need_root() { [[ $EUID == 0 ]] || die "run it with sudo"; }
need_settings() { [[ -r "$ENV_FILE" ]] || die "no settings yet: run 'setup.sh settings' first"; }
version() { git -C "$APP_DIR" rev-parse --short HEAD; }
secret() { openssl rand -base64 48 | tr -d '/+=\n' | cut -c1-32; }

# One value of the settings file (only ever used for the address and port).
setting() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d "'\"" || true; }

# An address without a public name: a test on this computer, or a restore drill.
is_test_address() { [[ "$1" == localhost || "$1" =~ ^[0-9.]+$ ]]; }

# ask VARIABLE "Question" [hidden]: asks unless the variable is already set.
ask() {
  local name="$1" question="$2" value="${!1:-}"
  if [[ -z "$value" ]]; then
    if [[ "${3:-}" == hidden ]]; then
      read -rs -p "$question: " value
      echo
    else
      read -r -p "$question: " value
    fi
  fi
  printf -v "$name" '%s' "$value"
}

# BBR sends evenly instead of in bursts, which suits a line that loses a few
# packets. Measured from the shop on 30 Dec 2026: as fast as the usual way
# (cubic) on good connections, and no cure for a connection that loses a third
# of its data (for that, see the protocols in infra/Caddyfile).
# The web container takes this setting over when it is made anew.
tune_network() {
  if ! modprobe tcp_bbr 2> /dev/null; then
    log "this server has no BBR: files are sent the usual way"
    return 0
  fi
  echo tcp_bbr > /etc/modules-load.d/csc-crm.conf
  echo 'net.ipv4.tcp_congestion_control = bbr' > /etc/sysctl.d/60-csc-crm.conf
  sysctl -q -p /etc/sysctl.d/60-csc-crm.conf || log "WARNING: the network setting could not be made"
}

# ---------------------------------------------------------------- commands

cmd_prepare() {
  need_root
  local os
  # shellcheck disable=SC1091
  os="$(. /etc/os-release && echo "$ID $VERSION_ID")"
  [[ "$os" == "ubuntu 24.04" ]] || die "this needs Ubuntu 24.04 (this server has: $os)"

  # Restarts and backups are planned for the night in India.
  ln -snf /usr/share/zoneinfo/Asia/Kolkata /etc/localtime
  echo Asia/Kolkata > /etc/timezone

  log "installing updates (a few minutes)"
  apt-get update -q
  apt-get -y -q -o Dpkg::Options::=--force-confold upgrade
  apt-get -y -q install tzdata ca-certificates curl git openssl python3 unattended-upgrades ufw

  log "turning on automatic security updates"
  cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
  # Some updates need a restart: at 03:30, after the 02:30 backup.
  cat > /etc/apt/apt.conf.d/52csc-reboot <<'CONF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "03:30";
CONF

  log "turning on the firewall: sign-in to the server and the website only"
  ufw allow OpenSSH > /dev/null
  local port
  for port in $(sshd -T 2>/dev/null | awk '$1 == "port" {print $2}'); do
    ufw allow "$port/tcp" > /dev/null # when the server's SSH is not on 22
  done
  ufw allow 80/tcp > /dev/null
  ufw allow 443 > /dev/null
  ufw --force enable

  log "setting the network up for weak internet lines"
  tune_network

  if [[ -z "$(swapon --show --noheadings)" ]]; then
    log "adding 2 GB of swap, so building a new version cannot run out of memory"
    fallocate -l 2G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile > /dev/null
    swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi

  if ! command -v docker > /dev/null; then
    log "installing Docker"
    curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
    sh /tmp/get-docker.sh > /dev/null
    rm -f /tmp/get-docker.sh
  fi
  [[ -z "${SUDO_USER:-}" || "$SUDO_USER" == root ]] || usermod -aG docker "$SUDO_USER"
  docker --version
  docker compose version

  local memory
  memory="$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)"
  ((memory >= 3500)) || log "WARNING: only $memory MB of memory; reading documents needs a 4 GB server, better 8 GB"
  if [[ -e /var/run/reboot-required ]]; then
    log "done. An update needs a restart: type 'reboot', wait a minute, and sign in again"
  else
    log "done"
  fi
}

cmd_keys_only() {
  need_root
  local home=/root
  [[ -z "${SUDO_USER:-}" || "$SUDO_USER" == root ]] || home="$(getent passwd "$SUDO_USER" | cut -d: -f6)"
  grep -qE '^[^#]*(ssh-|ecdsa-|sk-)' "$home/.ssh/authorized_keys" 2>/dev/null \
    || die "there is no key in $home/.ssh/authorized_keys: add yours first, or nobody could sign in"
  local answer="${KEY_TESTED:-}"
  if [[ "$answer" != yes ]]; then
    echo "Did you sign in just now WITH YOUR KEY (it did not ask for the server's password)?"
    read -r -p "Type yes to turn password sign-in off: " answer || answer=""
  fi
  [[ "$answer" == yes ]] || die "nothing changed"
  # 01-: the first file that sets a value wins over the cloud company's own.
  local file=/etc/ssh/sshd_config.d/01-csc-keys-only.conf
  cat > "$file" <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
CONF
  mkdir -p /run/sshd
  local now
  now="$(sshd -T)" || now=""
  if ! grep -qx 'passwordauthentication no' <<< "$now"; then
    rm -f "$file"
    die "the SSH settings did not take it, so nothing changed"
  fi
  systemctl reload ssh 2>/dev/null || systemctl restart ssh
  log "only keys can sign in now. Keep this window open and try from a second one"
}

cmd_settings() {
  need_root
  [[ ! -e "$ENV_FILE" ]] || die "$ENV_FILE is already there; nothing changed (to edit it: nano $ENV_FILE)"
  ask SITE_ADDRESS "Web address of the CRM (like crm.yourcentre.in)"
  SITE_ADDRESS="$(tr '[:upper:]' '[:lower:]' <<< "$SITE_ADDRESS")"
  [[ "$SITE_ADDRESS" == localhost || "$SITE_ADDRESS" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])$ && "$SITE_ADDRESS" == *.* ]] \
    || die "'$SITE_ADDRESS' is not a web address (no https:// and no spaces)"
  ask CENTRE_NAME "Name of the centre, for WhatsApp messages"
  [[ -n "$CENTRE_NAME" && "$CENTRE_NAME" != *[\'\$\\]* ]] \
    || die "the name must not be empty or contain ' \$ or \\"

  local pg redis key
  pg="$(secret)"
  redis="$(secret)"
  key="$(openssl rand -base64 32 | tr '+/' '-_')"
  [[ ${#pg} == 32 && ${#redis} == 32 && ${#key} == 44 ]] || die "could not make the secrets"
  mkdir -p "$(dirname "$ENV_FILE")"
  (
    umask 077
    cat > "$ENV_FILE" <<CONF
# The CRM's settings and secrets (docs/deploy/README.md, section 3).
CSC_ENV_FILE=$ENV_FILE

SITE_ADDRESS=$SITE_ADDRESS
APP_ENV=production
COOKIE_SECURE=true
CORS_ORIGINS=

POSTGRES_DB=csc_crm
POSTGRES_USER=csc_app
POSTGRES_PASSWORD=$pg
DATABASE_URL=postgresql+psycopg://csc_app:$pg@postgres:5432/csc_crm

REDIS_PASSWORD=$redis
REDIS_URL=redis://:$redis@redis:6379/0

# Without this key no stored document can be opened, not even from a backup.
DOCUMENT_ENCRYPTION_KEY=$key

CENTRE_NAME='$CENTRE_NAME'

# Documents are read on this server; nothing is sent out.
OCR_PROVIDER=local
# "View challan" opens the real e-Challan site; staff type the CAPTCHA.
CHALLAN_PROVIDER=echallan
CONF
  )
  log "made $ENV_FILE (only root can read it)"
  echo
  echo "NOW copy the document key to paper and to a password manager. Show it with:"
  echo "  sudo grep DOCUMENT_ENCRYPTION_KEY $ENV_FILE"
}

# The IPv4 (or IPv6) addresses of a name. Not getent: that hides IPv6 ones on a
# server without IPv6, but Let's Encrypt would still try them.
addresses() {
  python3 - "$1" "$2" <<'PY'
import socket, sys
family = {"4": socket.AF_INET, "6": socket.AF_INET6}[sys.argv[2]]
try:
    found = socket.getaddrinfo(sys.argv[1], None, family, socket.SOCK_STREAM)
except socket.gaierror:
    found = []
print("\n".join(sorted({f[4][0] for f in found})))
PY
}

# Let's Encrypt gives the certificate only if the name leads here, and blocks
# a name for a while after several failed tries: so look before starting.
check_address() {
  local site="$1" v4 v6 mine address
  is_test_address "$site" && return 0
  v4="$(addresses "$site" 4)"
  v6="$(addresses "$site" 6)"
  [[ -n "$v4" ]] || die "$site does not lead anywhere yet: add its DNS A record, wait some minutes, and try again"
  [[ -z "$v6" ]] || die "$site has an IPv6 (AAAA) record: delete it at the domain company, wait, and try again"
  mine=" $(hostname -I) "
  for address in $v4; do
    [[ "$mine" == *" $address "* || "${ADDRESS_OK:-}" == yes ]] || die \
      "$site leads to $address, but this server is:$mine
If that is another or an old address, correct the DNS A record. If it is this
server's public address (some companies keep it outside the server), run again
with: ADDRESS_OK=yes"
  done
}

cmd_start() {
  need_root
  need_settings
  local site port url
  site="$(setting SITE_ADDRESS)"
  check_address "$site"
  APP_VERSION="$(version)"
  export APP_VERSION
  tune_network
  log "building and starting version $APP_VERSION (the first time takes several minutes)"
  compose up -d --build

  port="$(setting HTTPS_PORT)"
  port="${port:-443}"
  url="https://$site:$port/api/v1/health/ready"
  # Asked on this server itself, by name, so the certificate is checked too.
  local how=(--resolve "$site:$port:127.0.0.1")
  is_test_address "$site" && how=(-k)
  log "waiting for $url"
  for _ in $(seq 1 90); do
    if curl -fsS -m 5 "${how[@]}" "$url" > /dev/null 2>&1; then
      log "the site is up: https://$site"
      return 0
    fi
    sleep 2
  done
  compose ps
  compose logs --tail 20 web
  die "the site did not answer in 3 minutes (docs/deploy/README.md, section 8)"
}

cmd_admin() {
  need_root
  need_settings
  local name email
  ask ADMIN_NAME "Admin's name"
  ask ADMIN_EMAIL "Admin's email"
  name="$ADMIN_NAME" email="$ADMIN_EMAIL"
  ask ADMIN_PASSWORD "Password (10 letters or more, not shown)" hidden
  [[ ${#ADMIN_PASSWORD} -ge 10 ]] || die "the password needs at least 10 letters"
  export ADMIN_PASSWORD
  APP_VERSION="$(version)"
  export APP_VERSION
  compose run --rm --no-deps -e ADMIN_PASSWORD worker \
    python -m app.cli create-admin --name "$name" --email "$email" --password-env ADMIN_PASSWORD
}

cmd_sites() {
  need_root
  need_settings
  APP_VERSION="$(version)"
  export APP_VERSION
  log "opening both sites (up to two minutes)"
  compose run --rm --no-deps -T worker python - < "$HERE/check_sites.py"
}

cmd_backups() {
  need_root
  need_settings
  [[ "$APP_DIR" == "$LIVE_DIR" ]] || die "the nightly backup expects the code in $LIVE_DIR (it is in $APP_DIR)"
  if [[ ! -e "$BACKUP_ENV" ]]; then
    ask BACKUP_BUCKET "Name of the S3 bucket"
    [[ "$BACKUP_BUCKET" =~ ^[a-z0-9][a-z0-9.-]+[a-z0-9]$ ]] || die "'$BACKUP_BUCKET' is not a bucket name"
    local region="${BACKUP_REGION:-ap-south-2}" password
    ask BACKUP_KEY_ID "Access key ID"
    ask BACKUP_KEY_SECRET "Secret access key (not shown)" hidden
    [[ "$BACKUP_KEY_ID" =~ ^[A-Za-z0-9]+$ && "$BACKUP_KEY_SECRET" =~ ^[A-Za-z0-9/+=]+$ ]] \
      || die "those keys do not look right; nothing saved"
    read -r -p "healthchecks.io ping address (Enter to add it later): " BACKUP_PING || BACKUP_PING=""
    [[ -z "$BACKUP_PING" || "$BACKUP_PING" =~ ^https://[^[:space:]\$]+$ ]] || die "the ping address must start with https://"
    password="$(secret)"
    [[ ${#password} == 32 ]] || die "could not make the backup password"
    (
      umask 077
      cat > "$BACKUP_ENV" <<CONF
RESTIC_REPOSITORY=s3:s3.$region.amazonaws.com/$BACKUP_BUCKET/csc-crm
RESTIC_PASSWORD=$password
AWS_ACCESS_KEY_ID=$BACKUP_KEY_ID
AWS_SECRET_ACCESS_KEY=$BACKUP_KEY_SECRET
AWS_DEFAULT_REGION=$region
BACKUP_PING_URL=$BACKUP_PING
CONF
    )
    log "made $BACKUP_ENV (only root can read it)"
  fi
  if ! restic "$RESTIC_IMAGE" cat config > /dev/null 2>&1; then
    "$APP_DIR/infra/backup/backup.sh" init \
      || die "the backup storage did not accept this: check the bucket and keys in $BACKUP_ENV, then run this again"
  fi
  "$APP_DIR/infra/backup/backup.sh"
  "$APP_DIR/infra/backup/backup.sh" snapshots
  install -m 644 "$APP_DIR"/infra/backup/csc-crm-backup.{service,timer} /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now csc-crm-backup.timer
  log "the first backup is saved; the next ones run every night at 02:30"
  echo
  echo "NOW copy the backup password to paper and to a password manager. Show it with:"
  echo "  sudo grep RESTIC_PASSWORD $BACKUP_ENV"
}

cmd_status() {
  need_root
  need_settings
  APP_VERSION="$(version)"
  export APP_VERSION
  echo "Version $APP_VERSION"
  compose ps
  echo
  df -h / | awk 'NR == 2 {print "Disk: " $5 " used, " $4 " free"}'
  systemctl list-timers csc-crm-backup.timer --no-pager 2>/dev/null | head -n 2 || true
}

case "${1:-}" in
  prepare) cmd_prepare ;;
  keys-only) cmd_keys_only ;;
  settings) cmd_settings ;;
  start) cmd_start ;;
  admin) cmd_admin ;;
  sites) cmd_sites ;;
  backups) cmd_backups ;;
  status) cmd_status ;;
  *)
    sed -n '2,18p' "${BASH_SOURCE[0]}"
    exit 1
    ;;
esac
